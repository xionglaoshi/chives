"""SQLite schema and connection helpers.

The database is a single file under ``runtime/marketdata/`` by default.  Readers
open it in read-only mode so several processes can query it concurrently while
the daily updater writes under WAL.
"""

from __future__ import annotations

import os
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

SCHEMA_VERSION = "1"
EXCHANGE_SNAPSHOT_SOURCE = "sse; szse (current abbreviation only)"
BAO_SNAPSHOT_SOURCE = "BaoStock.query_stock_basic (current abbreviation only)"
SNAPSHOT_SOURCES = (EXCHANGE_SNAPSHOT_SOURCE, BAO_SNAPSHOT_SOURCE)
SHANGHAI = timezone(timedelta(hours=8))
SCHEMA = """
CREATE TABLE IF NOT EXISTS calendar (
    date TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS securities (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    board TEXT NOT NULL,
    list_date TEXT,
    delist_date TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS names (
    code TEXT NOT NULL,
    start_date TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (code, start_date)
);
CREATE TABLE IF NOT EXISTS security_name_observations (
    session TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (session, code, observed_at, source)
);
CREATE TABLE IF NOT EXISTS name_change_archive (
    sha256 TEXT PRIMARY KEY,
    observed_at TEXT NOT NULL,
    raw_rows INTEGER NOT NULL,
    usable_rows INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS name_change_observation (
    observed_at TEXT PRIMARY KEY,
    archive_sha256 TEXT NOT NULL REFERENCES name_change_archive(sha256)
);
CREATE TABLE IF NOT EXISTS name_change_row (
    archive_sha256 TEXT NOT NULL REFERENCES name_change_archive(sha256),
    code TEXT NOT NULL,
    effective_on TEXT NOT NULL,
    prior_name TEXT NOT NULL,
    next_name TEXT NOT NULL,
    PRIMARY KEY (archive_sha256,code,effective_on)
);
CREATE TABLE IF NOT EXISTS sse_disclosed_name_archive (
    sha256 TEXT PRIMARY KEY,
    session TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source_rows INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sse_name_session ON sse_disclosed_name_archive(session,observed_at);
CREATE TABLE IF NOT EXISTS sse_disclosed_name (
    archive_sha256 TEXT NOT NULL REFERENCES sse_disclosed_name_archive(sha256),
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (archive_sha256,code)
);
CREATE TABLE IF NOT EXISTS published_name_archive (
    sha256 TEXT PRIMARY KEY,
    session TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source_url TEXT NOT NULL,
    status_sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_published_name_session ON published_name_archive(session,observed_at);
CREATE TABLE IF NOT EXISTS published_name (
    archive_sha256 TEXT NOT NULL REFERENCES published_name_archive(sha256),
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    close TEXT NOT NULL,
    PRIMARY KEY (archive_sha256,code)
);
CREATE TABLE IF NOT EXISTS security_status_archives (
    session TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL,
    sha256 TEXT NOT NULL UNIQUE,
    rows INTEGER NOT NULL,
    PRIMARY KEY (session, observed_at, source)
);
CREATE TABLE IF NOT EXISTS security_status_rows (
    archive_sha256 TEXT NOT NULL REFERENCES security_status_archives(sha256),
    code TEXT NOT NULL,
    trading INTEGER NOT NULL CHECK (trading IN (0, 1)),
    st INTEGER NOT NULL CHECK (st IN (0, 1)),
    close TEXT NOT NULL,
    reference_close TEXT NOT NULL,
    PRIMARY KEY (archive_sha256, code)
);
CREATE TABLE IF NOT EXISTS listing_archive (
    sha256 TEXT PRIMARY KEY,
    observed_at TEXT NOT NULL,
    raw_rows INTEGER NOT NULL,
    raw_file TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ended_listing (
    archive_sha256 TEXT NOT NULL REFERENCES listing_archive(sha256),
    code TEXT NOT NULL,
    board TEXT NOT NULL,
    listed_on TEXT NOT NULL,
    removed_on TEXT NOT NULL,
    PRIMARY KEY (archive_sha256, code, listed_on)
);
CREATE TABLE IF NOT EXISTS delisting_notice (
    sha256 TEXT NOT NULL,
    code TEXT NOT NULL,
    decision_on TEXT NOT NULL,
    published_on TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    starts_on TEXT,
    removed_on TEXT,
    url TEXT NOT NULL,
    PRIMARY KEY (code, decision_on, sha256)
);
CREATE TABLE IF NOT EXISTS bars (
    code TEXT NOT NULL,
    date TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume INTEGER NOT NULL,
    amount REAL,
    adj_factor REAL NOT NULL,
    PRIMARY KEY (code, date)
);
CREATE INDEX IF NOT EXISTS idx_bars_date ON bars(date);
CREATE TABLE IF NOT EXISTS ended_history_archive (
    sha256 TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    listed_on TEXT NOT NULL,
    removed_on TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    listing_sha256 TEXT NOT NULL REFERENCES listing_archive(sha256)
);
CREATE TABLE IF NOT EXISTS ended_history_bar (
    archive_sha256 TEXT NOT NULL REFERENCES ended_history_archive(sha256),
    date TEXT NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume INTEGER NOT NULL,
    amount REAL,
    adj_factor REAL NOT NULL,
    PRIMARY KEY (archive_sha256,date)
);
CREATE INDEX IF NOT EXISTS idx_ended_history_date ON ended_history_bar(date);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def repo_root() -> Path:
    """Best-effort repository root for the default DB path."""
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "packages").is_dir() and (parent / "docs").is_dir():
            return parent
    return Path.cwd()


def default_db_path() -> Path:
    override = (os.environ.get("CN_DAILY_STORE_DB") or "").strip()
    if override:
        return Path(override).expanduser()
    return repo_root() / "runtime" / "marketdata" / "daily.sqlite"


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def connect(path: Path | str, *, readonly: bool = False) -> sqlite3.Connection:
    target = Path(path).expanduser()
    if readonly:
        if not target.is_file():
            raise FileNotFoundError(f"database not found: {target}")
        uri = target.absolute().as_uri() + "?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=10.0)
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(target, timeout=10.0)
        conn.execute("PRAGMA journal_mode=WAL")
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=10000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    conn.commit()


def init_db(path: Path | str) -> Path:
    target = Path(path).expanduser()
    conn = connect(target, readonly=False)
    try:
        init_schema(conn)
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('schema_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (SCHEMA_VERSION,),
        )
        conn.commit()
    finally:
        conn.close()
    return target


def meta_get(conn: sqlite3.Connection, key: str) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return None if row is None else str(row["value"])


def meta_set(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO meta(key, value) VALUES(?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


def exchange_observation_time(value: str) -> datetime | None:
    try:
        observed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return observed.astimezone(SHANGHAI) if observed.utcoffset() is not None else None


def names_on(conn: sqlite3.Connection, day: str, *, as_of: datetime | None = None) -> dict[str, str]:
    """Read observed abbreviations from the requested session, never a later list."""
    session = date.fromisoformat(day).isoformat()
    tables = {row[0] for row in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name IN ('meta', 'names', 'security_name_observations')"
    )}
    row = conn.execute("SELECT value FROM meta WHERE key='securities_source'").fetchone() if "meta" in tables else None
    provider = row[0] if row else None
    names: dict[str, str] = {}
    if provider not in SNAPSHOT_SOURCES and "names" in tables:
        names.update((code, name) for code, name in conn.execute(
            "SELECT code, name FROM names WHERE start_date<=? ORDER BY start_date", (session,)
        ) if name)

    cutoff = as_of or datetime.now(SHANGHAI)
    if cutoff.utcoffset() is None:
        raise ValueError("name observation cutoff requires a time zone")
    cutoff = cutoff.astimezone(SHANGHAI)
    observed: dict[str, tuple[str, str]] = {}
    if provider in SNAPSHOT_SOURCES:
        # Old caches carry the observation time on the security master, even
        # though their rows in the names table were backdated to listing.
        for code, name, timestamp in conn.execute("SELECT code, name, updated_at FROM securities WHERE name<>''"):
            stamp = exchange_observation_time(timestamp)
            if stamp and stamp.date().isoformat() == session and stamp <= cutoff:
                observed[code] = (stamp.isoformat(timespec="seconds"), name)
    if "security_name_observations" in tables:
        # Keep an older observation available when a refresh changes the same
        # security later in the session. The newest value known at cutoff wins.
        for code, name, stamp in conn.execute(
            "SELECT code, name, observed_at FROM security_name_observations WHERE session=? AND observed_at<=? "
            "ORDER BY observed_at, source", (session, cutoff.isoformat(timespec="seconds"))
        ):
            if code not in observed or stamp >= observed[code][0]:
                observed[code] = (stamp, name)
    names.update({code: name for code, (_, name) in observed.items()})
    return names
