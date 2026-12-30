"""Chives morning feed. Read only completed daily data or a bounded batch of fresh quotes.

No account, order, position size, score or strategy is sent to a data provider.
The worker has no write access through its database connection.
"""
from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from math import isfinite
from pathlib import Path
import json
import re
import sqlite3
import statistics
import sys

ROOT = Path(__file__).resolve().parents[1]
CN = timezone(timedelta(hours=8))
CODE = re.compile(r"(?:60\d{4}\.SH|00\d{4}\.SZ)$")


def reference(root: Path, day: date, prior: date, *, preview=False):
    import duckdb

    if prior >= day:
        raise ValueError("reference date")
    db = sqlite3.connect((root / "marketdata/daily.sqlite").as_uri() + "?mode=ro", uri=True, timeout=2)
    try:
        days = [d for d, in db.execute("SELECT date FROM calendar WHERE date<=? ORDER BY date DESC LIMIT 22", (prior.isoformat(),))]
        if len(days) < 22 or days[0] != str(prior):
            raise ValueError("缺少前一交易日日历")
        daily = defaultdict(list)
        for code, d, high, close, volume, adj, name in db.execute("""
            SELECT b.code,b.date,b.high,b.close,b.volume,b.adj_factor,s.name
              FROM bars b JOIN securities s USING(code)
             WHERE b.date BETWEEN ? AND ? AND (b.code GLOB '60????.SH' OR b.code GLOB '00????.SZ')
             ORDER BY b.code,b.date DESC""", (days[-1], days[0])):
            if CODE.fullmatch(code) and close > 0 and high >= close and "ST" not in name.upper() and "退" not in name:
                daily[code].append((d, high, close, volume, adj))
        # The exact one-year window used for the historical morning factors.
        first = day.replace(year=day.year - 1, day=28 if day.month == 2 and day.day == 29 else day.day)
        annual = dict(db.execute("""SELECT code,avg(volume) FROM bars
            WHERE date>=? AND date<=? AND (code GLOB '60????.SH' OR code GLOB '00????.SZ') GROUP BY code""",
                                 (str(first), days[0])))
        # Use the latest known capital and industry, with its own price (no current valuation).
        factors = root / "research-factors/daily.parquet"
        conn = duckdb.connect(config={"threads": 2, "memory_limit": "350MB"})
        try:
            rows = conn.execute("""
                SELECT code,date,left(sw3,4),total_mv,circ_mv,limit_up,limit_uncertain,turnover_rate_f
                FROM read_parquet(?) WHERE date BETWEEN ? AND ? AND left(code,2) IN ('00','60')
                ORDER BY code,date DESC""", [str(factors), days[-1], days[0]]).fetchall()
        finally:
            conn.close()
    finally:
        db.close()
    limits, capital = {}, {}
    for code, d, sw, total, floating, up, uncertain, turn in rows:
        limits[code, str(d)] = None if uncertain else up
        if code not in capital and total and floating and total >= floating > 0:
            capital[code] = str(d), sw, total, floating, turn
    result = {}
    for code, bars in daily.items():
        if not bars or bars[0][0] != days[0] or code not in capital:
            continue
        capday, industry, total, floating, turn = capital[code]
        cap = next((row for row in bars if row[0] == capday), None)
        if not cap or not cap[2]:
            continue
        current = bars[0]
        row = result[code] = {"industry": industry, "prior": current[2], "asOf": capday}
        # Keep independently known inputs in the workbench even when the trading
        # screen cannot establish the entire 20-day limit-price history.
        if preview:
            row.update(total=total/cap[2], history=[annual.get(code)])
            observed = {b[0] for b in bars[:21]}
            row["missingBar"] = next((d for d in days[:21] if d not in observed), None)
            if [b[0] for b in bars[:5]] == days[:5] and all(b[3] > 0 for b in bars[:5]):
                row["adv"] = sum(b[3] for b in bars[:5])/5
        if len(bars) < 21 or [b[0] for b in bars[:21]] != days[:21] or not annual.get(code):
            continue
        if any(b[3] <= 0 for b in bars[:5]):
            continue
        touched, sealed = [], []
        for i, (d, high, close, _, factor) in enumerate(bars[:20]):
            # Only the main board is in scope. A changed adjustment without an
            # observed reference price must never be classified as a limit day.
            previous = bars[i+1]
            if (code, d) in limits:
                up = limits[code, d]
            elif factor == previous[4] and factor:
                up = ((round(previous[2]*100)*11+5)//10)/100
            else:
                up = None
            if not up or up <= 0:
                if preview:
                    row["missingLimit"] = d
                break
            if high >= up - .001:
                touched.append(i+1)
            if abs(close-up) < .001:
                sealed.append(i+1)
        else:
            if not touched or touched[0] > 5:
                continue
            def price(i):
                return bars[i][2]*bars[i][4]
            if min(price(i) for i in range(21)) <= 0:
                continue
            returns = [price(i)/price(i+1)-1 for i in range(20)]
            floating /= cap[2]
            row.update(total=total/cap[2], floating=floating, adv=sum(b[3] for b in bars[:5])/5,
                       hit=touched[0], age=sealed[0] if sealed else None,
                       touchDay=days[touched[0]-1],
                       history=[annual[code], None, None, None, int(touched[0] in sealed),
                                int(1 in sealed), *[price(0)/price(i)-1 for i in (1, 5, 20)],
                                statistics.stdev(returns), turn if capday == days[0] and turn is not None
                                else 100*current[3]/floating, len(touched), len(sealed), sum(n <= 5 for n in sealed)])
    if len(result) < 2000:
        raise ValueError("主板昨日行情、股本或行业覆盖不足")
    return result


def quotes(day, codes):
    sys.path.insert(0, str(ROOT / "packages/chives-data/src"))
    from chives_data.market_breadth import QUOTE_BATCH_SIZE
    from chives_data.sources import Sources
    from chives_data.transport import HostGovernor, UpstreamError
    if not 0 < len(codes) <= 4500 or not all(CODE.fullmatch(c) for c in codes):
        raise ValueError("证券代码不符合主板行情范围")
    sources = Sources(HostGovernor())
    symbols = {c[-2:].lower()+c[:6]: c for c in codes}
    keys = list(symbols)

    def fetch(i):
        try:
            return sources.tencent_quotes(keys[i:i+QUOTE_BATCH_SIZE], budget=5)
        except UpstreamError:
            return {}

    results = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        for batch in pool.map(fetch, range(0, len(keys), QUOTE_BATCH_SIZE)):
            received = datetime.now(CN)
            for key, q in batch.items():
                stamp = q.get("quote_time")
                if not stamp or stamp.date() != day or stamp > received or key not in symbols:
                    continue
                values = [q.get(k) for k in ("price", "prev_close", "open", "high", "limit_up", "limit_down")]
                if not all(v and isfinite(v) and v > 0 for v in values):
                    continue
                px, prev, opening, high, up, lo = values
                if not lo <= min(px, opening) <= max(px, opening) <= high <= up or "ST" in q["name"].upper():
                    continue
                results[symbols[key]] = dict(price=px, prev=prev, open=opening, high=high, up=up, lo=lo,
                                             stamp=stamp.isoformat())
    return results


if __name__ == "__main__":
    operation, date_text, *args = sys.argv[1:]
    day = date.fromisoformat(date_text)
    if operation in ("reference", "preview"):
        data = reference(ROOT / "runtime", day, date.fromisoformat(args[0]), preview=operation=="preview")
    elif operation == "quotes":
        data = quotes(day, args)
    else:
        raise ValueError("unknown request")
    print(json.dumps(data, allow_nan=False, separators=(",", ":")))
