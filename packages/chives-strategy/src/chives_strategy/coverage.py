"""Daily input coverage for the same security universe used by the engine."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from cn_daily_store import DailyStore

MIN_COVERAGE = 0.95
LOOKBACK_SESSIONS = 10


def daily_coverage(store: DailyStore, day: str) -> dict[str, Any]:
    expected = set(store.universe(day))
    present = {
        row["code"] for row in store.conn.execute(
            "SELECT code FROM bars WHERE date=? AND open>0 AND high>0 AND low>0 "
            "AND close>0 AND adj_factor>0 AND volume>0", (day,),
        )
    }
    valid = len(expected & present)
    ratio = valid / len(expected) if expected else None
    if ratio is not None and ratio >= MIN_COVERAGE:
        status, reason = "complete", None
    elif valid:
        status, reason = "partial", "可用日线覆盖未达 95%，缺失可能包含停牌"
    else:
        status, reason = "missing", "没有合格证券日线" if expected else "无可核对的合格证券"
    return {
        "expected": len(expected), "valid": valid, "missing": len(expected) - valid,
        "ratio": ratio, "status": status, "reason": reason,
    }


def coverage_for(path: Path, day: str) -> dict[str, Any]:
    try:
        with DailyStore(path) as store:
            if store.calendar(day, day):
                return daily_coverage(store, day)
            latest = store.latest_trading_day()
            if latest is not None and day < latest.isoformat():
                return empty_coverage("not_trading_day", "该日不在已取得的交易日历中")
            return empty_coverage("missing", "交易日历尚未覆盖该日")
    except (FileNotFoundError, RuntimeError, sqlite3.Error):
        return empty_coverage("missing", "日线库不存在或不可读")


def empty_coverage(status: str, reason: str) -> dict[str, Any]:
    return {"expected": 0, "valid": 0, "missing": 0, "ratio": None, "status": status, "reason": reason}
