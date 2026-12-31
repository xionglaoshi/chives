"""Point-in-time daily inputs for the sector rotation executor. No portfolio or forward labels here."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import gzip
import numpy as np
import pandas as pd
import duckdb
from fund_rotation_sources import INDUSTRIES, inputs

ROOT = Path(__file__).resolve().parents[1]
TITLES = dict(INDUSTRIES.values())


def pulse(dates, sectors, benchmark):
    idx = pd.DatetimeIndex(dates)
    pairs = {key: pd.DataFrame.from_dict(sectors[code], orient='index').reindex(dates)
             for code, (key, _) in INDUSTRIES.items()}
    p, amt = (pd.DataFrame({key: v[n].to_numpy() for key, v in pairs.items()}, index=idx)
              for n in range(2))
    m = pd.Series([benchmark[d] for d in dates], index=idx, dtype=float)
    if not (m > 0).all():
        raise ValueError('交易基准收盘无效')
    req = np.where(idx < '2021-12-13', 28, 31)
    priced = p.gt(0).sum(axis=1).eq(req)
    traded = amt.gt(0).sum(axis=1).eq(req)
    share = amt.div(amt.sum(axis=1), axis=0).mul(100).where(traded, axis=0)
    q = p.ffill(limit=2)

    def ret(x, w):
        return (x/x.shift(w)-1)*100

    def relative(w):
        return ret(q, w).sub(ret(m, w), axis=0)

    def rank(x):
        return x.rolling(240, min_periods=120).rank(pct=True)

    short = share.rolling(5, min_periods=4).mean()
    normal = share.rolling(20, min_periods=17).mean()
    ratio = short / share.rolling(60, min_periods=52).mean()
    r20 = ret(q, 20)
    breadth = r20.gt(0).sum(axis=1)/r20.count(axis=1)
    valid = (p.gt(0) & amt.gt(0) & relative(120).notna() &
             relative(1).rolling(120, min_periods=104).std().notna()).mul(priced & traded, axis=0)
    quiet = ((rank(normal) <= .2) & (share/normal >= 1.2) & (relative(20) <= -3) &
             (relative(1).rolling(60, min_periods=52).std() >= 1.4)).mul(breadth <= .2, axis=0)
    turn = (ratio >= 1.3) & (ret(q, 3).rank(axis=1, pct=True) >= .95) & (relative(60) <= -8)
    breakout = ((normal >= 4) & (p >= q.shift(1).rolling(60, min_periods=52).max()) &
                (rank(short) >= .95) & (relative(3) <= 3)).mul(ret(m, 20) >= 3, axis=0)
    triggers = {'冷门放量': quiet, '弱转强': turn, '温和突破': breakout}
    # Activate the cooldown only on the next fully priced session. Never look ahead for that session.
    cooldown = {}
    pending = set()
    flags = {}
    for k, d in enumerate(idx):
        if priced.iat[k]:
            for g in pending:
                cooldown[g] = d + pd.DateOffset(months=6)
            pending.clear()
        if d < pd.Timestamp('2022-01-01'):
            continue
        for j, g in enumerate(p.columns):
            if not valid.iat[k, j] or g in pending or (g in cooldown and d < cooldown[g]):
                continue
            hit = [name for name, mask in triggers.items() if mask.iat[k, j]]
            if hit:
                flags[k, g] = '+'.join(hit)
                pending.add(g)
    r10 = ret(p, 10)
    ex10 = r10.sub(ret(m, 10), axis=0)
    ex20 = ret(p, 20).sub(ret(m, 20), axis=0)
    ma10, ma20 = p.rolling(10).mean(), p.rolling(20).mean()
    soft = (p < ma10) & (ex10 < -1) & (r10 < 0)
    fading = (p < ma20) & (ex20 <= 0)
    markets = ret(m, 5)
    days = {}
    for k in range(121, len(dates)):
        groups = {}
        for j, g in enumerate(p.columns):
            if not (p.iat[k, j] > 0):
                continue
            groups[g] = dict(name=TITLES[g], price=float(p.iat[k, j]), alert=flags.get((k, g), ''),
                             above=bool(p.iat[k, j] > ma10.iat[k, j]),
                             weak=bool(soft.iat[k, j] and soft.iat[k-1, j]),
                             fading=bool(fading.iat[k, j] and fading.iat[k-1, j]),
                             rising=bool(r10.iat[k, j] > 0), excess=number(ex10.iat[k, j]),
                             share=number(share.iat[k, j]), ratio=number(ratio.iat[k, j]), picks=[])
        days[dates[k]] = dict(day=dates[k], market=m.iat[k], market5=markets.iat[k],
                              complete=bool(priced.iat[k] and traded.iat[k]), sectors=groups)
    return days


def number(v):
    return float(v) if np.isfinite(v) else None


def balances(db, directory, start, end):
    base = directory/'daily.parquet'
    last = db.execute('select max(date) from read_parquet(?) where financing_balance is not null and date<=?',
                      [str(base), end]).fetchone()[0]
    if not last:
        raise ValueError('缺少历史融资余额')
    return last


def universe(conn, calendar, first, last):
    symbols = sorted({row[0] for row in conn.execute(
        "select code from securities where list_date<=? union select code from ended_history_archive where listed_on<=?", (last, last))
        if row[0].endswith(('.SH', '.SZ'))})
    ids = {v: i for i, v in enumerate(symbols)}
    dates = {v: i for i, v in enumerate(calendar)}
    # Preserve adjusted highs/lows for the rolling three-calendar-year exclusion, including delisted names.
    values = np.full((7, len(calendar), len(symbols)), np.nan)
    query = 'select code,date,high,low,close,volume,amount,adj_factor,open '
    for table in ('from bars where ', 'from ended_history_bar b join ended_history_archive e on '
                  'b.archive_sha256=e.sha256 where date between listed_on and removed_on and '):
        rows = conn.execute(query + table + 'date>=? and date<=? and volume>0', (calendar[0], last))
        while chunk := rows.fetchmany(50000):
            batch = [s for s in chunk if s[0] in ids and s[1] in dates]
            if not batch:
                continue
            i = np.array([dates[r[1]] for r in batch])
            j = np.array([ids[r[0]] for r in batch])
            keep = np.isnan(values[2, i, j])
            values[:, i[keep], j[keep]] = np.asarray([s[2:] for s in batch], float)[keep].T
    names = {}
    for c, d, name in conn.execute('select code,start_date,name from names where start_date<=? order by start_date', (last,)):
        if c in ids:
            names.setdefault(c, []).append((d, name))
    return np.array(symbols), ids, names, values


def financial(db, directory, ids, days):
    # A filing becomes usable next session. A later revision cannot overwrite an earlier day.
    data = np.full((4, len(days), len(ids)), np.nan, dtype=np.float32)
    known = np.zeros((len(days), len(ids)), dtype=np.int32)
    seen = {}
    query = """select code,period_end,greatest(disclosed,ttm_disclosed,prior_disclosed) as avail,
        profit_ttm,parent_equity,operating_cash_ttm,profit_yoy,revenue_yoy
        from read_parquet(?) where ttm_disclosed is not null order by code,avail,period_end"""
    for code, period, pub, profit, equity, cash, growth, revenue in db.execute(
            query, [str(directory/'fundamentals.parquet')]).fetchall():
        if code not in ids or not pub or period < seen.get(code, ''):
            continue
        seen[code] = period
        lo = days.searchsorted(str(pub), side='right')
        hi = days.searchsorted(str(np.datetime64(str(pub), 'D') + np.timedelta64(180, 'D')))
        if lo >= hi:
            continue
        j = ids[code]
        if not profit or not equity or profit <= 0 or equity <= 0:
            data[:, lo:hi, j] = np.nan
        else:
            data[:, lo:hi, j] = np.array([profit/equity, growth, revenue, cash/profit if cash is not None else None],
                                         dtype=np.float32)[:, None]
        known[lo:hi, j] = int(str(pub).replace('-', ''))
    return data, known


def factors(db, directory, days, ids, balance, raw):
    shape = (len(days), len(ids))
    sectors = np.zeros(shape, dtype=np.int16)
    credit, cap, turn = np.full((3, *shape), np.nan)
    tradable = np.zeros(shape, bool)
    code_index = pd.Index(list(ids))
    time_index = pd.Index(days)
    query = """select date,code,try_cast(left(sw3,2) as smallint) as g,financing_balance,
        circ_mv,turnover_rate_f,limit_uncertain from read_parquet(?) where date>=? and date<=?"""
    rows = db.execute(query, [str(directory/'daily.parquet'), str(days[0]), str(days[-1])]).fetchdf()
    a, b = time_index.get_indexer(rows.date), code_index.get_indexer(rows.code)
    keep = (a >= 0) & (b >= 0)
    ij = a[keep], b[keep]
    sectors[ij] = rows.g.fillna(0).to_numpy()[keep]
    for out, name in [(credit,'financing_balance'), (cap,'circ_mv'), (turn,'turnover_rate_f')]:
        out[ij] = rows[name].to_numpy(dtype=float, na_value=np.nan)[keep]
    tradable[ij] = rows.limit_uncertain.eq(0).fillna(False).to_numpy()[keep]
    last = str(rows.date.max())
    del rows
    for d, values in balance.items():
        i = days.searchsorted(d)
        if i >= len(days) or days[i] != d:
            continue
        credit[i] = [values.get(c[:6]) for c in ids]
    if last < days[-1]:
        # Revalue only the latest known share base. A factor change requires fresh capital data.
        k = days.searchsorted(last)
        if len(days)-k > 22:
            raise ValueError('流通股本与换手资料需要更新 '+last)
        c, v, adj = raw[2, -len(days):], raw[3, -len(days):], raw[5, -len(days):]
        shares = cap[k]/c[k]
        valid_turn = np.where((turn[:k+1] > 0) & (v[:k+1] > 0), v[:k+1]*100/turn[:k+1], np.nan)
        base = pd.DataFrame(valid_turn[-20:]).ffill().iloc[-1].to_numpy()
        for n in range(k+1, len(days)):
            same = (adj[n] == adj[k]) & (shares > 0) & (base > 0)
            sectors[n] = sectors[k]
            cap[n] = np.where(same, c[n]*shares, np.nan)
            turn[n] = np.where(same, v[n]*100/base, np.nan)
            tradable[n] = same & (v[n] > 0)
    return sectors, credit, cap, turn, tradable, last


def risk_status(root, days, codes, names):
    meta = root/'research-factors/windows/index.json'
    file = meta.with_name('opening-risk.json.gz')
    risk = np.zeros((len(days), len(codes)), dtype='i1')
    digest = ''
    if file.exists() and meta.exists():
        raw = file.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        if digest != json.loads(meta.read_text())['openingRisk']['sha256']:
            raise ValueError('风险状态文件校验失败')
        info = json.loads(gzip.decompress(raw))
        locations = pd.Index(info['dates']).get_indexer(days)
        for j, code in enumerate(codes):
            data = info['states'].get(code)
            if data:
                risk[locations >= 0, j] = np.frombuffer(data.encode(), 'u1')[locations[locations >= 0]]-48
        for item in json.loads((ROOT/'config/session-risk-notices.json').read_text()):
            n = days.searchsorted(item['day'])
            if n < len(days) and days[n] == item['day'] and item['code'] in codes:
                j = np.searchsorted(codes, item['code'])
                risk[n, j] = 0 if risk[n, j] == 1 else int(item['state'])
    else:
        locations = np.full(len(days), -1)
    for j, code in enumerate(codes):
        for start, name in names.get(code, []):
            lo = days.searchsorted(start)
            if lo == len(days):
                continue
            st = 'ST' in name.upper() or '退' in name
            legacy = locations[lo:] < 0
            risk[lo:, j][legacy] = 2 if st else 1
    return risk, digest, locations


def exclusions(u, indices, price, high, low, cost, turnover, lows, ret20, cut):
    """Work only on eligible codes. No today's low before today's high assumption."""
    if not len(indices):
        return np.empty(0, bool)
    j = len(price)-len(turnover)+u
    k = max(0, u-239)
    rate = np.clip(np.nan_to_num(turnover[k:u+1, indices][::-1]/100), 0, 1)
    average = cost[k:u+1, indices][::-1]
    rate[~np.isfinite(average)] = 0
    before = np.vstack([np.ones(len(indices)), np.cumprod(1-rate[:-1], axis=0)])
    mass = rate * before * (before > .00005)
    weight = mass.sum(axis=0)
    trapped = (mass * (average > price[j, indices])).sum(axis=0)
    safe = (weight >= .8) & (trapped <= weight*.5) & ~((lows[u, indices] >= 4) & (ret20[u, indices] < 0))
    a = low[cut:j, indices[safe]]
    if len(a):
        prior = np.fmin.accumulate(a, axis=0)
        safe[safe] = ~np.any(high[cut+1:j+1, indices[safe]] > 3*prior, axis=0)
    return safe


def generate(sqlite, start, end, out):
    root = sqlite.parent.parent
    factors_dir = root/'research-factors'
    cal = json.loads((ROOT/'config/trade_calendar.json').read_text())
    calendar = [d for d in cal if '2020-06-01' <= d <= end]
    if not calendar or end != calendar[-1] or start not in calendar or start < '2023-12-25':
        raise ValueError('行业轮动需有效交易日与三年预热资料')
    db = duckdb.connect(config={'threads': 3})
    last = balances(db, factors_dir, start, end)
    industry, market, margin = inputs(root/'rotation', calendar, last)
    seq = pulse(calendar, industry, market)
    first = str(db.execute('select min(date) from read_parquet(?)', [str(factors_dir/'daily.parquet')]).fetchone()[0])
    if first > start:
        raise ValueError('缺少逐日行业归属 '+first)
    days = np.array([d for d in calendar if d >= first])
    cal = np.array(calendar)
    with sqlite3.connect(sqlite.as_uri()+'?mode=ro', uri=True) as conn:
        codes, ids, names, raw = universe(conn, calendar, start, end)
    n = len(days)
    last_n = slice(-n, None)
    group, credit, cap, turn, ok, asof = factors(db, factors_dir, days, ids, margin, raw)
    data, known = financial(db, factors_dir, ids, days)
    db.close()
    status, digest, locations = risk_status(root, days, codes, names)
    high, low, close, vol, amount, adj, _ = raw
    price = pd.DataFrame(close*adj).ffill(limit=10)
    def change(w):
        return price.pct_change(w, fill_method=None).to_numpy()[last_n]
    declines = price.lt(price.shift(1).rolling(20, min_periods=1).min())
    lows = declines.rolling(60).sum().to_numpy()[last_n]
    m20, m60, m5, m1 = [change(w) for w in (20, 60, 5, 1)]
    amt20 = pd.DataFrame(amount).rolling(20, min_periods=16).mean().to_numpy()[last_n]
    adjusted = price.to_numpy()
    cost = amount[last_n]/vol[last_n]*adj[last_n]
    high, low = high*adj, low*adj
    present = close[last_n] > 0
    mature = np.cumsum(close > 0, axis=0)[last_n] >= 120
    valid = present & mature & (status == 1) & (amt20 >= 2e7) & (group > 0) & ok & (cap > 0)
    def rank(x):
        return pd.DataFrame(np.where(valid, x, np.nan)).rank(axis=1, pct=True).to_numpy()
    lead = .35*rank(cap)+.30*rank(amt20)+.25*rank(m60)+.10*rank(m20)
    qual = .40*rank(data[0])+.25*rank(data[1])+.15*rank(data[2])+.20*rank(data[3])
    delta = pd.DataFrame(credit).diff().to_numpy()
    flow = np.where((credit > 0) & (np.abs(delta) < amount[last_n]), delta, np.nan)
    five = pd.DataFrame(flow).rolling(5).sum()/pd.DataFrame(amount[last_n]).rolling(5).sum()
    pct = five.rolling(121, min_periods=41).rank(pct=True).to_numpy()
    five = five.to_numpy()
    active = set()
    tracked = set()
    out.mkdir(mode=0o700, parents=True, exist_ok=True)
    for u, date in enumerate(days):
        day = str(date)
        frame = seq[day]
        groups = frame['sectors']
        active.update(int(g) for g, row in groups.items() if row['alert'])
        if not np.isfinite(frame['market5']):
            raise ValueError('沪深300收盘缺失 '+day)
        if day < start and start != end:
            continue
        covered = present[u] & (status[u] != 0)
        missing = codes[present[u] & ~covered]
        frame.update(riskHash=digest if locations[u] >= 0 else '', count=int(covered.sum()),
                     missing=list(missing), factorDay=min(day, asof), financingDay=str(days[u-1]) if u else None)
        if day >= start and (not covered.any() or covered.sum() < .95*present[u].sum()):
            raise ValueError('可核实的行情与开盘状态不足 '+day)
        if u == 0:
            frame['stocks'] = {}
        else:
            eligible = (valid[u] & np.isfinite(lead[u]) & (group[u] == group[u-1]) &
                        (five[u-1] > 0) & (pct[u-1] >= .7) & np.isin(group[u], list(active)))
            candidates = np.flatnonzero(eligible | (valid[u] & np.isin(np.arange(len(codes)), list(tracked))))
            cut = cal.searchsorted(str(int(day[:4])-3)+day[4:])
            clean = np.zeros(len(ids), dtype=bool)
            clean[candidates] = exclusions(u, candidates, adjusted, high, low, cost, turn, lows, m20, cut)
            eligible &= clean
            for g in sorted(active) if frame['complete'] else ():
                row = groups[str(g)]
                idx = np.flatnonzero(eligible & (group[u] == g))
                def order(score):
                    k = idx[np.isfinite(score[u, idx])]
                    return k[np.argsort(-(.8*score[u, k]+.2*pct[u-1, k]), kind='stable')][:18]
                leaders = list(order(lead)[:2])
                others = [i for i in order(qual) if i not in leaders and qual[u, i] >= .6][:4]
                if len(leaders) == 2 and others:
                    basket = leaders + others
                    row['picks'] = codes[basket].tolist()
                    tracked.update(basket)
            if day < start:
                continue
            stocks = {}
            for i in sorted(tracked):
                if not present[u, i]:
                    continue
                code = str(codes[i])
                name = next((v for d, v in reversed(names.get(code, [])) if d <= day), code)
                stocks[code] = dict(name=name, sector=str(group[u, i]), price=float(close[-n+u, i]),
                    change=number(100*m1[u, i]), safe=bool(clean[i]), lead=number(lead[u, i]),
                    quality=number(qual[u, i]), disclosure=int(known[u, i]), flow=number(five[u-1, i]),
                    percentile=number(pct[u-1, i]), change5=number(m5[u, i]),
                    flowExit=bool(five[u-1,i] < 0 and pct[u-1,i] < .2 and m5[u,i] < 0))
            frame['stocks'] = stocks
        if day < start:
            continue
        raw_json = json.dumps(frame, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
        (out/(day+'.json.gz')).write_bytes(gzip.compress(raw_json, 2))
    print(json.dumps(dict(fromDay=start, through=end, days=sum(days >= start).item(), factorDay=asof)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--daily', type=Path, required=True)
    parser.add_argument('--from', dest='start', required=True)
    parser.add_argument('--through', required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    generate(args.daily.resolve(), args.start, args.through, args.out.resolve())
