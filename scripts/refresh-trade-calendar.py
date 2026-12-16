#!/usr/bin/env python3
"""Write config/trade_calendar.json (JSON array of YYYY-MM-DD trading days) from AKShare's Sina calendar.

Run with a Python that has akshare (e.g. the shared Chives environment). The cn-watch engine reads the file (`calendar: {source: file}`)
and stays free of the akshare dependency. Exits non-zero and leaves the old file untouched on any failure.
"""
import json
import sys
from datetime import date
from pathlib import Path
from tempfile import NamedTemporaryFile

OUT = Path(__file__).resolve().parent.parent / "config/trade_calendar.json"


def main() -> int:
    try:
        import akshare as ak
        df = (getattr(ak, "calendar_trade_date_hist_sina", None) or ak.tool_trade_date_hist_sina)()
        days = sorted({str(d)[:10] for d in df["trade_date"]})
        if len(days) <= 1000 or not all(date.fromisoformat(d).isoformat() == d for d in days):
            raise ValueError("交易日历缺失或日期格式错误")
        if OUT.exists():
            old = json.loads(OUT.read_text(encoding="utf-8"))
            if old and max(old) > days[-1]:
                raise ValueError("新版交易日历结束日期早于现有文件")
    except Exception as exc:
        print(f"calendar refresh failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    last = days[-1]
    if last < date.today().isoformat():
        print(f"calendar ends at {last}, before today; refusing to write", file=sys.stderr)
        return 1
    with NamedTemporaryFile(dir=OUT.parent, mode="w", encoding="utf-8", delete=False) as stream:
        json.dump(days, stream)
    tmp = Path(stream.name)
    try:
        if OUT.exists():
            tmp.chmod(OUT.stat().st_mode & 0o777)
        tmp.replace(OUT)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"wrote {OUT} ({len(days)} days, {days[0]}..{last})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
