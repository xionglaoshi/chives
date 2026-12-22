"""Research proxies only. Never issue official signals from reconstructed filings."""

import json
from datetime import date, timedelta
from collections import defaultdict
from bisect import bisect_right
import numpy as np
import pandas as pd
from fund_statements import archive_records
from fund_fscore import score_items
from fund_earnings import standardized_surprise


def finance(x, root, archive, groups, *, lagged_dividend=False):
    days, codes, status, member, a, exits, signals, eligible, audit = x
    ids = {v: i for i, v in enumerate(codes)}
    positions = {v: i for i, v in enumerate(days)}
    for k in ["cashflow", "dividend", "quality", "earnings", "value", "fscore"]:
        exits[k] = np.zeros_like(member)

    def store(k, i, j, score, buy, sell):
        if sell:
            exits[k][i, j] = True
        elif buy and eligible[i, j] and np.isfinite(score):
            signals.setdefault((k, i), []).append((-float(score), int(j), 0, 0))

    def read(period, kind):
        tail = period + "/" + kind + "/manifest.json"
        sources = [archive / tail, root / "statements" / tail]
        sources.extend(
            sorted((root / "statements/snapshots").glob("*/" + tail), reverse=True)
        )
        file = next((p for p in sources if p.exists()), None)
        if not file:
            raise ValueError("缺档 " + tail)
        return archive_records(file.parent, json.loads(file.read_text(encoding="utf-8")))

    # A reported revision never becomes available before its update day.
    def stamp(r):
        return max(
            str(r.get("NOTICE_DATE") or "")[:10], str(r.get("UPDATE_DATE") or "")[:10]
        )

    eps = defaultdict(dict)
    quarters = [
        f"{y}-{q}"
        for y in range(2015, 2027)
        for q in ("03-31", "06-30", "09-30", "12-31")
        if f"{y}-{q}" < "2026-12"
    ]
    for t, d in enumerate(quarters):
        cohort = defaultdict(dict)
        for r in read(d, "eps_general"):
            c = r["SECUCODE"]
            s = stamp(r)
            if not s or c not in ids or r.get("CURRENCY") != "CNY":
                continue
            eps[c][t] = (s, r.get("BASIC_EPS"))
        if t < 12:
            continue
        for c, series in eps.items():
            if t not in series:
                continue
            s, val = series[t]
            i = bisect_right(days, s)
            if (
                i == 0
                or i >= len(days)
                or not val
                or any(series.get(t - n, ("9999", None))[0] > s for n in range(13))
            ):
                continue
            score = standardized_surprise([series[t - n][1] for n in range(13)])
            if score is not None:
                cohort[i][ids[c]] = score
        for i, co in cohort.items():
            ranks = pd.Series(co).rank(pct=True, ascending=False, method="max")
            for j, v in co.items():
                store(
                    "earnings",
                    i,
                    j,
                    v,
                    v >= 2 and ranks[j] <= 0.1 and eps[codes[j]][t][1] > 0,
                    False,
                )
    del eps
    dist = defaultdict(list)
    for p in [archive / "older", max((root / "distributions").glob("20*"))]:
        meta = json.loads((p / "收集回执.json").read_text(encoding="utf-8"))
        for r in archive_records(p, {**meta, "rows": meta["expectedRows"]}):
            if (
                r["ASSIGN_PROGRESS"] == "实施分配"
                and r["EX_DIVIDEND_DATE"]
                and r["NOTICE_DATE"]
                and r["PRETAX_BONUS_RMB"]
            ):
                dist[r["SECUCODE"]].append(
                    (
                        r["EX_DIVIDEND_DATE"][:10],
                        r["NOTICE_DATE"][:10],
                        int(r["REPORT_DATE"][:4]),
                        r["PRETAX_BONUS_RMB"] / 10,
                        bool(r["BONUS_RATIO"] or r["IT_RATIO"]),
                        r.get("TOTAL_SHARES"),
                    )
                )
    tables = defaultdict(dict)
    for y in range(2014, 2026):
        d = f"{y}-12-31"
        for k in [
            "income",
            "quality",
            "parent_balance",
            "financing",
            "cashflow",
        ]:
            tables[k][d] = ({r["SECUCODE"]: r for r in read(d, k)}, None)

    def get(k, y, c):
        return tables[k].get(f"{y}-12-31", ({},))[0].get(c, {})

    def field(k, y, c, f, d):
        r = get(k, y, c)
        if stamp(r) and stamp(r) < d and r.get(f) is not None:
            return float(r[f])
        return np.nan

    valuations = sorted(
        p.parent.name
        for p in archive.glob("*/valuation")
        if (p / "manifest.json").exists()
    )
    hist = defaultdict(list)
    prior = {}
    for d in valuations:
        i = positions.get(d)
        cutoff = (date.fromisoformat(d) - timedelta(days=365)).isoformat()
        rows = []
        for r in read(d, "valuation"):
            c = r["SECUCODE"]
            if c not in ids:
                continue
            j = ids[c]
            pe, pb = r["PE_TTM"], r["PB_MRQ"]
            if (
                i is not None
                and not abs(
                    a["close"][i, j] / a["factor"][i, j] - (r["CLOSE_PRICE"] or 0)
                )
                < 0.005
            ):
                continue
            hist[c].append((d, pe, pb))
            if i is None or i < 3 or not r["TOTAL_MARKET_CAP"]:
                continue
            y = int(d[:4]) - 1
            while y >= 2016 and not (
                stamp(get("income", y, c)) and stamp(get("income", y, c)) < d
            ):
                y -= 1
            if y < 2016:
                continue

            def values(k, f, n):
                return np.array([field(k, y - t, c, f, d) for t in range(n)])

            profits = values("income", "PARENT_NETPROFIT", 5)
            cash = values("cashflow", "NETCASH_OPERATE", 5)
            fcf = cash[:3] - values("cashflow", "CONSTRUCT_LONG_ASSET", 3)
            yield0 = fcf[0] / r["TOTAL_MARKET_CAP"]
            old = prior.get(j, (-1, np.nan, np.nan, np.nan))
            dy = np.nan
            if y == int(d[:4]) - 1 or lagged_dividend and y == int(d[:4]) - 2:
                events = [e for e in dist[c] if e[0] <= d and e[1] < d]
                trailing = [e for e in events if e[0] > cutoff]
                if not any(e[4] for e in trailing) and not any(
                    len({e[3] for e in trailing if e[0] == v[0]}) > 1 for v in trailing
                ):
                    dy = (
                        sum(dict((e[0], e[3]) for e in trailing).values())
                        / r["CLOSE_PRICE"]
                    )
                # Only count payments already implemented. Undated annual aggregates
                # include later distributions and cannot be used here.
                totals = [
                    sum(e[3] * (e[5] or 0) for e in events if e[2] == y - t)
                    for t in range(3)
                ]
                complete = all(totals) and all(
                    e[5] for e in events if y - 2 <= e[2] <= y
                )
                continuous = set(range(y - 4, y + 1)) <= {e[2] for e in events}
                store(
                    "dividend",
                    i,
                    j,
                    dy,
                    continuous
                    and dy >= 0.05
                    and complete
                    and cash[:3].sum() >= sum(totals)
                    and profits[0] > 0,
                    profits[0] < 0
                    or complete
                    and totals[0] < totals[1] * 0.7
                    or dy < 0.025
                    and old[2] < 0.025,
                )
            window = [
                v for v in hist[c][-60:] if v[0][:7] > f"{int(d[:4]) - 5}{d[4:7]}"
            ]

            def pct(n):
                if len(window) != 60 or not all(v[n] and v[n] > 0 for v in window):
                    return np.nan
                return sum(v[n] <= window[-1][n] for v in window) / 60

            pr, br = pct(1), pct(2)
            roe = values("quality", "ROEJQ", 5) / 100
            debt = values("quality", "ZCFZL", 1)[0]
            book = values("parent_balance", "TOTAL_PARENT_EQUITY", 1)[0]
            change = (
                (profits[0] - profits[1]) / abs(profits[1]) if profits[1] else np.nan
            )
            above = (a["close"][i - 2 : i + 1, j] > a["ma20"][i - 2 : i + 1, j]).all()
            store(
                "value",
                i,
                j,
                -max(pr, br),
                pr <= 0.1
                and br <= 0.1
                and book > 0
                and min(profits[:3]) > 0
                and np.all(profits[:3] > 0)
                and cash[0] > 0
                and change >= -0.2
                and above,
                profits[0] < 0 or book < 0 or change < -0.4 or pr >= 0.5 and br >= 0.5,
            )
            fs = np.nan
            if all(
                stamp(get(k, y - n, c)) and stamp(get(k, y - n, c)) < d
                for k, num in [("income", 2), ("parent_balance", 3), ("financing", 1)]
                for n in range(num)
            ):
                checks, _ = score_items(
                    tables["income"],
                    tables["parent_balance"],
                    tables["financing"],
                    f"{y}-12-31",
                    c,
                )
                if None not in checks.values():
                    fs = sum(checks.values())
            prior[j] = (y, yield0, dy, fs)
            rows.append(
                dict(
                    j=j,
                    sector=groups[i, j],
                    debt=debt,
                    pb=pb if pb and pb > 0 else np.nan,
                    fcf=yield0,
                    fresh=old[0] != y or not np.isfinite(old[3]) and np.isfinite(fs),
                    fs=fs,
                    book=book,
                    qbuy=np.all(profits > 0)
                    and roe.mean() >= 0.15
                    and roe.min() >= 0.1
                    and cash.sum() >= profits.sum()
                    and pr <= 0.4,
                    qsell=profits[0] < 0 or np.all(roe[:2] < 0.1),
                    roe=roe.mean(),
                    cbuy=np.all(fcf > 0)
                    and yield0 >= 0.07
                    and cash[:3].sum() > profits[:3].sum() > 0,
                    csell=np.all(fcf[:2] < 0) or yield0 < 0.03 and old[1] < 0.03,
                )
            )
        if not rows:
            continue
        frame = pd.DataFrame(rows).set_index("j")
        peers = frame[(frame.sector >= 0) & eligible[i, frame.index]]
        for key in ["debt", "pb", "fcf"]:
            frame[key + "Pct"] = peers.groupby("sector")[key].rank(
                method="max", pct=True, ascending=key != "fcf"
            )
        for row in frame.itertuples():
            j = row.Index
            store("quality", i, j, row.roe, row.qbuy and row.debtPct < 0.7, row.qsell)
            store(
                "cashflow",
                i,
                j,
                row.fcf,
                row.sector not in (-1, 48, 49) and row.cbuy and row.fcfPct <= 0.2,
                row.csell,
            )
            store(
                "fscore",
                i,
                j,
                row.fs,
                row.fs >= 8 and row.fresh and row.book > 0 and row.pbPct <= 0.3,
                row.fs <= 5 or row.book <= 0,
            )
