import math, json, gzip, numpy as np


def observed(x, p):
    days, codes, _, _, a = x[:5]
    pos = {v: i for i, v in enumerate(days)}
    oi = {v: i for i, v in enumerate(codes)}
    books = {}
    for f in (p / "depth").glob("*.gz"):
        c = f.stem
        if c not in oi:
            continue
        j = oi[c]
        minutes = {
            r["timestamp"][:10]: r
            for r in json.load(gzip.open(p / "minute" / f.name))[2]
            if r["timestamp"][11:16] == "09:30"
        }
        for r in json.load(gzip.open(f))[1]:
            d = r["available_at"][:10]
            m = minutes.get(d)
            if d not in pos or not m or not m["volume"] or m["volume"] <= 0:
                continue
            i = pos[d]
            if (
                not abs(a["open"][i, j] - m["open"]) < 0.005
                or not r["bid_price_1"]
                or not r["ask_price_1"]
                or not 0 < float(r["bid_price_1"]) <= float(r["ask_price_1"])
            ):
                continue
            books[i, j] = r
    vwap = np.full_like(a["open"], np.nan)
    vol = np.zeros_like(vwap)
    axes = p / "axes.json"
    old_days, old_codes = (
        json.loads(axes.read_text(encoding="utf-8")) if axes.exists() else (days, codes)
    )
    di = [(i, pos[d]) for i, d in enumerate(old_days) if d in pos]
    ci = [(j, oi[c]) for j, c in enumerate(old_codes) if c in oi]
    if not di or not ci:
        raise ValueError("行情坐标不匹配")
    old_i, new_i = zip(*di)
    old_j, new_j = zip(*ci)
    old = np.ix_(old_i, old_j)
    current = np.ix_(new_i, new_j)
    for y in range(int(days[0][:4]), int(days[-1][:4]) + 1):
        if not (p / f"5m{y}.npz").exists():
            continue
        with np.load(p / f"5m{y}.npz", allow_pickle=False) as data:
            v = data["volume"][old]
            amount = data["amount"][old]
            op = data["open"][old]
        with np.errstate(divide="ignore", invalid="ignore"):
            price = amount / v
            ok = (
                (abs(a["open"][current] - op) < 0.005)
                & (v > 0)
                & (amount > 0)
                & (abs(price / op - 1) < 0.25)
            )
        i, j = np.nonzero(ok)
        idx = np.asarray(new_i)[i], np.asarray(new_j)[j]
        vwap[idx] = price[ok]
        vol[idx] = v[ok]

    def fill(i, j, sell, n, op):
        if (i, j) in books:
            r = books[i, j]
            side = "bid" if sell else "ask"
            cost = 0
            left = n
            for level in range(1, 6):
                price = float(r[f"{side}_price_{level}"] or 0)
                size = float(r[f"{side}_volume_{level}"] or 0)
                if not price or not size or price <= 0 or size <= 0:
                    break
                take = min(size, left)
                cost += price * take
                left -= take
                if left < 1e-6:
                    return cost / n, "depth"
            return None, "thinBook"
        if np.isfinite(vwap[i, j]):
            if n > vol[i, j] * fill.cap:
                return None, "thinBar"
            return vwap[i, j], "vwap"
        return op, "openProxy"

    fill.cap = 0.01
    return fill
