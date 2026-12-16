"""Causal yearly ridge models and filters. They only restrict existing signals."""

import numpy as np
import pandas as pd
from functools import lru_cache
from fund_candidates import candidate


class ResearchPanel:
    def __init__(self, x):
        self.x = x
        a = x[4]
        self.vol = (
            pd.DataFrame(a["close"])
            .pct_change(fill_method=None)
            .rolling(20)
            .std()
            .to_numpy()
        )
        valid = x[7] & np.isfinite(a["ma60"])

        def breadth(n):
            return pd.Series(
                ((a["close"] > a[n]) & valid).sum(1) / np.maximum(1, valid.sum(1))
            )

        self.context = (
            x,
            a,
            self.vol,
            breadth("ma60"),
            breadth("ma20"),
            np.asarray(x[0]),
        )
        self.models = lru_cache(maxsize=4)(self._model)

    def _model(self, k, horizon, path):
        return (forecast if path else predict)(self.context, k, horizon)

    def filtered(self, k, row):
        _, label, H, threshold, mode, _ = row
        x, a, vol, b, fast, dates = self.context
        h = x
        if threshold is not None:
            i, j, values, _ = self.models(k, H, label == "pathmodel")
            keep = values >= threshold
            mask = np.zeros_like(x[7], dtype=bool)
            mask[i[keep], j[keep]] = True
            h = candidate(x, k, mask)
        elif label == "specialist":
            h = next(hist for name, hist, _ in variants(self.context, k) if name == H)
        if mode == "default":
            return h
        if mode == "forecast":
            horizon = 20 if k in slow | {"momentum", "earnings"} else 5
            i, j, one, _ = self.models(k, horizon, False)
            ii, jj, two, _ = self.models(k, 20 if horizon == 20 else 3, True)
            if not np.array_equal(i, ii) or not np.array_equal(j, jj):
                raise ValueError("信号错位")
            scores = np.full(x[7].shape, np.nan, dtype=np.float32)
            scores[i, j] = -0.5 * (one + two)
        elif mode == "risk":
            scores = vol
        elif mode == "liquid":
            scores = -a["liquid"]
        else:
            raise ValueError("未知排序")
        signals = {
            (key, i): [
                (
                    float(scores[i, j]) if np.isfinite(scores[i, j]) else 1e12,
                    j,
                    anc,
                    target,
                )
                for _, j, anc, target in rows
            ]
            for (key, i), rows in h[6].items()
            if key == k
        }
        return (*h[:6], signals, *h[7:])


def predict(context, k, H):
    x, a, vol, b, fast, dates = context
    rows = [
        (i, v[1]) for (key, i), ls in x[6].items() if key == k and i >= 60 for v in ls
    ]
    i, j = np.array(rows).T
    c = a["close"][i, j]
    features = [c / a["close"][i - n, j] - 1 for n in [1, 3, 5, 20, 60]] + [
        c / a["ma20"][i, j] - 1,
        c / a["ma60"][i, j] - 1,
        vol[i, j],
        np.log(a["liquid"][i, j]),
        b.to_numpy()[i],
        fast.to_numpy()[i],
        fast.diff(3).to_numpy()[i],
        b.diff(10).to_numpy()[i],
    ]
    X = np.array(features).T.astype(float)
    valid = np.isfinite(X).all(1)
    preds = np.full(len(i), np.nan)
    audit = []
    for y in range(2021, int(dates[-1][:4]) + 1):
        begin = dates.searchsorted(str(y))
        end = dates.searchsorted(str(y + 1))
        tr = np.where(valid & (i + H + 1 < begin))[0]
        te = np.where(valid & (i >= begin) & (i < end))[0]
        if not len(te) or not len(tr):
            continue
        op = a["open"][i[tr] + 1, j[tr]] * a["factor"][i[tr] + 1, j[tr]]
        target = a["close"][i[tr] + 1 + H, j[tr]] / op - 1 - 0.003
        ok = np.isfinite(target) & (op > 0)
        tr = tr[ok]
        target = target[ok]
        if len(tr) < 50:
            continue
        assert max(i[tr] + H + 1) < min(i[te])
        mu = X[tr].mean(0)
        sd = X[tr].std(0) + 1e-7

        def transform(idx):
            q = np.clip((X[idx] - mu) / sd, -3, 3)
            return np.column_stack(
                [q, q * q, q[:, :9] * q[:, 9:10], q[:, :9] * q[:, 10:11]]
            )

        A = transform(tr)
        B = transform(te)
        center = A.mean(0)
        A -= center
        B -= center
        Y = np.column_stack([target.clip(-0.15, 0.15), (target > 0) * 0.08])
        mean = Y.mean(0)
        beta = np.linalg.solve(
            A.T @ A + np.eye(A.shape[1]) * len(A) * 0.2, A.T @ (Y - mean)
        )
        fitted = (A @ beta).sum(1)
        preds[te] = (B @ beta).sum(1) / max(fitted.std(), 1e-7)
        audit.append(
            [
                y,
                len(tr),
                len(te),
                str(dates[max(i[tr] + H + 1)]),
                str(dates[min(i[te])]),
            ]
        )
    return i, j, preds, audit


def forecast(context, k, H):
    x, a, vol, b, fast, dates = context
    rows = [
        (i, v[1], v[0], v[2], v[3])
        for (key, i), ls in x[6].items()
        if key == k and i >= 60
        for v in ls
    ]
    i, j, score, anchor, target = np.asarray(rows, float).T
    i = i.astype(int)
    j = j.astype(int)
    c = a["close"][i, j]
    opening = a["open"][i, j] * a["factor"][i, j]
    counts = np.bincount(i, minlength=len(dates))
    X = np.array(
        [c / a["close"][i - n, j] - 1 for n in (1, 3, 10, 20, 60)]
        + [
            c / opening - 1,
            c / a["ma20"][i, j] - 1,
            c / a["ma60"][i, j] - 1,
            vol[i, j],
            np.log(a["liquid"][i, j]),
            b.to_numpy()[i],
            fast.to_numpy()[i],
            fast.diff(3).to_numpy()[i],
            b.diff(10).to_numpy()[i],
            np.log(counts[i]),
            score,
        ]
    ).T
    if k in (
        "spring",
        "pullback",
        "bollinger",
        "volume",
        "gap",
        "nr7",
        "reversal",
        "squeeze",
    ):
        X = np.column_stack((X, anchor / c - 1))
    good = np.isfinite(X).all(1)
    pred = np.full(len(i), np.nan)
    audit = []
    # A signal's complete hypothetical path must end before the forecast year.
    eligible = np.where(good & (i + H + 1 < len(dates)))[0]
    t = i[eligible] + 1
    u = j[eligible]
    entry = a["open"][t, u] * a["factor"][t, u]
    live = np.isfinite(entry) & (entry > 0) & (x[2][t, u] == 1)
    ret = np.full(len(t), np.nan)
    worst = np.zeros(len(t))
    for n in range(H):
        close = a["close"][t + n, u]
        worst[live] = np.minimum(worst[live], close[live] / entry[live] - 1)
        sell = x[5][k][t + n, u].copy() | (n == H - 1)
        if k in ("spring", "pullback", "bollinger", "volume", "nr7", "reversal"):
            sell |= close < anchor[eligible]
        if k == "spring":
            sell |= close >= target[eligible]
        if k == "turtle":
            sell |= close < entry - 2 * anchor[eligible]
        px = a["open"][t + n + 1, u] * a["factor"][t + n + 1, u]
        use = live & sell & (px > 0)
        ret[use] = px[use] / entry[use] - 1 - 0.004
        live &= ~use
    yval = np.full(len(i), np.nan)
    yval[eligible] = (
        np.clip(ret, -0.15, 0.15) + 0.06 * (ret > 0) + 0.4 * np.maximum(worst, -0.15)
    )
    for y in range(2021, int(dates[-1][:4]) + 1):
        begin = dates.searchsorted(str(y))
        end = dates.searchsorted(str(y + 1))
        tr = np.where(good & np.isfinite(yval) & (i + H + 1 < begin))[0]
        te = np.where(good & (i >= begin) & (i < end))[0]
        if not len(te) or len(tr) < 50:
            continue
        assert max(i[tr] + H + 1) < min(i[te])
        mu = X[tr].mean(0)
        sd = X[tr].std(0) + 1e-7

        def transform(idx):
            z = np.clip((X[idx] - mu) / sd, -3, 3)
            return np.column_stack(
                [
                    z,
                    z * z,
                    z[:, :10] * z[:, 10:11],
                    z[:, :10] * z[:, 11:12],
                    z[:, :10] * z[:, 14:15],
                ]
            )

        A = transform(tr)
        B = transform(te)
        w = 1 / np.sqrt(counts[i[tr]])
        w /= w.sum()
        center = w @ A
        A -= center
        B -= center
        beta = np.linalg.solve(
            (A.T * w) @ A + 0.2 * np.eye(A.shape[1]), (A.T * w) @ yval[tr]
        )
        pred[te] = B @ beta / max((A @ beta).std(), 1e-8)
        audit.append(
            [
                y,
                len(tr),
                len(te),
                str(dates[max(i[tr] + H + 1)]),
                str(dates[min(i[te])]),
            ]
        )
    return i, j, pred, audit


slow = {"cashflow", "quality", "value", "dividend", "lowvol", "fscore"}
meanrev = {"spring", "bollinger", "reversal", "pullback"}
trend = {"momentum", "sector", "earnings", "zhushenglang"}


def variants(context, k):
    x, a, vol, b, fast, dates = context
    rows = [
        (i, v[1], v[0], v[2], v[3])
        for (key, i), ls in x[6].items()
        if key == k and i >= 61
        for v in ls
    ]
    i, j, score, anchor, target = np.asarray(rows, float).T
    i = i.astype(int)
    j = j.astype(int)
    c = a["close"][i, j]
    v = vol[i, j]
    body = c / (a["open"][i, j] * a["factor"][i, j]) - 1
    short = c / a["close"][i - 5, j] - 1
    med = c / a["close"][i - 20, j] - 1
    slope = a["ma60"][i, j] / a["ma60"][i - 10, j] - 1
    width = fast.to_numpy()[i]
    change = fast.diff().to_numpy()[i]
    support = b.to_numpy()[i]
    quiet = (v < 0.025) & (v > 0)
    breadth = (change > 0.025) & (width < 0.55)
    if k in meanrev:
        risk = c / anchor - 1
        bounded = (risk > 0.005) & (risk < 0.05)
        if k == "spring":
            bounded &= (target / c > 1 + 1.5 * risk) & (-score > 0.01)
        rules = {
            "rebound": breadth & bounded,
            "recovering": (width < 0.32) & (change > 0) & (body > 0),
            "orderly": bounded & quiet & (med > -0.12),
            "exhaustion": (short < -0.045) & (width < 0.35) & (change > 0.015),
            "support": (slope > 0) & bounded & (support > 0.5),
            "liquidRebound": breadth & (a["liquid"][i, j] > 2e8) & quiet,
        }
        opts = [
            {},
            dict(sigma=1),
            dict(take=0.035, stale=3),
            dict(take=0.06, loss=0.035),
        ]
    elif k in slow:
        rules = {
            "base": np.ones(len(i), bool),
            "quiet": quiet,
            "rising": (slope > 0) & (med < 0.15),
            "recover": (med < 0) & (short > 0),
            "limited": (abs(med) < 0.08) & (v < 0.02),
            "defensive": (v < 0.018) & (short < 0.03) & (slope > -0.04),
        }
        opts = [
            {},
            dict(trail=0.12),
            dict(take=0.25, loss=0.12),
            dict(cap=180),
            dict(protect=0.12, trail=0.18),
        ]
    elif k in trend:
        rules = {
            "persistence": (slope > 0) & (short > 0) & (med < 0.2),
            "lowRisk": quiet & (med < 0.12),
            "confirmed": (slope > 0) & (width > 0.5) & (change > 0) & quiet,
            "cooling": (short < 0) & (med > 0) & quiet,
            "reset": (width < 0.4) & (change > 0) & quiet,
            "moderate": (abs(short) < 0.04) & (med < 0.1) & (support > 0.5),
        }
        opts = [
            {},
            dict(loss=0.05, take=0.08),
            dict(sigma=2, stale=5),
            dict(trail=0.06, loss=0.06),
        ]
    else:
        rules = {
            "early": breadth & quiet,
            "moderate": (body < 0.04) & quiet & (short < 0.07),
            "narrow": (width < 0.35) & (change > 0),
            "firm": (slope > 0) & quiet & (change > 0),
            "underheated": (short < 0.04) & (width < 0.5) & (med < 0.10),
            "liquid": (a["liquid"][i, j] > 2e8) & quiet & breadth,
        }
        opts = [{}, dict(sigma=1), dict(take=0.04, loss=0.04), dict(take=0.06, stale=3)]
    for name, keep in rules.items():
        mask = np.zeros_like(x[7], dtype=bool)
        mask[i[keep], j[keep]] = True
        yield name, candidate(x, k, mask), opts
