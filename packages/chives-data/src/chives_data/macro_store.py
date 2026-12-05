"""Append-only observation store for macro series (macro data design §5).

Writers (the collector) and readers (the `market_macro` tool) share one sqlite file.
Rows are never updated: a changed value for an existing (indicator, series, period) is a new
row with a later `observed_at`, so the data visible at any past moment can be rebuilt.
"""

from __future__ import annotations

import math
import os
import sqlite3
import threading
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Iterable, Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS observations (
    indicator_id TEXT NOT NULL,
    series_key TEXT NOT NULL,
    period TEXT NOT NULL,
    value REAL,
    unit TEXT NOT NULL,
    frequency TEXT NOT NULL,
    published_at TEXT,
    published_at_basis TEXT NOT NULL DEFAULT 'unknown',
    observed_at TEXT NOT NULL,
    revision_status TEXT NOT NULL DEFAULT '未知',
    data_status TEXT NOT NULL DEFAULT 'ok',
    backfill INTEGER NOT NULL DEFAULT 0,
    label TEXT,
    PRIMARY KEY (indicator_id, series_key, period, observed_at)
);
CREATE INDEX IF NOT EXISTS idx_obs_ind_period ON observations (indicator_id, period);
CREATE TABLE IF NOT EXISTS releases (
    indicator_id TEXT NOT NULL,
    period TEXT NOT NULL,
    publisher TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    published_at TEXT,
    PRIMARY KEY (indicator_id, period, url)
);
CREATE TABLE IF NOT EXISTS release_calendar (
    item TEXT NOT NULL,
    release_date TEXT NOT NULL,
    release_time TEXT,
    year INTEGER NOT NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (item, release_date)
);
CREATE TABLE IF NOT EXISTS policy_items (
    url TEXT PRIMARY KEY,
    publisher TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    published_at TEXT NOT NULL,
    first_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_policy_date ON policy_items (published_at);
CREATE TABLE IF NOT EXISTS collect_runs (
    indicator_id TEXT PRIMARY KEY,
    last_attempt_at TEXT,
    last_success_at TEXT,
    last_status TEXT,
    last_error TEXT,
    last_rows INTEGER NOT NULL DEFAULT 0,
    consecutive_failures INTEGER NOT NULL DEFAULT 0
);
"""


def default_db_path() -> Path:
    override = os.environ.get("CN_MACRO_STORE_DB")
    if override:
        return Path(override)
    daily_store = os.environ.get("CN_DAILY_STORE_DB")
    if daily_store:
        return Path(daily_store).with_name("macro.sqlite")
    return Path(__file__).resolve().parents[4] / "runtime" / "marketdata" / "macro.sqlite"


@dataclass(frozen=True)
class Obs:
    """One normalized observation produced by an indicator parser."""

    period: str
    series_key: str
    value: float | None
    unit: str
    label: str | None = None


@dataclass(frozen=True)
class StoredRow:
    indicator_id: str
    series_key: str
    period: str
    value: float | None
    unit: str
    frequency: str
    published_at: str | None
    published_at_basis: str
    observed_at: str
    revision_status: str
    data_status: str
    backfill: bool
    label: str | None


@dataclass(frozen=True)
class RunState:
    indicator_id: str
    last_attempt_at: str | None
    last_success_at: str | None
    last_status: str | None
    last_error: str | None
    last_rows: int
    consecutive_failures: int


def _same(left: float | None, right: float | None) -> bool:
    if left is None or right is None:
        return left is None and right is None
    return math.isclose(left, right, rel_tol=1e-9, abs_tol=1e-9)


class MacroStore:
    def __init__(self, path: Path | str | None = None) -> None:
        self.path = Path(path) if path is not None else default_db_path()
        self._lock = threading.Lock()
        self._ready = False

    # ------------------------------------------------------------------ plumbing
    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(str(self.path), timeout=15.0)) as conn, conn:
            conn.row_factory = sqlite3.Row
            if not self._ready:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.executescript(SCHEMA)
                self._ready = True
            yield conn

    # ------------------------------------------------------------------ writes
    def put_observations(
        self,
        indicator_id: str,
        frequency: str,
        observations: Iterable[Obs],
        *,
        observed_at: datetime,
        published_at: dict[str, str] | None = None,
        published_basis: str = "unknown",
        backfill: bool | None = None,
    ) -> dict[str, int]:
        """Append rows whose value is new or changed. Returns counts of inserted/revised/unchanged.

        `backfill` marks rows as imported history; by default that is true only while the indicator is empty.
        """
        stamp = observed_at.isoformat(timespec="seconds")
        counts = {"inserted": 0, "revised": 0, "unchanged": 0}
        with self._lock, self._connect() as conn:
            if backfill is None:
                backfill = (
                    conn.execute("SELECT 1 FROM observations WHERE indicator_id = ? LIMIT 1", (indicator_id,)).fetchone()
                    is None
                )
            latest: dict[tuple[str, str], float | None] = {}
            for row in conn.execute(
                """
                SELECT o.series_key, o.period, o.value FROM observations o
                JOIN (SELECT series_key, period, MAX(observed_at) AS m FROM observations
                      WHERE indicator_id = ? GROUP BY series_key, period) x
                  ON o.series_key = x.series_key AND o.period = x.period AND o.observed_at = x.m
                WHERE o.indicator_id = ?
                """,
                (indicator_id, indicator_id),
            ):
                latest[(row["series_key"], row["period"])] = row["value"]
            batch: list[tuple] = []
            for obs in observations:
                key = (obs.series_key, obs.period)
                value = obs.value if obs.value is None or math.isfinite(obs.value) else None
                if key in latest:
                    if _same(latest[key], value):
                        counts["unchanged"] += 1
                        continue
                    revision, flag = "修订", 0
                    counts["revised"] += 1
                else:
                    revision, flag = "初值" if not backfill else "未知", 1 if backfill else 0
                    counts["inserted"] += 1
                latest[key] = value
                status = "ok" if value is not None else "missing"
                pub = (published_at or {}).get(obs.period)
                batch.append(
                    (
                        indicator_id,
                        obs.series_key,
                        obs.period,
                        value,
                        obs.unit,
                        frequency,
                        pub,
                        published_basis if pub else "unknown",
                        stamp,
                        revision,
                        status,
                        flag,
                        obs.label,
                    )
                )
            conn.executemany(
                "INSERT OR IGNORE INTO observations (indicator_id, series_key, period, value, unit, frequency, "
                "published_at, published_at_basis, observed_at, revision_status, data_status, backfill, label) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                batch,
            )
        return counts

    def put_release(
        self, indicator_id: str, period: str, publisher: str, title: str, url: str, published_at: str | None
    ) -> None:
        """Remember the official release a period came from (publisher, title, link)."""
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO releases (indicator_id, period, publisher, title, url, published_at) "
                "VALUES (?,?,?,?,?,?)",
                (indicator_id, period, publisher, title, url, published_at),
            )

    def put_calendar(self, year: int, entries: list[tuple[str, str, str | None]], now: datetime) -> None:
        """The plan for a year is replaced as a whole: planned dates move, and only the latest plan matters."""
        stamp = now.isoformat(timespec="seconds")
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM release_calendar WHERE year = ?", (year,))
            conn.executemany(
                "INSERT OR REPLACE INTO release_calendar (item, release_date, release_time, year, fetched_at) "
                "VALUES (?,?,?,?,?)",
                [(item, day, time, year, stamp) for item, day, time in entries],
            )

    def next_release(
        self, item_part: str, today: str, months: tuple[int, ...] | None = None
    ) -> tuple[str, str | None] | None:
        """Earliest scheduled date on or after `today` for schedule rows whose name contains `item_part`."""
        sql = "SELECT release_date, release_time FROM release_calendar WHERE item LIKE ? AND release_date >= ?"
        params: list = [f"%{item_part}%", today]
        if months:
            sql += f" AND CAST(substr(release_date, 6, 2) AS INTEGER) IN ({','.join('?' for _ in months)})"
            params += list(months)
        with self._lock, self._connect() as conn:
            row = conn.execute(sql + " ORDER BY release_date LIMIT 1", params).fetchone()
        return (row["release_date"], row["release_time"]) if row else None

    def put_policy_items(self, items: list[tuple[str, str, str, str, str]], now: datetime) -> int:
        """(publisher, category, title, url, published_at) rows; known urls are kept. Returns how many are new."""
        stamp = now.isoformat(timespec="seconds")
        added = 0
        with self._lock, self._connect() as conn:
            for publisher, category, title, url, published_at in items:
                cursor = conn.execute(
                    "INSERT OR IGNORE INTO policy_items (url, publisher, category, title, published_at, first_seen_at) "
                    "VALUES (?,?,?,?,?,?)",
                    (url, publisher, category, title, published_at, stamp),
                )
                added += cursor.rowcount
        return added

    def policy_items(
        self, *, since: str, categories: list[str] | None, publishers: list[str] | None, limit: int
    ) -> list[sqlite3.Row]:
        where, params = ["published_at >= ?"], [since]
        if categories:
            where.append(f"category IN ({','.join('?' for _ in categories)})")
            params += categories
        if publishers:
            where.append(f"publisher IN ({','.join('?' for _ in publishers)})")
            params += publishers
        with self._lock, self._connect() as conn:
            return conn.execute(
                f"SELECT * FROM policy_items WHERE {' AND '.join(where)} ORDER BY published_at DESC, first_seen_at DESC LIMIT ?",
                [*params, limit],
            ).fetchall()

    def policy_count(self) -> int:
        with self._lock, self._connect() as conn:
            return conn.execute("SELECT COUNT(*) AS n FROM policy_items").fetchone()["n"]

    def record_run(
        self, indicator_id: str, *, now: datetime, ok: bool, rows: int = 0, error: str | None = None
    ) -> None:
        stamp = now.isoformat(timespec="seconds")
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO collect_runs (indicator_id) VALUES (?)", (indicator_id,)
            )
            if ok:
                conn.execute(
                    "UPDATE collect_runs SET last_attempt_at=?, last_success_at=?, last_status='ok', last_error=NULL, "
                    "last_rows=?, consecutive_failures=0 WHERE indicator_id=?",
                    (stamp, stamp, rows, indicator_id),
                )
            else:
                conn.execute(
                    "UPDATE collect_runs SET last_attempt_at=?, last_status='source_error', last_error=?, "
                    "consecutive_failures=consecutive_failures+1 WHERE indicator_id=?",
                    (stamp, (error or "")[:200], indicator_id),
                )

    # ------------------------------------------------------------------ reads
    def run_state(self, indicator_id: str) -> RunState | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM collect_runs WHERE indicator_id = ?", (indicator_id,)).fetchone()
        if row is None:
            return None
        return RunState(
            row["indicator_id"],
            row["last_attempt_at"],
            row["last_success_at"],
            row["last_status"],
            row["last_error"],
            row["last_rows"],
            row["consecutive_failures"],
        )

    def run_states(self) -> dict[str, RunState]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM collect_runs").fetchall()
        return {
            r["indicator_id"]: RunState(
                r["indicator_id"],
                r["last_attempt_at"],
                r["last_success_at"],
                r["last_status"],
                r["last_error"],
                r["last_rows"],
                r["consecutive_failures"],
            )
            for r in rows
        }

    def has_rows(self, indicator_id: str) -> bool:
        with self._lock, self._connect() as conn:
            return conn.execute("SELECT 1 FROM observations WHERE indicator_id = ? LIMIT 1", (indicator_id,)).fetchone() is not None

    def periods(self, indicator_id: str) -> set[str]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT DISTINCT period FROM observations WHERE indicator_id = ?", (indicator_id,)
            ).fetchall()
        return {row["period"] for row in rows}

    def release_urls(self, indicator_id: str) -> dict[str, str]:
        """url -> period for every release stored for this indicator."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT url, period FROM releases WHERE indicator_id = ?", (indicator_id,)
            ).fetchall()
        return {row["url"]: row["period"] for row in rows}

    def releases(self, indicator_id: str, periods: list[str]) -> dict[str, dict[str, str | None]]:
        if not periods:
            return {}
        marks = ",".join("?" for _ in periods)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM releases WHERE indicator_id = ? AND period IN ({marks}) ORDER BY published_at",
                [indicator_id, *periods],
            ).fetchall()
        return {
            row["period"]: {"publisher": row["publisher"], "title": row["title"], "url": row["url"],
                            "published_at": row["published_at"]}
            for row in rows
        }

    def latest_period(self, indicator_id: str) -> str | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT MAX(period) AS p FROM observations WHERE indicator_id = ?", (indicator_id,)
            ).fetchone()
        return row["p"] if row else None

    def read(
        self,
        indicator_id: str,
        *,
        limit_periods: int,
        series: str | None = None,
        as_of_visible: datetime | None = None,
    ) -> list[StoredRow]:
        """Newest `limit_periods` periods, each series at its newest visible version.

        With `as_of_visible`, only versions first observed at or before that moment count, and rows
        imported by the first history load (no real observation time) are excluded.
        """
        where = "indicator_id = ?"
        params: list = [indicator_id]
        if as_of_visible is not None:
            where += " AND observed_at <= ? AND backfill = 0"
            params.append(as_of_visible.isoformat(timespec="seconds"))
        if series:
            where += " AND series_key LIKE ?"
            params.append(f"%{series}%")
        sql = f"""
            SELECT o.* FROM observations o
            JOIN (SELECT series_key, period, MAX(observed_at) AS m FROM observations WHERE {where}
                  GROUP BY series_key, period) x
              ON o.series_key = x.series_key AND o.period = x.period AND o.observed_at = x.m
            WHERE o.indicator_id = ?
              AND o.period IN (SELECT period FROM (SELECT DISTINCT period FROM observations WHERE {where}
                                                    ORDER BY period DESC LIMIT ?))
            ORDER BY o.period DESC, o.series_key
        """
        full = [*params, indicator_id, *params, limit_periods]
        with self._lock, self._connect() as conn:
            rows = conn.execute(sql, full).fetchall()
        return [
            StoredRow(
                r["indicator_id"],
                r["series_key"],
                r["period"],
                r["value"],
                r["unit"],
                r["frequency"],
                r["published_at"],
                r["published_at_basis"],
                r["observed_at"],
                r["revision_status"],
                r["data_status"],
                bool(r["backfill"]),
                r["label"],
            )
            for r in rows
        ]
