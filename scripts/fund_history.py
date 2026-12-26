"""Isolated daily research. No ledger writes or strategy promotion."""

import sys, json, sqlite3, gzip, math
from collections import defaultdict, Counter
from datetime import datetime, date
import os
from pathlib import Path
import pandas as pd
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages/cn-daily-store/src"))
from cn_daily_store.session_status import status_on
from cn_daily_store.delisting import consolidation_on
from cn_daily_store.db import SHANGHAI
from cn_daily_store.name_history import research_names_on
from cn_daily_store.db import names_on
from cn_daily_store.limits import (
    is_st_name,
    is_delisting_name,
    limit_ratio_for,
    limit_price_from,
)
from cn_daily_store.listing_history import listing_universes
from cn_daily_store.ended_history import renamed_history


def names(db, days, cut):
    for d in days:
        n = research_names_on(db, d, as_of=cut)[0] | names_on(db, d, as_of=cut)
        yield (
            d,
            [
                c
                for c, v in n.items()
                if v and not is_st_name(v) and not is_delisting_name(v)
            ],
            [c for c, v in n.items() if is_st_name(v)],
        )


def historical_flags(directory, manifest, code, cutoff):
    """Read only hash-checked unadjusted research observations, never a live name."""
    import hashlib

    if code not in manifest:
        return {}
    observed, count, digest = manifest[code]
    raw = gzip.decompress((directory / (code + ".gz")).read_bytes())
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"{code} 交易状态摘要不符")
    stamp, columns, rows = json.loads(raw)
    if (
        stamp != observed
        or datetime.fromisoformat(stamp) > cutoff
        or len(rows) != count
        or columns
        != "date code open close volume amount tradestatus isST preclose".split()
    ):
        raise ValueError(f"{code} 交易状态归档不完整")
    result = {}
    for day, symbol, op, close, volume, amount, traded, st, prev in rows:
        if (
            symbol != code[-2:].lower() + "." + code[:6]
            or day in result
            or day > stamp[:10]
        ):
            raise ValueError(f"{code} 日期或证券不匹配")
        if traded not in ("1", "0") or st not in ("1", "0"):
            continue
        result[day] = (
            float(op or 0),
            float(close or 0),
            int(volume or 0),
            traded == "1",
            int(st) + 1,
            float(prev or 0),
        )
    return result


def verify_flag(row, op, close, volume, state):
    if state in (3, 4):
        return state
    o, c, v, trading, flag, _ = row
    # Some local daily sources publish volume in lots rounded to the nearest 100 shares.
    agrees = (
        volume == v
        or (volume % 100 == 0 and abs(v - volume) <= 50)
        or int(np.float32(volume)) == v
    )
    if not trading or not agrees or o != op or c != close or state not in (0, flag):
        return 4
    return flag


def risk_panel(directory, days, codes):
    """Align by exact symbol and session. Never extrapolate across missing days."""
    import hashlib

    file = directory / "daily-risk.npz"
    if not file.exists():
        return {}
    raw = file.read_bytes()
    if (
        hashlib.sha256(raw).hexdigest()
        != (directory / "daily-risk.sha256").read_text(encoding="utf-8").strip()
    ):
        raise ValueError("历史风险矩阵摘要不一致")
    import io

    with np.load(io.BytesIO(raw), allow_pickle=False) as d:
        dates = d["days"].tolist()
        names = d["codes"].tolist()
        if len(set(names)) != len(names) or dates != sorted(set(dates)):
            raise ValueError("风险矩阵重复")
        flags, op, close = (d[k] for k in ["risk", "refOpen", "refClose"])
        if (
            not all(m.shape == (len(dates), len(names)) for m in (flags, op, close))
            or not np.isin(flags, [0, 1, 2, 4]).all()
        ):
            raise ValueError("风险矩阵无效")
    index = {key: i for i, key in enumerate(dates)}
    ix = np.array([index.get(day, -1) for day in days])
    return {c: (ix, flags[:, j], op[:, j], close[:, j]) for j, c in enumerate(names)}


def merge_panel(panel, ii, opening, closing, prior):
    ix, flags, op, close = panel
    rows = ix[ii]
    values = flags[rows].copy()
    values[rows < 0] = 0
    valid = (values > 0) & (prior != 3)
    match = (np.abs(opening - op[rows]) < 0.001) & (
        np.abs(closing - close[rows]) < 0.001
    )
    conflicts = valid & (~match | ((prior != 0) & (prior != values)))
    result = np.where(valid, values, prior)
    result[conflicts] = 4
    return result


def merge_session_risk(prior, dates, code, public_risk):
    """Use only the same session. Never override a delisting or a conflict."""
    observed = np.fromiter((public_risk(d, code) for d in dates), dtype=np.int8, count=len(dates))
    usable = ((observed == 1) | (observed == 2)) & ((prior == 0) | (prior == observed))
    return np.where(usable, observed, np.where(prior == 3, 3, 4)).astype(np.int8)


def prepare(path, end, all_rules=True, cache=None, risk_dir=None, public_risk=None):
    risk_dir = (
        Path(risk_dir) if risk_dir else Path(path).resolve().parent / "research-status"
    )
    manifest = risk_dir / "status-hashes.json"
    risk = json.loads(manifest.read_text(encoding="utf-8")) if manifest.is_file() else {}
    db = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
    cut = datetime.now(SHANGHAI)
    start, last = db.execute(
        "select min(date),max(date) from bars where date<=?", (end,)
    ).fetchone()
    cal = json.loads((Path(os.environ.get("CHIVES_TRADING_CALENDAR", ROOT / "config/trade_calendar.json"))).read_text(encoding="utf-8"))
    days = [d for d in cal if start <= d <= last]
    if not days or days[-1] != last:
        raise ValueError("交易日历不完整")
    following = dict(zip(cal, cal[1:]))
    month = np.array([following.get(d, d)[:7] != d[:7] for d in days])
    # Iterate archives by digest. A date-first join would scan every archive for each symbol.
    recovered = defaultdict(list)
    for code, digest in db.execute(
        "select code,sha256 from ended_history_archive where observed_at<=? order by observed_at,sha256",
        (cut.isoformat(),),
    ):
        recovered[code].append(digest)
    bycode = defaultdict(list)
    for j in range(0, len(days), 30):
        chunk = days[j : j + 30]
        u, _ = listing_universes(db, chunk, as_of=cut)
        for d in chunk:
            for code, item in u[d].items():
                bycode[code].append((d, item.listed_on))
    codes = sorted(bycode)
    idx = {c: i for i, c in enumerate(codes)}
    panels = risk_panel(risk_dir, days, codes)
    if all_rules:
        from chives_factors import TrendLibrary
        shared_trends = TrendLibrary(days, online=public_risk is not None)
    shape = len(days), len(codes)
    status = np.zeros(shape, np.int8)
    pos = {d: i for i, d in enumerate(days)}
    for d, ok, st in (
        map(json.loads, gzip.open(cache, "rt", encoding="utf-8")) if cache else names(db, days, cut)
    ):
        if d in pos:
            for group, v in [(ok, 1), (st, 2)]:
                status[pos[d], [idx[c] for c in group if c in idx]] = v
    flags = {}
    for i, d in enumerate(days):
        for code in consolidation_on(db, d, as_of=cut):
            if code in idx:
                status[i, idx[code]] = 3
        archived = status_on(db, d, as_of=cut)
        if archived:
            flags[d] = archived.rows
    member = np.zeros(shape, bool)
    episodes = {}
    for code, lst in bycode.items():
        member[[pos[d] for d, _ in lst], idx[code]] = True
        episodes[code] = dict(lst)
    del bycode
    a = {
        k: np.full(shape, np.nan)
        for k in "open close factor prev liquid ma20 ma60".split()
    }
    if all_rules:
        a.update(
            {
                k: np.full(shape, np.nan)
                for k in "mom vol rev ma120 low5 ma10 high1 high5".split()
            }
        )
    masks = defaultdict(lambda: np.zeros(shape, bool))
    signals = defaultdict(list)
    eligible = np.zeros(shape, bool)
    audit = Counter()
    for code, j in idx.items():
        rows = db.execute(
            "select date,open,low,high,close,adj_factor,volume,amount from bars where code=? and date between ? and ? order by date",
            (code, start, last),
        ).fetchall()
        if code in recovered or code == "300114.SZ":
            extra = {}
            if code == "300114.SZ":
                for d, o, h, l, close, volume, amount, factor in renamed_history(db, as_of=cut):
                    if start <= d <= last:
                        extra[d] = (d, o, l, h, close, factor, volume, amount)
            for digest in recovered[code]:
                for r in db.execute(
                    "select date,open,low,high,close,adj_factor,volume,amount from ended_history_bar where archive_sha256=? and date between ? and ?",
                    (digest, start, last),
                ):
                    extra[r[0]] = r
            extra.update({r[0]: r for r in rows})
            rows = sorted(extra.values())
        source = historical_flags(risk_dir, risk, code, cut)
        blocks = defaultdict(list)
        for row in rows:
            d, o, l, h, c, f, v, m = row
            if d not in episodes[code]:
                audit["outside"] += 1
                continue
            if not (
                all(x and np.isfinite(x) and x > 0 for x in row[1:7])
                and l <= min(o, c) <= max(o, c) <= h
            ):
                audit["invalid"] += 1
                continue
            info = flags.get(d, {}).get(code)
            if info and (
                not info.agrees_with_bar(c, v)
                or (status[pos[d], j] in (1, 2) and info.st != (status[pos[d], j] == 2))
            ):
                audit["conflicts"] += 1
                status[pos[d], j] = 4
            if d in source:
                state = status[pos[d], j]
                flag = verify_flag(source[d], o, c, v, state)
                if flag == 4 and state != 4:
                    audit["conflicts"] += 1
                if not state and flag in (1, 2):
                    audit["new" + code[-2:]] += 1
                if flag in (1, 2):
                    audit["verified"] += 1
                    if source[d][2] != v:
                        audit["volumePrecision"] += 1
                status[pos[d], j] = flag
            blocks[episodes[code][d]].append(row)
        for block in blocks.values():
            dates, *cols = zip(*block)
            ii = np.array([pos[d] for d in dates])
            O, L, H, C, F, V, M = [pd.Series(x, dtype=float) for x in cols]
            if code in panels:
                prior = status[ii, j]
                merged = merge_panel(
                    panels[code], ii, O.to_numpy(), C.to_numpy(), prior
                )
                audit["conflicts"] += int(((prior != 4) & (merged == 4)).sum())
                audit["new" + code[-2:]] += int(
                    ((prior == 0) & ((merged == 1) | (merged == 2))).sum()
                )
                status[ii, j] = merged
            if public_risk is not None:
                prior = status[ii, j]
                merged = merge_session_risk(prior, dates, code, public_risk)
                audit["publicResolved"] += int(((prior == 0) & (merged < 3)).sum())
                audit["publicExcluded"] += int(((prior < 3) & (merged == 4)).sum())
                status[ii, j] = merged
            o, l, h, c = O * F, L * F, H * F, C * F
            y = c.shift()
            liq = M.rolling(20).median()
            ok = (liq >= 5e7) & (np.arange(len(c)) >= 59) & (status[ii, j] == 1)
            eligible[ii, j] = ok

            def avg(n):
                result = pd.Series(np.nan, index=c.index)
                if len(c) >= n:
                    result.iloc[n - 1 :] = np.lib.stride_tricks.sliding_window_view(
                        c.to_numpy(), n
                    ).mean(axis=1)
                return result

            m = avg(20)
            m60 = avg(60)
            for k, x in zip(
                "open close factor prev liquid ma20 ma60".split(),
                [O, c, F, y / F, liq, m, m60],
            ):
                a[k][ii, j] = x
            if source:
                for t, d in zip(ii, dates):
                    if d in source and status[t, j] in (1, 2) and source[d][-1] > 0:
                        a["prev"][t, j] = source[d][-1]
            support = l.shift().rolling(20).min()
            target = h.shift().rolling(20).max()
            r = V / V.shift().rolling(20).mean()

            def add(k, buy, sell, score, anchor=None, goal=None):
                masks[k][ii, j] = sell
                for t in np.flatnonzero(ok & buy & ~sell):
                    signals[k, int(ii[t])].append(
                        (
                            -float(score.iat[t]),
                            j,
                            float(anchor.iat[t]) if anchor is not None else 0,
                            float(goal.iat[t]) if goal is not None else 0,
                        )
                    )

            below = (c < m) & (y < m.shift())
            add(
                "ma",
                (y < m.shift()) & (c > m) & (m > m.shift(5)) & (r >= 1.5),
                below | ((c < m) & (m < m.shift(5))),
                r,
            )
            add(
                "spring",
                (l < support) & (c > support) & (c > o),
                c < support,
                c / support - 1,
                l,
                target,
            )
            if not all_rules:
                continue
            m10 = avg(10)
            m120 = avg(120)
            prev = h.shift()
            for k, x in zip(
                "mom vol rev ma120 low5 ma10 high1 high5".split(),
                [
                    c.shift(20) / c.shift(252) - 1,
                    np.log(c).diff().rolling(60).std(ddof=0),
                    y / c.shift(6) - 1,
                    m120,
                    l.shift().rolling(5).min(),
                    m10,
                    prev,
                    h.rolling(5).max(),
                ],
            ):
                a[k][ii, j] = x
            trend, hits = shared_trends.below(dates, c, m120)
            masks["below"][ii, j] = trend
            audit["sharedTrendRows"] += hits
            atr = (
                pd.concat([h - l, (h - y).abs(), (l - y).abs()], axis=1)
                .max(axis=1)
                .rolling(20)
                .mean()
            )
            high = prev.rolling(55).max()
            add("turtle", c > high, c < support, c / high - 1, atr)
            sd = c.rolling(20).std(ddof=0)
            w = 4 * sd / m
            tight = (w <= w.shift().rolling(60).quantile(0.2)).shift().rolling(
                3
            ).sum() == 3
            add("squeeze", tight & (c > m + 2 * sd) & (r >= 1.5), c < m, r, m + 2 * sd)
            add(
                "pullback",
                (m > m60) & (c > m60) & (l <= m) & (c > m) & (c > y) & (r < 1),
                (m < m60) | below,
                1 - r,
                l,
            )
            band = m - 2 * sd
            add(
                "bollinger",
                (y < band.shift()) & (c >= band) & (c < m),
                c >= m,
                (m - c) / c,
                np.minimum(l, l.shift()),
            )
            add(
                "gap",
                (o > prev * 1.02) & (l > prev) & (r >= 2),
                (c < m10) & (y < m10.shift()),
                r,
                prev,
                h,
            )
            width = (h - l).shift()
            add(
                "nr7",
                (width == width.rolling(7).min()) & (c > prev) & (r >= 1.3),
                c < 0,
                r,
                l.shift(),
            )
            add(
                "volume",
                (r >= 3) & (c > o) & (c >= l + 0.9 * (h - l)) & (c > 1.03 * y),
                c < m10,
                r,
                l,
            )
    if all_rules:
        for k, metric, exit_rank in [
            ("momentum", "mom", 0.3),
            ("lowvol", "vol", 0.4),
            ("reversal", "rev", None),
        ]:
            rank = (
                pd.DataFrame(np.where(eligible, a.pop(metric), np.nan))
                .rank(axis=1, ascending=k != "momentum", method="max", pct=True)
                .to_numpy()
            )
            if exit_rank:
                buy = month[:, None] & (rank <= 0.1) & (a["close"] > a["ma120"])
                masks[k] = masks["below"] | (month[:, None] & (rank > exit_rank))
            else:
                buy = (rank <= 0.05) & (a["close"] > a["high1"])
                masks[k] = a["close"] >= a["ma10"]
            for i, j in zip(*np.nonzero(buy & ~masks[k])):
                signals[k, int(i)].append(
                    (float(rank[i, j]), int(j), float(a["low5"][i, j]), 0)
                )
    db.close()
    audit.update(
        bars=int(np.isfinite(a["close"]).sum()),
        eligible=int(eligible.sum()),
        unknown=int((((status == 0) | (status == 4)) & np.isfinite(a["close"])).sum()),
    )
    return (
        days,
        codes,
        status,
        member,
        a,
        dict(masks),
        dict(signals),
        eligible,
        dict(audit),
    )


def fee(gross, sell):
    def cent(x):
        return math.floor(x * 100 + 0.50000001) / 100

    return cent(
        max(5, cent(gross * 0.00025))
        + cent(gross * 0.00001)
        + (cent(gross * 0.0005) if sell else 0)
    )


def lot(code, budget, price, cap):
    star = code.startswith(("688", "689"))
    step = 1 if star else 100
    n = min(
        100000 if star else 300000 if code.startswith("30") else 1000000,
        int(min(cap, budget) / price),
    )
    n -= n % step
    while n and n * price + fee(n * price, False) > budget:
        n -= step
    return n if n >= (200 if star else 100) else 0


def sellable_shares(code, held, available):
    # Keep lot and odd-lot rules aligned with fund-execution.ts.
    star = code.startswith(("688", "689"))
    size = min(held, available, 100000 if star else 300000 if code.startswith("30") else 1000000)
    if size <= 0:
        return 0
    if star:
        return size if size >= 200 or size == held else 0
    whole, odd = size - size % 100, held % 100
    return whole + odd if whole + odd <= size else whole


def price_bound(code, d, st, prev, sell):
    board = (
        "star"
        if code.startswith(("688", "689"))
        else "chinext"
        if code.startswith("30")
        else "sh_main"
        if code.endswith("SH")
        else "sz_main"
    )
    rate = limit_ratio_for(board, date.fromisoformat(d), bool(st))
    return float(limit_price_from(round(prev, 6), -rate if sell else rate))


def window_buy_size(code, budget, op, upper, cap):
    # Freeze quantity in cents before observing the completed window.
    limit = min(round(upper*100)-1, round(op*100)*102//100)
    if limit <= 0 or not (0 < budget < math.inf and 0 < cap < math.inf):
        return 0
    star = code.startswith(("688", "689"))
    step = 1 if star else 100
    maximum = 100000 if star else 300000 if code.startswith("30") else 1000000
    from decimal import Decimal
    cash = int(Decimal(str(budget))*100)
    n = min(maximum, cash//limit, int(Decimal(str(cap))*100)//limit)
    n -= n % step
    while n >= (200 if star else 100):
        gross = n*limit
        cost = max(500,(gross+2000)//4000)+(gross+50000)//100000
        if gross+cost <= cash:
            return n
        n -= step
    return 0


def blocked(code, d, st, op, prev, sell):
    if not (prev > 0 and op > 0 and math.isfinite(prev) and math.isfinite(op)):
        return True
    limit = price_bound(code, d, st, prev, sell)
    return op <= limit if sell else op >= limit


def book(
    x,
    k,
    variant="base",
    stress=False,
    start="",
    end="9999",
    ledger=None,
    *,
    execution=None, execution_includes_slip=False,
    marks=None,
    reserve=0, daily=10, cooldown=0, sigma=None, stale=None, protect=None,
    loss=None, take=None, trail=None, cap=None, volatility=None,
):
    days, codes, status, member, a, exits, signals, eligible, _ = x
    cash = peak = equity = 1e6
    depth_match = getattr(execution,"depth_match",None)
    risk_at = getattr(execution, "risk", None)
    distributions = getattr(execution, "distributions", None)
    due = []
    affected_codes = set()
    first_gap = {}
    if distributions is not None:
        actions, missing, reviews = distributions
    held, orders, sells, years = {}, [], {}, {}
    count = Counter()
    last_loss = {}
    dd = 0
    deadline = dict(spring=15, bollinger=10, nr7=5, reversal=5, earnings=40).get(
        k, math.inf
    )
    if variant == "short":
        deadline = 10 if k == "spring" else math.ceil(deadline * 0.7)
    slip = 0 if execution_includes_slip else (0.002 if stress else 0.0005)
    for i, d in enumerate(days):
        if d < start or d > end:
            continue
        yr = years.setdefault(
            d[:4], dict(start=equity, peak=equity, drawdown=0, trades=0)
        )
        for j in list(held):
            if not member[i, j]:
                h = held.pop(j)
                sells.pop(j, None)
                count["delisted"] += 1
                count["lostBasis"] += h["cost"]
        excluded, references = set(), {}
        if distributions is not None:
            for j in set(held) | set(orders):
                code = codes[j]
                h = held.get(j)
                row = actions.get((d,code))
                fac = a["factor"][i,j]
                if not (fac > 0 and math.isfinite(fac)):
                    # A missing factor must not bypass an unresolved entitlement.
                    if h and (row or (d,code) in missing or reviews.get(code,"9999") < d):
                        h["gap"] = True
                    first_gap.setdefault(code, (d, "复权因子缺失"))
                    excluded.add(j)
                    continue
                prior_factor = h["factor"] if h else (a["factor"][i-1,j] if i else fac)
                if ((d,code) in missing or reviews.get(code,"9999") < d
                        or (row is None and prior_factor != fac) or (h and h.get("gap"))):
                    first_gap.setdefault(code, (d, "实施公告待核" if (d, code) in missing else
                                                "更正公告待核" if reviews.get(code, "9999") < d else
                                                "复权变动无匹配条款"))
                    excluded.add(j)
                elif row:
                    prior_close = a["close"][i-1,j] / prior_factor if i and prior_factor > 0 else math.nan
                    cash_ps = row["cashPerShare"]
                    stock_ps = row.get("stockPerShare",0)
                    ref = (prior_close-row.get("cashForReference",cash_ps))/(1+row.get("stockForReference",stock_ps))
                    if not (ref > 0 and math.isfinite(ref)) or abs(prior_close*prior_factor/fac-ref) > .011:
                        first_gap.setdefault(code, (d, "除权参考价冲突"))
                        excluded.add(j)
                    else:
                        references[j] = math.floor(ref*100+.5+1e-9)/100
                        if h and h["day"] <= row["recordDate"]:
                            extra = h["shares"]*stock_ps
                            if abs(round(extra)-extra) > 1e-8:
                                first_gap.setdefault(code, (d, "零碎股待核"))
                                excluded.add(j)
                            else:
                                amount = math.floor(h["shares"]*cash_ps*100+.5+1e-9)/100
                                if amount:
                                    due.append((row["paymentDate"],amount,code))
                                    h["income"] += amount
                                if extra:
                                    h["shares"] += round(extra)
                                    h.setdefault("locks", []).append((row["listingDate"],round(extra)))
                if h:
                    if j in excluded:
                        h["gap"] = True
                    else:
                        h["factor"] = fac
                        h["units"] = h["shares"]/fac
        for sell in (True, False):
            for j in list(sells) if sell else orders:
                if j in excluded:
                    continue
                op, fac = a["open"][i, j], a["factor"][i, j]
                prev = references.get(j, a["prev"][i,j])
                if not op > 0:
                    count["missingOpen"] += 1
                    continue
                state = status[i, j]
                if risk_at:
                    remote = risk_at(d, codes[j])
                    state = remote if state in (0,remote) else 0
                if (not sell and state != 1) or (
                    execution_includes_slip and sell and state not in (1, 2)
                ):
                    count["risk"] += 1
                    continue
                if blocked(codes[j], d, state == 2, op, prev, sell):
                    count["limitSell" if sell else "limitBuy"] += 1
                    continue
                if sell:
                    if distributions is None:
                        n = held[j]["units"] * fac
                    else:
                        h = held[j]
                        locked = sum(q for until,q in h.get("locks",()) if until > d)
                        n = sellable_shares(codes[j], h["shares"], h["shares"]-locked)
                        if locked:
                            count["lockedShares"] += 1
                        if not n:
                            continue
                else:
                    budget, anchor, target = orders[j]
                    cap_value = a["liquid"][i - 1, j] * 0.001
                    if depth_match and reserve is None:
                        best = execution.depth_ask(i,j)
                        if best is None:
                            count["missingDepth"] += 1
                            continue
                        n = lot(codes[j], min(budget,cash), best, cap_value)
                    elif reserve is None and getattr(execution,"window_sizing",False):
                        n = window_buy_size(codes[j], min(budget,cash), op,
                                            price_bound(codes[j],d,False,prev,False),cap_value)
                    else:
                        extra = .03 if reserve is None else reserve
                        n = lot(codes[j], min(budget,cash), op*(1+slip)*(1+extra), cap_value)
                    if not n:
                        count["small"] += 1
                        continue
                if execution is not None:
                    if depth_match:
                        op, source, filled = depth_match(
                            i,j,sell,n,held[j]["shares"] if sell else 0,
                            0 if sell else min(cash,budget),
                            round(price_bound(codes[j],d,state==2,prev,True)*100),
                            round(price_bound(codes[j],d,state==2,prev,False)*100))
                        if filled and filled < n:
                            count["partialDepth"] += 1
                        n=filled
                    else:
                        op, source = execution(i, j, sell, n, op)
                    if op is None:
                        count[source] += 1
                        continue
                    if not math.isfinite(op) or op <= 0:
                        raise ValueError("成交价格无效")
                    # A slipped fill must also respect the exchange price band.
                    if execution_includes_slip and blocked(
                        codes[j], d, state == 2, op, prev, sell
                    ):
                        count["limitSell" if sell else "limitBuy"] += 1
                        continue
                    count[source] += 1
                price = op * fac
                if sell:
                    h = held[j]
                    why = sells[j]
                    gross = n * op if distributions is not None else h["units"] * price
                    cost = fee(gross, True) + gross * slip
                    net = gross - cost
                    if cash + net < -1e-6:
                        count["overBudget"] += 1
                        continue
                    cash += net
                    remains = h["shares"] - n if distributions is not None else 0
                    basis, income = h["cost"], h["income"]
                    if remains:
                        def residual(value):
                            return math.floor(value*remains/h["shares"]*100 + .50000001)/100
                        h["cost"], h["income"] = residual(basis), residual(income)
                        basis -= h["cost"]
                        income -= h["income"]
                        h["shares"], h["units"] = remains, remains/fac
                        count["partialSales"] += 1
                    else:
                        del held[j], sells[j]
                    profit = net + income - basis
                    if profit <= 0:
                        last_loss[j] = i
                    count["exits"] += 1
                    yr["trades"] += 1
                    count["wins"] += int(profit > 0)
                    count["winning" if profit > 0 else "losing"] += profit
                    count[why] += 1
                    if ledger is not None:
                        ledger.append([d, codes[j], why, op, net, profit, h["day"]])
                else:
                    gross = n * op
                    cost = fee(gross, False) + gross * slip
                    if gross + cost > min(budget, cash):
                        count["overBudget"] += 1
                        continue
                    cash -= gross + cost
                    held[j] = dict(
                        day=d,
                        units=n / fac, shares=n, factor=fac, income=0,
                        last=price,
                        cost=gross + cost,
                        entry=price,
                        opened=i,
                        anchor=anchor,
                        target=target,
                    )
                    count["entries"] += 1
                    if ledger is not None:
                        ledger.append([d, codes[j], "buy", op, -gross - cost, n, d])
                count["cost"] += cost
        for j, h in held.items():
            c = a["close"][i, j]
            # Keep the last verified price and units together until evidence is usable.
            if j in excluded or not (c > 0 and math.isfinite(c)):
                count["carriedMarks"] += 1
                continue
            h["last"] = c
            age = i - h["opened"] + 1
            anchor = h["anchor"]
            entry = h["entry"]
            why = None
            h["top"] = max(h.get("top", entry), c)
            risk = volatility[h["opened"]-1,j] if sigma else 0
            if sigma and risk > 0 and c >= entry*(1+max(.015,min(.18,risk*sigma))):
                why = "volTarget"
            elif stale and age >= stale and c <= entry*1.003:
                why = "stale"
            elif protect and h["top"] >= entry*(1+protect) and c <= entry*1.005:
                why = "protect"
            elif loss and c <= entry*(1-loss):
                why = "lossLimit"
            elif take and c >= entry*(1+take):
                why = "take"
            elif trail and h["top"] >= entry*(1+trail) and c <= h["top"]*(1-trail):
                why = "trail"
            elif cap and age >= cap:
                why = "cap"
            elif exits[k][i, j]:
                why = "rule"
            elif age >= deadline:
                why = "time"
            elif k == "turtle" and c < entry - 2 * anchor:
                why = "atr"
            elif (
                k in ("pullback", "bollinger", "spring", "nr7", "reversal", "volume")
                and c < anchor
            ):
                why = "stop"
            elif k == "spring" and c >= h["target"]:
                why = "target"
            elif k == "nr7" and entry > anchor and c >= entry + 3 * (entry - anchor):
                why = "target"
            elif k == "squeeze" and age <= 3 and c < anchor:
                why = "failed"
            elif k == "gap" and (
                c <= anchor or age == 5 and a["high5"][i, j] <= h["target"]
            ):
                why = "gapExit"
            if why:
                sells.setdefault(j, why)
        affected_today = {codes[j] for j in excluded}
        for payment, amount, code in list(due):
            if reviews.get(code,"9999") < d:
                first_gap.setdefault(code, (d, "应收分派更正待核"))
                affected_today.add(code)
            elif payment <= d:
                cash += amount
                due.remove((payment,amount,code))
        # A held position and its unsettled payment can have the same outstanding issue.
        count["unverifiedAction"] += len(affected_today)
        if affected_today:
            count["unverifiedSessions"] += 1
            count["unverifiedRepeat"] += len(affected_today & affected_codes)
            affected_codes.update(affected_today)
        equity = cash + sum(v[1] for v in due) + sum(h["units"] * h["last"] for h in held.values())
        assert cash >= -1e-6 and np.isfinite(equity)
        if marks is not None:
            marks.append((d, equity, cash, len(held)))
        peak = max(peak, equity)
        dd = max(dd, 1 - equity / peak)
        yr["peak"] = max(yr["peak"], equity)
        yr["drawdown"] = max(yr["drawdown"], 1 - equity / yr["peak"])
        yr["gain"] = equity / yr["start"] - 1 if yr["start"] else 0
        picks = []
        for s, j, anchor, target in sorted(signals.get((k, i), ())):
            if len(picks) >= daily or (cooldown and i - last_loss.get(j,-10000) < cooldown):
                continue
            if exits[k][i, j] or j in held or len(picks) + len(held) >= 10:
                continue
            if variant == "strict" and (
                k == "spring" and -s <= 0.005 or k == "ma" and -s < 1.8
            ):
                continue
            if variant == "liquid" and a["liquid"][i, j] < 1e8:
                continue
            if variant == "trend" and not a["close"][i, j] > a["ma60"][i, j]:
                continue
            if variant == "slope" and (
                i < 5 or not a["ma60"][i, j] > a["ma60"][i - 5, j]
            ):
                continue
            picks.append((j, anchor, target))
        budget = min(
            equity * (0.05 if variant == "half" else 0.1), cash / max(1, len(picks))
        )
        orders = {j: (budget, f, t) for j, f, t in picks if budget > 0}
    return {
        **count,
        "gain": equity / 1e6 - 1,
        "drawdown": dd,
        "years": years,
        "open": len(held),
        "unverifiedSymbols": len(affected_codes),
        "firstActionGap": dict(sorted(first_gap.items())),
        **{
            s: count[s]
            for s in ("exits", "carriedMarks", "missingOpen", "wins", "entries")
        },
    }


def wave(x, path):
    days, codes, status, member, a, exits, signals, eligible, audit = x
    pos = {d: i for i, d in enumerate(days)}
    ids = {c: j for j, c in enumerate(codes)}
    k = "zhushenglang"
    exits[k] = np.zeros_like(member)
    with sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True) as db:
        rows = db.execute("""select e.date,e.code,max(e.event='主升浪移出'),max(p.score)
   from events e left join pool_snapshots p on p.date=e.date and p.code=e.code and p.pool='main'
   where e.event in ('启动','优先级一确定','优先级二确定','主升浪移出') group by e.date,e.code""")
        for d, c, sell, score in rows:
            if d not in pos or c not in ids:
                continue
            i, j = pos[d], ids[c]
            if sell:
                exits[k][i, j] = True
            elif eligible[i, j]:
                signals.setdefault((k, i), []).append((-(score or 0), j, 0, 0))


def sectors(x, root):
    from fund_industry import active_members
    import hashlib

    days, codes, status, member, a, exits, signals, eligible, audit = x
    file = max((root / "industry").glob("sw2021-*.json"))
    payload = json.loads(file.read_text(encoding="utf-8"))
    if (
        hashlib.sha256(file.with_suffix(".xls").read_bytes()).hexdigest()
        != payload["sha256"]
    ):
        raise ValueError("行业原件不匹配")
    rows = pd.DataFrame(payload["history"]).sort_values(
        ["effectiveDate", "updatedAt", "industry"]
    )
    changes = set(rows.effectiveDate) | set(rows.updatedAt.str[:10])
    symbols = pd.Index([c[:6] for c in codes])
    groups = np.full_like(member, -1, dtype=np.int16)
    c = a["close"]
    moving = pd.DataFrame(c).rolling(20).mean().to_numpy()
    daily = np.full((len(days), 100), np.nan)
    exits["sector"] = np.zeros_like(member)
    cal = json.loads((Path(os.environ.get("CHIVES_TRADING_CALENDAR", ROOT / "config/trade_calendar.json"))).read_text(encoding="utf-8"))
    follow = dict(zip(cal, cal[1:]))
    for i, d in enumerate(days):
        if not i or any(days[i - 1] < t <= d for t in changes):
            current = (
                symbols.map(active_members(rows, d, d + "T23:59:59+08:00"))
                .fillna("-1")
                .astype(int)
            )
        groups[i] = current
        if not i:
            continue
        g = groups[i - 1]
        valid = (g >= 0) & member[i - 1]
        r = c[i] / c[i - 1] - 1
        good = valid & np.isfinite(r)
        total = np.bincount(g[valid], minlength=100)
        n = np.bincount(g[good], minlength=100)
        daily[i] = np.where(
            (n >= 5) & (n >= 0.8 * total),
            np.bincount(g[good], weights=r[good], minlength=100) / np.maximum(1, n),
            np.nan,
        )
        if (
            i < 60
            or date.fromisoformat(d).isocalendar()[:2]
            == date.fromisoformat(follow.get(d, d)).isocalendar()[:2]
        ):
            continue
        g = groups[i]
        good = (g >= 0) & np.isfinite(moving[i])
        n = np.bincount(g[good], minlength=100)
        breadth = np.bincount(
            g[good], weights=c[i, good] > moving[i, good], minlength=100
        ) / np.where(n, n, np.nan)
        stats = pd.DataFrame(
            dict(
                short=(1 + daily[i - 19 : i + 1]).prod(axis=0),
                long=(1 + daily[i - 59 : i + 1]).prod(axis=0),
                breadth=breadth,
            )
        ).dropna()
        if len(stats) < 20:
            continue
        score = stats.rank(pct=True).dot([0.5, 0.3, 0.2])
        sector = (
            score.rank(pct=True, ascending=False, method="max")
            .reindex(range(100))
            .to_numpy()[g]
        )
        stock = (
            pd.Series(c[i] / c[i - 60])
            .groupby(g)
            .rank(pct=True, ascending=False, method="max")
            .to_numpy()
        )
        exits["sector"][i] = (
            (g >= 0)
            & np.isfinite(stock)
            & np.isfinite(sector)
            & ((sector > 0.4) | (stock > 0.5))
        )
        for j in np.flatnonzero(
            eligible[i]
            & (g >= 0)
            & (sector <= 0.15)
            & (breadth[g] > 0.6)
            & (stock <= 0.2)
            & (c[i] > a["ma60"][i])
        ):
            signals.setdefault(("sector", i), []).append(
                (-float(score[g[j]]), int(j), 0, 0)
            )
    return groups


def experiment(x, k, variant, ledger=None):
    if variant not in {"base", "liquid", "half", "trend", "short", "slope", "strict"}:
        raise ValueError(variant)
    return {
        name: book(
            x, k, variant, stress, start, end, ledger if name == "full" else None
        )
        for name, stress, start, end in [
            ("full", False, "", "9999"),
            ("stress", True, "", "9999"),
            ("early", False, "", "2023-12-31"),
            ("late", False, "2024", "9999"),
        ]
    }


def batch():
    """Run the catalogue against the same frozen inputs without posting Bot messages."""
    import argparse
    import csv
    from fund_history_finance import finance

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("daily", type=Path)
    parser.add_argument("through", type=date.fromisoformat)
    parser.add_argument("financial_archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--fundamentals",
        type=Path,
        default=ROOT / "public-data/mechanical-cache/fundamentals",
    )
    parser.add_argument(
        "--events", type=Path, default=ROOT / "runtime/surge/surge.sqlite"
    )
    parser.add_argument("--variants", type=Path)
    args = parser.parse_args()
    variants = json.loads(args.variants.read_text(encoding="utf-8")) if args.variants else {}
    specs = json.loads((ROOT / "config/fund-strategies.json").read_text(encoding="utf-8"))
    if variants and set(variants) != {r["id"] for r in specs}:
        raise ValueError("方案须逐户对应")
    if args.output.exists():
        raise FileExistsError(args.output)
    x = prepare(args.daily, args.through.isoformat())
    if x[0][-1] != args.through.isoformat():
        raise ValueError("日线未到指定截止日")
    wave(x, args.events)
    groups = sectors(x, args.fundamentals)
    finance(x, args.fundamentals, args.financial_archive, groups)
    args.output.mkdir(parents=True)
    for spec in specs:
        k = spec["id"]
        for variant in ["base"] + variants.get(k, []):
            ledger = []
            result = experiment(x, k, variant, ledger)
            result.update(
                approval=False,
                coverage=x[-1],
                through=x[0][-1],
                strategy=k,
                variant=variant,
                scope="事后重建，财务类为代理试验，不得用作升级依据",
            )
            name = k + "." + variant
            (args.output / (name + ".json")).write_text(
                json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8"
            )
            with (args.output / (name + ".csv")).open("w", newline="", encoding="utf-8") as f:
                csv.writer(f).writerows(ledger)


if __name__ == "__main__":
    batch()
