"""Bounded, per-installation last successful samples for public series only."""
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3

from .envelope import basis, envelope, missing, now_iso

DATASETS = frozenset({"sec_filings", "cftc_positions", "hk_hibor", "ecb_fx"})
MAX_AGE = 48 * 3600
MAX_BYTES = 128 * 1024


def location():
    value = os.environ.get("CHIVES_PUBLIC_SAMPLES")
    if value and Path(value).is_absolute():
        return Path(value)
    return None


def sample_key(dataset, code, market, day, limit):
    if dataset not in DATASETS:
        return None
    request = json.dumps([dataset, code, market, day.isoformat() if day else None, limit])
    prefix = "validated-v2|"
    return sha256((prefix + request).encode()).hexdigest()


def retain(key, payload, now):
    path = location()
    if not key or not path or payload.get("stale") or payload.get("status") != "ok":
        return
    try:
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode()
        if len(encoded) > MAX_BYTES:
            return
        with closing(sqlite3.connect(path, timeout=.25)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, stamp REAL, payload BLOB)")
            db.execute("DELETE FROM samples WHERE stamp < ?", (now.timestamp() - MAX_AGE,))
            db.execute("INSERT OR REPLACE INTO samples VALUES(?,?,?)", (key, now.timestamp(), encoded))
            db.execute("DELETE FROM samples WHERE rowid IN (SELECT rowid FROM samples ORDER BY stamp DESC,rowid DESC LIMIT -1 OFFSET 128)")
    except (sqlite3.Error, ValueError, TypeError, OSError):
        return


def previous(key, now, reason):
    path = location()
    if not key or not path:
        return None
    try:
        if not path.is_file():
            return None
        with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=.25)) as db:
            row = db.execute("SELECT stamp,payload FROM samples WHERE id=? AND length(payload)<=?", (key, MAX_BYTES)).fetchone()
        if not row or not 0 <= now.timestamp()-row[0] <= MAX_AGE:
            return None
        value = json.loads(row[1])
        if value["status"]!="ok" or value["stale"] or not value["data"]["rows"]:
            return None
        saved = now_iso(now.fromtimestamp(row[0], tz=now.tzinfo))
        return envelope("partial", data=value["data"], as_of=value["as_of"], stale=True,
                        missing_items=[missing("latest", reason)],
                        basis_items=[basis("freshness", f"仅供历史参考。上次成功取数时间 {saved}，不可作为实时数据。")])
    except (sqlite3.Error, ValueError, KeyError, TypeError, OSError, AssertionError, RecursionError):
        return None
