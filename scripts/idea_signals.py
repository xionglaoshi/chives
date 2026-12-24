"""Local signal-only research. No broker, account, network or model access."""
import hashlib
import json
import math
import re
import sqlite3
import sys
from pathlib import Path
from statistics import mean, median

import numpy as np

from fund_mechanical import metric_series
from fund_conditions import OPERATORS
from fund_composite import _vote


def describe(events):
    values = [e['change'] for e in events if e.get('change') is not None]
    return dict(count=len(events), valid=len(values), up=sum(v > 0 for v in values),
                average=mean(values) if values else None,
                median=median(values) if values else None,
                stocks=len({e['code'] for e in events}), days=len({e['date'] for e in events}))


def compare(events):
    return dict(all=describe(events),
                included=describe([e for e in events if e['selected'] is True]),
                excluded=describe([e for e in events if e['selected'] is False]),
                unknown=describe([e for e in events if e['selected'] is None]))


def evaluate(metrics, conditions):
    evidence = []
    for c in conditions:
        left = metrics[c['left']]
        right = c['right']
        limit = (metrics[right] if isinstance(right, str) else right) * c.get('multiplier', 1)
        ok = bool(OPERATORS[c['op']](left, limit)) if math.isfinite(left) and math.isfinite(limit) else None
        evidence.append(dict(value=float(left) if math.isfinite(left) else None,
                             limit=float(limit) if math.isfinite(limit) else None, passed=ok))
    states = [item['passed'] for item in evidence]
    return (None if None in states else all(states)), evidence


def archived_bars(db, code, start, cutoff):
    # Do not infer the signal universe from future delistings. Only restore
    # quotations of an explicitly requested code, never listing labels.
    return db.execute("""
        WITH latest AS (
          SELECT a.sha256,a.listed_on,a.removed_on
          FROM ended_history_archive a JOIN ended_listing l
            ON l.archive_sha256=a.listing_sha256 AND l.code=a.code
            AND l.listed_on=a.listed_on AND l.removed_on=a.removed_on
          WHERE a.code=? AND date(a.observed_at,'+8 hours')<=?
            AND a.listed_on<=? AND a.removed_on>?
          ORDER BY julianday(a.observed_at) DESC,a.sha256 DESC LIMIT 1
        )
        SELECT b.date,b.open,b.high,b.low,b.close,b.volume,b.adj_factor
        FROM latest a JOIN ended_history_bar b ON b.archive_sha256=a.sha256
        WHERE b.date BETWEEN ? AND ? AND b.date>=a.listed_on AND b.date<a.removed_on
        ORDER BY b.date
    """, (code, cutoff, cutoff, start, start, cutoff))


def run(db, request):
    start, end, cutoff = (request[k] for k in ('start', 'end', 'cutoff'))
    codes = sorted(set(request['codes']))
    window = request['window']
    rule = request['rule']
    if not (start <= end <= cutoff and 1 <= len(codes) <= 500 and
            all(re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', c) for c in codes) and
            window in (1, 5, 10, 20) and rule['base'] and rule['filter']):
        raise ValueError('请检查研究时间、标的、窗口及对照条件')
    vote = request.get('vote')
    if vote:
        params = json.loads((Path(__file__).resolve().parents[1] / 'config/fund-native-parameters.json').read_text())
        minimum = params['nr7']['volumeRatio']['default']
    days = [r[0] for r in db.execute('SELECT date FROM calendar WHERE date<=? ORDER BY date', (cutoff,))]
    first = next((i for i, day in enumerate(days) if start <= day <= end), None)
    if first is None:
        raise ValueError('区间内没有可用交易日')
    days = days[max(0, first - 254):]
    indexes = {d: i for i, d in enumerate(days)}
    needed = max(m.get('sessions', 0) + m.get('lag', 0) +
                 (m['kind'] != 'sma') for m in rule['metrics'].values())
    if not 1 <= needed <= 253:
        raise ValueError('指标周期超出范围')
    # Compare the same observations, independently of rule parameters.
    inputs = hashlib.sha256(json.dumps([days, codes, start, end, window]).encode())
    events, audit = [], []
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    archive = {'ended_history_archive','ended_history_bar','ended_listing'} <= tables
    suspended = set()
    if {'security_status_archives','security_status_rows'} <= tables:
        for date, digest in db.execute("""
            SELECT session,sha256 FROM (
              SELECT session,sha256,row_number() OVER (
                PARTITION BY session ORDER BY julianday(observed_at) DESC,sha256 DESC
              ) AS priority FROM security_status_archives
              WHERE session BETWEEN ? AND ? AND date(observed_at,'+8 hours')<=?
            ) WHERE priority=1
        """, (days[0], days[-1], cutoff)):
            suspended.update((code,date) for code, in db.execute(
                "SELECT code FROM security_status_rows WHERE archive_sha256=? AND trading=0", (digest,)))
    for code in codes:
        bars = np.full((6, len(days)), np.nan)
        rows = db.execute(
                'SELECT date,open,high,low,close,volume,adj_factor FROM bars WHERE code=? AND date BETWEEN ? AND ?',
                (code, days[0], days[-1])).fetchall()
        # Avoid splicing differently adjusted series across listing episodes.
        recovered = not rows and archive
        if recovered:
            rows = archived_bars(db, code, days[0], days[-1])
        for day, op, hi, lo, close, volume, factor in rows:
            if (code,day) in suspended:
                continue
            if day in indexes and all(v is not None and math.isfinite(v) for v in (op, hi, lo, close, volume, factor)) and factor > 0 and volume > 0 and 0 < lo <= close <= hi and lo <= op <= hi:
                bars[:, indexes[day]] = op*factor, hi*factor, lo*factor, close*factor, volume, factor
        inputs.update(bars.astype('<f8', copy=False).tobytes())
        padded = np.pad(bars, ((0, 0), (needed-1, 0)), constant_values=np.nan)
        matrix = np.lib.stride_tricks.sliding_window_view(padded, needed, axis=1)
        with np.errstate(all='ignore'):
            series = metric_series(rule['metrics'], matrix[3], matrix[1], matrix[2], matrix[4])
        if vote:
            prev55 = np.lib.stride_tricks.sliding_window_view(np.pad(bars[1], (55, 0), constant_values=np.nan), 56)[:, :-1]
            ranges = np.lib.stride_tricks.sliding_window_view(np.pad(bars[1]-bars[2], (7, 0), constant_values=np.nan), 8)[:, :-1]
            prior = np.lib.stride_tricks.sliding_window_view(np.pad(bars[4], (20, 0), constant_values=np.nan), 21)[:, :-1]
            ratio = bars[4]/prior.mean(1)
            breakout = bars[3] > prev55.max(1)
            nr7 = (ranges[:, -1] == ranges.min(1)) & (bars[3] > prev55[:, -1]) & (ratio >= minimum)
            votes, _ = _vote(dict(mode=vote), [dict(weight=50),dict(weight=50)], np.array([breakout,nr7]))
        prev = None
        last = -window
        for i, day in enumerate(days):
            if day > end:
                break
            metrics = {k: v[i] for k, v in series.items()}
            base, a = evaluate(metrics, rule['base'])
            selected, b = evaluate(metrics, rule['filter'])
            if vote:
                known = bool(np.isfinite(prev55[i]).all() and np.isfinite(ranges[i]).all() and np.isfinite(ratio[i]) and np.isfinite(bars[3,i]))
                base = bool(breakout[i] or nr7[i]) if known else None
                selected = bool(votes[i]) if known else None
                a = [dict(value=float(bars[3,i]) if known else None,limit=float(prev55[i].max()) if known else None,passed=bool(breakout[i]) if known else None)]
                # Keep the component checks separate so the quiz can present inputs
                # without giving away the vote or conflating it with the volume test.
                b = [
                    dict(value=float(ratio[i]) if known else None, limit=minimum,
                         passed=bool(ratio[i] >= minimum) if known else None),
                    dict(value=float(ranges[i,-1]) if known else None,
                         limit=float(ranges[i].min()) if known else None,
                         passed=bool(ranges[i,-1] == ranges[i].min()) if known else None),
                    dict(value=float(bars[3,i]) if known else None,
                         limit=float(prev55[i,-1]) if known else None,
                         passed=bool(bars[3,i] > prev55[i,-1]) if known else None)
                ]
            reason = ('缺少历史数据' if base is None else '基础条件未满足' if not base else
                      '前日状态未知' if prev is None else '连续信号' if prev else
                      '同股窗口内重复' if i-last < window else '新信号')
            prev = base
            if day < start:
                continue
            factor = bars[5, i]
            known = math.isfinite(factor)
            price = lambda col: round(float(bars[col, i]/factor), 6) if known else None
            warm = []
            if i == 0 or days[i-1] < start:
                for v in bars[3, max(0, i-119):i]:
                    if math.isfinite(v):
                        warm.append(float(v))
                    else:
                        warm.clear()
            audit.append(dict(code=code, date=day, reason=reason, base=a, filters=b,
                              volume=float(bars[4, i]) if known else None, open=price(0), close=price(3), flat=bool(bars[1, i] == bars[2, i]),
                              factor=float(factor) if known else None, warm=warm))
            if (code,day) in suspended:
                audit[-1]['suspended'] = True
            if recovered and known:
                audit[-1]['archived'] = True
            if reason != '新信号':
                continue
            last = i
            event = dict(code=code, date=day, selected=selected, change=None, status='未到期')
            events.append(event)
            if i + window >= len(days):
                continue
            opening, closing = bars[0, i+1], bars[3, i+window]
            if not (math.isfinite(opening) and math.isfinite(closing)):
                event['status'] = '缺少窗口报价'
                continue
            event.update(status='已到期', entry=days[i+1], exit=days[i+window],
                         change=float((closing/opening-1)*100))
    return dict(inputDigest=inputs.hexdigest(), summary=compare(events), events=events, audit=audit,
                coverage='指定标的日线价格观察，非全市场或成交收益', through=days[-1])


if __name__ == '__main__':
    with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+'?mode=ro', uri=True) as conn:
        conn.execute('BEGIN')
        print(json.dumps(run(conn, json.load(sys.stdin)), ensure_ascii=False, allow_nan=False))
