"""Point-in-time research access to bars recovered after an A-share listing ended."""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import sqlite3
from dataclasses import asdict
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

from .db import SHANGHAI, exchange_observation_time
from .http import FetchError, HttpClient
from .ingest import factor_rows_from_points
from .listing_history import Listing, ended_listings
from .sources import RawBar, SinaFactorSource, TencentKlineSource


def archive_history(conn: sqlite3.Connection, directory: Path, document: dict) -> dict:
    code = document["code"]
    if (document.get("barsSource"), document.get("factorsSource")) != ("Tencent newfqkline raw", "Sina qfq points"):
        raise ValueError(f"{code} 缺少支持的原始行情和复权来源")
    listed, removed = (date.fromisoformat(document[key]) for key in ("listedOn", "removedOn"))
    # Opening access requires all three inputs: listing census, the raw bars
    # and the dated factors. The last acquired input establishes availability.
    now = datetime.now(SHANGHAI)
    stamps = [exchange_observation_time(document[key]) for key in ("barsObservedAt", "factorsObservedAt")]
    if listed >= removed or any(stamp is None or removed > stamp.date() or stamp > now for stamp in stamps):
        raise ValueError(f"{code} 退市历史的日期或取得时间不可靠")
    observed = max(stamps)
    ended, listing_sha256 = ended_listings(conn, as_of=observed)
    if not any(item.listed_on == listed.isoformat() and item.removed_on == removed.isoformat()
               for item in ended.get(code, ())):
        raise ValueError(f"{code} 与取得时已知的交易所上市区间不一致")
    raw = [RawBar(**(row | {"date": date.fromisoformat(row["date"])})) for row in document["bars"]]
    points = [(date.fromisoformat(moment), number) for moment, number in document["factors"]]
    if (not raw or not points or points[0][0] > raw[0].date
        or any(a[0] >= b[0] for a, b in zip(points, points[1:]))
        or any(not math.isfinite(factor) or factor <= 0 for _, factor in points)
        or any(a.date >= b.date for a, b in zip(raw, raw[1:]))):
        raise ValueError(f"{code} 日线或复权因子不连续、重复或无法验证")
    for bar in raw:
        prices = (bar.open, bar.high, bar.low, bar.close)
        if (not listed <= bar.date < removed or any(not math.isfinite(p) or p <= 0 for p in prices)
            or not bar.low <= min(bar.open, bar.close) <= max(bar.open, bar.close) <= bar.high
            or type(bar.volume) is not int or bar.volume < 0
            or bar.amount is not None and (not math.isfinite(bar.amount) or bar.amount < 0)):
            raise ValueError(f"{code} {bar.date} 日线无效或不在上市区间")
    rows = factor_rows_from_points(raw, points)
    payload = json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    digest = hashlib.sha256(payload).hexdigest()
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{digest}.json.gz"
    if not path.exists():
        with NamedTemporaryFile(dir=directory, delete=False) as handle:
            handle.write(gzip.compress(payload, mtime=0))
            temporary = Path(handle.name)
        temporary.replace(path)
    if hashlib.sha256(gzip.decompress(path.read_bytes())).hexdigest() != digest:
        raise ValueError(f"{code} 原始档案摘要不符")
    with conn:
        added = conn.execute("INSERT OR IGNORE INTO ended_history_archive VALUES(?,?,?,?,?,?)",
                             (digest, code, listed.isoformat(), removed.isoformat(),
                              observed.isoformat(timespec="microseconds"), listing_sha256)).rowcount
        if added:
            conn.executemany("INSERT INTO ended_history_bar VALUES(?,?,?,?,?,?,?,?,?)", [
                (digest, bar.date.isoformat(), bar.open, bar.high, bar.low, bar.close, bar.volume, bar.amount, factor)
                for bar, factor in rows
            ])
    return {"code": code, "from": raw[0].date.isoformat(), "through": raw[-1].date.isoformat(),
            "rows": len(raw), "sha256": digest, "observedAt": observed.isoformat(), "added": bool(added)}


def capture_ended_history(conn: sqlite3.Connection, directory: Path, start: date, end: date) -> dict:
    episodes, digest = ended_listings(conn, as_of=datetime.now(SHANGHAI))
    if not digest:
        raise ValueError("尚无可核对的交易所退市清单")
    client = HttpClient()
    bars_source, factors_source = TencentKlineSource(client), SinaFactorSource(client)
    verified = []
    pending = []
    for listings in episodes.values():
        for item in listings:
            if not start.isoformat() <= item.removed_on <= end.isoformat():
                continue
            if conn.execute("SELECT 1 FROM ended_history_archive WHERE code=? AND listed_on=? AND removed_on=?",
                            (item.code, item.listed_on, item.removed_on)).fetchone():
                continue
            try:
                document = collect_episode(item, bars_source, factors_source)
                verified.append(archive_history(conn, directory, document))
            except (FetchError, ValueError, OSError) as exc:
                pending.append({"code": item.code, "removeOn": item.removed_on, "reason": str(exc)})
    return {"listingSha256": digest, "verified": verified, "pending": pending}


def collect_episode(item: Listing, bars_source: TencentKlineSource, factors_source: SinaFactorSource) -> dict:
    bars = [asdict(bar) | {"date": bar.date.isoformat()} for bar in bars_source.fetch_stock(item.code)
            if item.listed_on <= bar.date.isoformat() < item.removed_on]
    bars_observed = datetime.now(SHANGHAI).isoformat()
    factors = [(day.isoformat(), factor) for day, factor in factors_source.fetch(item.code)
               if day.isoformat() < item.removed_on]
    return {"code": item.code, "listedOn": item.listed_on, "removedOn": item.removed_on,
            "barsSource": "Tencent newfqkline raw", "factorsSource": "Sina qfq points",
            "barsObservedAt": bars_observed, "factorsObservedAt": datetime.now(SHANGHAI).isoformat(),
            "bars": bars, "factors": factors}


def renamed_history(conn: sqlite3.Connection, *, as_of: datetime) -> list[tuple]:
    """Read a dated research supplement without importing rows into the live store."""
    if as_of.utcoffset() is None:
        raise ValueError("换码档案截止时点须带时区")
    database = next((r[2] for r in conn.execute("PRAGMA database_list") if r[1] == "main"), "")
    if not database:
        return []
    path = Path(database).parent / "300114.SZ-history.json"
    if not path.is_file():
        return []
    if path.stat().st_size > 2_000_000:
        raise ValueError("换码档案过大")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != path.with_suffix(".sha256").read_text().strip():
        raise ValueError("换码档案摘要不符")
    doc = json.loads(data)
    observed = datetime.fromisoformat(doc["observedAt"])
    if observed.utcoffset() is None or doc["code"] != "300114.SZ" or doc["notice"] != "1222544408":
        raise ValueError("换码档案来源不符")
    if observed > as_of:
        return []
    rows = []
    previous = ""
    for d, o, h, l, c, v, amount, factor in doc["bars"]:
        if (not previous < d < "2025-02-17" or date.fromisoformat(d).isoformat() != d
                or not all(math.isfinite(n) and n > 0 for n in (o,h,l,c,v,amount,factor))
                or not l <= min(o,c) <= max(o,c) <= h or int(v) != v):
            raise ValueError("换码日线无效")
        rows.append((d,o,h,l,c,v,amount,factor))
        previous = d
    return rows


def attach_ended_history(conn: sqlite3.Connection, *, as_of: datetime) -> None:
    """Overlay only verified research archives. Already captured daily bars take priority."""
    if as_of.utcoffset() is None:
        raise ValueError("研究回放截止时点须带时区")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='ended_history_archive'").fetchone():
        return
    conn.execute("CREATE TEMP TABLE renamed_bars AS SELECT * FROM main.bars WHERE 0")
    conn.executemany("INSERT INTO renamed_bars(code,date,open,high,low,close,volume,amount,adj_factor) "
                     "VALUES('300114.SZ',?,?,?,?,?,?,?,?)", renamed_history(conn, as_of=as_of))
    conn.execute("CREATE UNIQUE INDEX temp.renamed_key ON renamed_bars(code,date)")
    conn.execute("CREATE TEMP TABLE ended_history_cutoff(value TEXT NOT NULL)")
    conn.execute("INSERT INTO ended_history_cutoff VALUES(?)",
                 (as_of.astimezone(SHANGHAI).isoformat(timespec="microseconds"),))
    conn.execute("""
        CREATE TEMP VIEW bars AS
        SELECT * FROM main.bars
        UNION ALL
        SELECT r.* FROM renamed_bars r WHERE NOT EXISTS (
            SELECT 1 FROM main.bars current WHERE current.code=r.code AND current.date=r.date)
        UNION ALL
        SELECT a.code,b.date,b.open,b.high,b.low,b.close,b.volume,b.amount,b.adj_factor
        FROM ended_history_bar b JOIN ended_history_archive a ON a.sha256=b.archive_sha256
        WHERE a.observed_at <= (SELECT value FROM ended_history_cutoff)
        AND NOT EXISTS (SELECT 1 FROM renamed_bars r WHERE r.code=a.code AND r.date=b.date)
        AND NOT EXISTS (SELECT 1 FROM main.bars current WHERE current.code=a.code AND current.date=b.date)
        AND NOT EXISTS (SELECT 1 FROM ended_history_archive newer
            JOIN ended_history_bar replacement ON replacement.archive_sha256=newer.sha256 AND replacement.date=b.date
            WHERE newer.code=a.code AND newer.observed_at <= (SELECT value FROM ended_history_cutoff)
              AND (newer.observed_at,newer.sha256)>(a.observed_at,a.sha256))
    """)
