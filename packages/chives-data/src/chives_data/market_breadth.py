"""Compute intraday breadth from fresh quotes of the shared listed universe."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, time, timedelta
import json
import os
from pathlib import Path
import sqlite3
from time import monotonic

from .transport import UpstreamError

QUOTE_BATCH_SIZE = 450
FRESH_QUOTES = timedelta(minutes=2)
TRADING_CALENDAR = Path(os.environ.get("CHIVES_TRADING_CALENDAR", Path(__file__).resolve().parents[4] / "config/trade_calendar.json"))


def symbols_on(daily: Path, now: datetime) -> list[str]:
    from cn_daily_store.listing_history import prepare_listed_securities

    day = now.date().isoformat()
    with closing(sqlite3.connect(daily.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        recorded = db.execute("SELECT 1 FROM calendar WHERE date=?", (day,)).fetchone()
        if not recorded and (not TRADING_CALENDAR.is_file() or day not in json.loads(TRADING_CALENDAR.read_bytes())):
            raise UpstreamError("breadth_no_session", circuit=False)
        prepare_listed_securities(db, day, as_of=now)
        rows = db.execute("""SELECT code FROM listed_securities
                             WHERE code GLOB '6*.SH' OR code GLOB '0*.SZ' OR code GLOB '3*.SZ'
                             ORDER BY code""")
        return [code[-2:].lower() + code[:6] for code, in rows]


def quote_window(now: datetime) -> datetime:
    current = now.time()
    if current < time(9, 30):
        raise UpstreamError("breadth_before_open", circuit=False)
    if time(11, 30) <= current < time(13):
        return now.replace(hour=11, minute=28, second=0, microsecond=0)
    session_start = (time(15) if current >= time(15) else time(13) if current >= time(13) else time(9, 30))
    opening = datetime.combine(now.date(), session_start, now.tzinfo)
    return opening if current >= time(15) else max(opening, now - FRESH_QUOTES)


def count_quotes(symbols, quotes, now, observed_through) -> dict:
    earliest = quote_window(now)
    times = []
    up = down = flat = not_traded = 0
    for symbol in symbols:
        row = quotes.get(symbol, {})
        stamp = row.get("quote_time")
        volume = row.get("volume_lots")
        price, previous = row.get("price"), row.get("prev_close")
        if stamp is None or not earliest <= stamp <= observed_through or volume is None or volume < 0:
            continue
        if volume == 0:
            not_traded += 1
        elif price is not None and previous is not None and min(price, previous) > 0:
            up += price > previous
            down += price < previous
            flat += price == previous
        else:
            continue
        times.append(stamp)
    if not times or up + down + flat == 0 or len(times) * 100 < len(symbols) * 95:
        raise UpstreamError("breadth_coverage_below_threshold", circuit=False)
    return {"up_count": up, "down_count": down, "flat_count": flat, "not_traded_count": not_traded,
            "covered": len(times), "expected": len(symbols), "method": "listed_quotes",
            "as_of": min(times).isoformat(timespec="seconds"),
            "up_ratio_pct": round(up / (up + down) * 100, 2) if up + down else None}


def listed_quote_breadth(daily: Path, source, now: datetime, clock) -> dict:
    quote_window(now)
    symbols = symbols_on(daily, now)
    if len(symbols) < 4500:
        raise UpstreamError("breadth_universe_incomplete", circuit=False)
    batches = [symbols[start:start + QUOTE_BATCH_SIZE] for start in range(0, len(symbols), QUOTE_BATCH_SIZE)]
    deadline = monotonic() + 3.0

    def fetch(batch):
        remaining = deadline - monotonic()
        if remaining <= 0:
            return {}
        try:
            return source.tencent_quotes(batch, budget=remaining)
        except UpstreamError:
            return {}

    quotes = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        for rows in pool.map(fetch, batches):
            quotes.update(rows)
    return count_quotes(symbols, quotes, now, clock())
