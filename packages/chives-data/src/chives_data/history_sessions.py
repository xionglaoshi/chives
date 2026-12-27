"""Read only the published session snapshot. No paths or SQL come from callers."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
import re
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4] / "runtime/supplement/sessions"
TABLES = {
    "index-members": ('"index" as index_id', "date", "code"),
    "block-trades": ("price, premium_ratio", "trade_date", "symbol"),
    "lhb-detail": ("reason, net_buy, buy, sell, turnover", "date", "code"),
    "limit-up-events": ("limit_up, limit_rate, limit_uncertain, board_count, is_st_used", "date", "code"),
}


@lru_cache(maxsize=48)
def _digest(path: Path, stamp: tuple[int, ...]) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _verified_file(folder: Path, meta: dict, limit: int) -> Path:
    digest = meta["sha256"]
    if not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError
    path = folder / (digest + ".parquet")
    stat = path.stat()
    if path.is_symlink() or not 0 < stat.st_size == meta["bytes"] <= limit * 1024**2:
        raise ValueError
    stamp = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    if _digest(path, stamp) != digest:
        raise ValueError
    return path


def selected_tables(day: str, code: str) -> tuple[dict, list[str]]:
    """No matching event differs from a missing session or a failed integrity check."""
    import duckdb
    try:
        if date.fromisoformat(day).isoformat() != day:
            raise ValueError
        idx = json.loads((ROOT / "current.json").read_bytes())
        datasets = idx["datasets"]
        by_id = {row["id"]: row for row in datasets}
        if (idx["schema"] != "chives-supplement-v1" or len(datasets) != len(TABLES)
                or set(by_id) != set(TABLES)):
            raise ValueError
    except (OSError, TypeError, KeyError, ValueError):
        return {}, list(TABLES)
    found, missing = {}, []
    with duckdb.connect(config={"threads": 1}) as con:
        for key, (cols, field, symbol) in TABLES.items():
            try:
                item = by_id[key]
                meta, = item["files"]
                if not item["from"] <= day <= item["to"]:
                    raise ValueError
                path = _verified_file(ROOT, meta, 32)
                if not con.execute(f"SELECT 1 FROM read_parquet(?) WHERE {field}=? LIMIT 1",
                                   [str(path), day]).fetchone():
                    raise ValueError
                if key == "block-trades":
                    schema = con.execute("SELECT * FROM read_parquet(?) LIMIT 0", [str(path)])
                    names = {c[0] for c in schema.description}
                    if {"trades", "volume", "amount", "source"} <= names:
                        cols += (", round(volume*10000)::bigint AS volume_shares,"
                                 " round(amount*10000,2) AS amount_yuan, trades AS trade_count,"
                                 " source='eastmoney-detail-vwap' AS derived_vwap")
                if key == "index-members":
                    counts = con.execute('SELECT "index",count(distinct code) FROM read_parquet(?) '
                                         'WHERE date=? GROUP BY 1', [str(path), day]).fetchall()
                    if dict(counts) != {"csi300": 300, "csi500": 500}:
                        raise ValueError
                ident = code[:6] if key == "lhb-detail" else code
                cur = con.execute(f"SELECT {cols} FROM read_parquet(?) WHERE {field}=? AND {symbol}=? "
                                  "ORDER BY ALL LIMIT 21", [str(path), day, ident])
                names = [d[0] for d in cur.description]
                rows = [dict(zip(names, r)) for r in cur.fetchall()]
                if len(rows) > (20 if key == "lhb-detail" else 1):
                    raise ValueError
                json.dumps(rows, allow_nan=False)
                found[key] = {"date": day, "code": code, "matches": rows}
            except (OSError, KeyError, TypeError, ValueError, duckdb.Error):
                missing.append(key)
    return found, missing

REFERENCE_FIELDS = {
    "price-limits": ("ref_prev_close,limit_rate,limit_up,limit_down,rule_id,is_st_used,hit_up,hit_down,"
                     "close_at_up,close_at_down,limit_uncertain,limit_basis,ref_prev_close_method"),
    "share-capital-daily": ("total_shares,float_shares,free_float_shares,total_mv,circ_mv,turnover_rate_f,basis"),
    "margin-detail": ("financing_balance,financing_buy,financing_repay,"
                      "financing_buy-financing_repay AS financing_net_buy,short_quantity,short_sell,"
                      "short_repay,short_balance,margin_balance"),
}


def selected_references(day: str, code: str) -> tuple[dict, list[str]]:
    """Only exact stock sessions. Neither absent margin balances nor repayments are zero."""
    import duckdb
    folder = ROOT.parent / "reference-days"
    try:
        if (date.fromisoformat(day).isoformat() != day
                or not re.fullmatch(r"(?:6[0-9]{5}\.SH|(?:00|30)[0-9]{4}\.SZ)", code)):
            raise ValueError
        manifest = json.loads((folder / "current.json").read_bytes())
        data = manifest["datasets"]
        index = {row["id"]: row for row in data}
        if (manifest["schema"] != "chives-supplement-v1" or len(index) != len(data)
                or set(index) != set(REFERENCE_FIELDS)):
            raise ValueError
    except (OSError, KeyError, ValueError, TypeError):
        return {}, list(REFERENCE_FIELDS)
    found, absent = {}, []
    sh = code.endswith(".SH")
    with duckdb.connect(config={"threads": 1}) as con:
        for key, fields in REFERENCE_FIELDS.items():
            try:
                entry = index[key]
                if not entry["from"] <= day <= entry["to"]:
                    raise ValueError
                margin = key == "margin-detail"
                filename = ("margin/margin-detail.parquet" if margin else
                            "reference/" + ("price_limits" if key == "price-limits" else "share_capital_daily")
                            + "/" + day[:4] + ".parquet")
                meta, = [f for f in entry["files"] if f["path"] == filename]
                path = _verified_file(folder, meta, 96 if margin else 32)
                condition = "market=? AND code=?" if margin else "symbol=?"
                args = (["sse" if sh else "szse", code[:6]] if margin
                        else [code[:6] + (".XSHG" if sh else ".XSHE")])
                cur = con.execute(f"SELECT {fields} FROM read_parquet(?) WHERE date=? AND {condition} LIMIT 2",
                                  [str(path), day, *args])
                row, = cur.fetchall()
                record = dict(zip((d[0] for d in cur.description), row))
                record.update(date=day, code=code)
                json.dumps(record, allow_nan=False)
                found[key] = record
            except (OSError, TypeError, KeyError, ValueError, duckdb.Error):
                absent.append(key)
    return found, absent


def selected_industry(day: str, code: str) -> dict | None:
    """Only show changes known by the completed session. Never expose the next change."""
    import duckdb
    try:
        if date.fromisoformat(day).isoformat() != day or not re.fullmatch(
                r"(?:6[0-9]{5}\.SH|(?:00|30)[0-9]{4}\.SZ)", code):
            return None
        idx = json.loads((ROOT / "current.json").read_bytes())
        item = idx["industry"]
        meta, = item["files"]
        if (idx["schema"] != "chives-supplement-v1" or item["id"] != "sw-history"
                or meta["path"] != "reference/sw-history.parquet" or item["dateColumn"] != "known"
                or not item["from"] <= day <= item["to"]):
            return None
        path = _verified_file(ROOT, meta, 4)
        with duckdb.connect(config={"threads": 1}) as con:
            rows = con.execute(
                "SELECT industry_code, start_date, update_time, known FROM read_parquet(?) "
                "WHERE symbol=? AND known<=? ORDER BY known DESC LIMIT 2",
                [str(path), code[:6], day]).fetchall()
        if not rows or (len(rows) == 2 and rows[0][3] == rows[1][3]):
            return None
        sw3, start, updated, known = rows[0]
        if (not re.fullmatch(r"[0-9]{6}", sw3) or max(start, updated) != known
                or any(date.fromisoformat(v).isoformat() != v for v in (start, updated))):
            return None
        return dict(date=day, code=code, sw3=sw3, start_date=start, update_date=updated, known=known)
    except (OSError, KeyError, TypeError, ValueError, duckdb.Error):
        return None
