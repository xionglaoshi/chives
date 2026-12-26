"""Read only the published session snapshot. No paths or SQL come from callers."""
from __future__ import annotations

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
                digest = meta["sha256"]
                if not (item["from"] <= day <= item["to"] and re.fullmatch("[0-9a-f]{64}", digest)):
                    raise ValueError
                path = ROOT / (digest + ".parquet")
                if path.is_symlink() or not 0 < path.stat().st_size == meta["bytes"] <= 32 * 1024**2:
                    raise ValueError
                if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                    raise ValueError
                if not con.execute(f"SELECT 1 FROM read_parquet(?) WHERE {field}=? LIMIT 1",
                                   [str(path), day]).fetchone():
                    raise ValueError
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
