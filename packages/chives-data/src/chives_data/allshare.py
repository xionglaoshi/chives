"""CSI All Share total return closes. Also deployed with the isolated rating job."""
from __future__ import annotations

import json
import math
import os
import tempfile
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

CODE = "H00985"
NAME = "中证全指全收益"
PRICE = "000985.SH"
URL = "https://www.csindex.com.cn/csindex-home/perf/index-perf"
ZONE = timezone(timedelta(hours=8))
_LOCK = threading.Lock()


def valuation(rows):
    # Preserve the provider's two series. They do not document a 10-year TTM percentile here.
    result = []
    for row in rows:
        if str(row.get("指数代码", "")).zfill(6) != "000985" or row.get("指数中文简称") != "中证全指":
            raise ValueError("全指估值来源不符")
        date = datetime.fromisoformat(str(row["日期"])[:10]).date().isoformat()
        result.append({"date": date, **{k: float(row[k]) if valid(row.get(k)) else None
                                        for k in ("市盈率1", "市盈率2", "股息率1", "股息率2")}})
    result.sort(key=lambda item: item["date"])
    return {"scope": "index", "index": "中证全指", "code": PRICE, "series": result,
            "current": result[-1] if result else None, "percentile": None}


def valid(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def fetch(start, end, sessions, governor=None):
    url = (f"{URL}?indexCode={CODE}&startDate={start.replace('-', '')}"
           f"&endDate={end.replace('-', '')}")
    req = Request(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.csindex.com.cn/"})
    if governor is not None:
        result = json.loads(governor.request(
            "www.csindex.com.cn", "/csindex-home/perf/index-perf",
            params=dict(indexCode=CODE, startDate=start.replace("-", ""), endDate=end.replace("-", "")),
            headers={"Referer": "https://www.csindex.com.cn/"}
        ))
    else:
        with urlopen(req, timeout=12) as res:
            result = json.loads(res.read(8_000_000))
    if str(result.get("code")) != "200" or not result.get("data"):
        raise ValueError("中证全指全收益收盘数据缺失")
    closes = {}
    for row in result["data"]:
        if row["indexCode"] != CODE or row["indexNameCn"] != NAME or not valid(row["close"]):
            raise ValueError("全收益指数代码、名称或点位不符")
        day = datetime.strptime(row["tradeDate"], "%Y%m%d").date().isoformat()
        # The provider may prepend a carry-forward starting point on a holiday.
        if day not in sessions or not start <= day <= end:
            continue
        if day in closes and closes[day] != row["close"]:
            raise ValueError(f"{CODE} {day} 点位冲突")
        closes[day] = row["close"]
    return closes


def paths():
    db = os.environ.get("CN_DAILY_STORE_DB")
    root = Path(__file__).resolve().parents[4]
    folder = Path(db).parent if db else root / "runtime/marketdata"
    calendar = folder.parent / "trade_calendar.json"
    return folder / f"{CODE}.json", calendar if calendar.exists() else root / "config/trade_calendar.json"


def read(target):
    if not target.exists():
        return {}
    payload = json.loads(target.read_text(encoding="utf-8"))
    if payload.get("code") != CODE or payload.get("provider") != URL:
        raise ValueError("全收益行情缓存来源不符")
    closes = payload["closes"]
    if not isinstance(closes, dict) or not all(map(valid, closes.values())):
        raise ValueError("全收益行情缓存异常")
    return closes


def refresh(target, calendar, now, force=False, public=False, governor=None):
    now = now.astimezone(ZONE)
    cutoff = (now.date() - timedelta(days=int(now.hour < 15))).isoformat()
    days = [d for d in json.loads(calendar.read_text()) if "2004-12-31" <= d <= cutoff]
    if not days or (now.date() - datetime.fromisoformat(days[-1]).date()).days > 15:
        raise ValueError("全收益交易日历待更新")
    with _LOCK:
        closes = read(target)
        missing = next((d for d in days if d not in closes), None)
        if missing or force:
            start = min(missing or days[-1], days[-10:][0])
            updates = fetch(start, days[-1], set(days), governor)
            if days[-1] not in updates or set(days).difference(closes, updates):
                raise ValueError("中证全指全收益交易日缺失，保留已核验数据")
            closes.update(updates)
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile("w", dir=target.parent, delete=False) as f:
                json.dump(dict(code=CODE, provider=URL, closes=closes), f, sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
            if public:
                os.chmod(f.name, 0o644)
            os.replace(f.name, target)
        return {day: closes[day] for day in days}


def snapshot(now, governor=None):
    target, calendar = paths()
    try:
        return refresh(target, calendar, now, governor=governor), False
    except Exception:  # Transport failures can only use dated, verified closes.
        cutoff = now.astimezone(ZONE)
        end = (cutoff.date() - timedelta(days=int(cutoff.hour < 15))).isoformat()
        return {d: x for d, x in read(target).items() if d <= end}, True


if __name__ == "__main__":
    prices = refresh(*paths(), datetime.now(ZONE), force=True)
    print(CODE, len(prices), min(prices), max(prices), prices[max(prices)])
