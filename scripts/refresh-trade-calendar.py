#!/usr/bin/env python3
"""Refresh the running instance without modifying versioned files."""
import os
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from session_calendar import extend

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(os.environ.get("CHIVES_TRADING_CALENDAR", ROOT/"runtime/trade_calendar.json"))


def main() -> int:
    try:
        import akshare as ak
        df = (getattr(ak, "calendar_trade_date_hist_sina", None) or ak.tool_trade_date_hist_sina)()
        days = sorted({str(d)[:10] for d in df["trade_date"]})
        if not days or days[-1] < datetime.now(timezone(timedelta(hours=8))).date().isoformat():
            raise ValueError("交易日历未覆盖北京时间今天")
        last=days[-1]
        if not extend(ROOT/"config/trade_calendar.json",OUT,days):
            print(f"calendar unchanged through {last}")
            return 0
    except Exception as exc:
        print(f"calendar refresh failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {OUT} ({len(days)} days, {days[0]}..{last})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
