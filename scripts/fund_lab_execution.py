from pathlib import Path
import math, json, gzip, hashlib, numpy as np


# Single-side slippage in basis points and participation in basis points.
SCENARIOS = json.loads((Path(__file__).resolve().parents[1] / "config/history-execution.json").read_text())


CALIBRATION = SCENARIOS.pop("calibration")


def window_fill(price, volume, op, sell, shares, scenario, day=None):
    slip, participation = SCENARIOS[scenario]
    if day is not None and str(day) >= CALIBRATION["effective"]:
        slip = CALIBRATION["slipBps"][scenario]
    if not all(math.isfinite(v) and v > 0 for v in (price, volume, op, shares)):
        return None, "missingBar"
    if shares * 10000 > volume * participation:
        return None, "thinBar"
    # Apply the adverse price once, rounded to a tick against the order.
    cents = price * (10000 - slip if sell else 10000 + slip) / 100
    px = (math.floor(cents + 1e-9) if sell else math.ceil(cents - 1e-9)) / 100
    if (px < op * 0.98 if sell else px > op * 1.02):
        return None, "protection"
    return px, "vwap"


def validated_depth(row, code):
    from datetime import datetime, timezone, timedelta
    cn = timezone(timedelta(hours=8))
    if row.get("symbol") != code or row.get("stale") or row.get("missing_depth"):
        return None
    try:
        received, event = (datetime.fromisoformat(row[k]) for k in ("available_at","source_event_time"))
        if received.utcoffset() is None or event.utcoffset() is None:
            return None
        received, event = received.astimezone(cn), event.astimezone(cn)
        start = received.replace(hour=9,minute=30,second=0,microsecond=0)
        if not (start <= event <= received < start + timedelta(minutes=5) and received-event <= timedelta(seconds=60)):
            return None
        sides = []
        for side in ("bid","ask"):
            levels = []
            ended = False
            for k in range(1,6):
                price = float(row.get(f"{side}_price_{k}") or 0)
                size = float(row.get(f"{side}_volume_{k}") or 0)
                if price == size == 0:
                    ended = True
                    continue
                if (ended or not math.isfinite(price) or price <= 0 or abs(price*100-round(price*100)) >= 1e-6
                        or not size.is_integer() or not 0 < size < 2**53):
                    return None
                cents = round(price*100)
                if levels and (cents >= levels[-1][0] if side=="bid" else cents <= levels[-1][0]):
                    return None
                levels.append((cents,int(size)))
            if not levels:
                return None
            sides.append(tuple(levels))
        if sides[0][0][0] > sides[1][0][0]:
            return None
        return received, event, tuple(sides)
    except (ValueError,TypeError,OverflowError,KeyError):
        return None


def depth_trade(code,levels,volume,sell,n,held,cash,lower,upper):
    """Walk the visible side in cents. Never use a later quote to fill a remainder."""
    from fund_history import sellable_shares
    best=levels[0][0]
    if not lower <= best <= upper:
        return None,"missingDepth",0
    limit=max(lower+1,(best*98+99)//100) if sell else min(upper-1,best*102//100)
    eligible=[]
    for price,size in levels:
        if (price<limit if sell else price>limit):
            break
        eligible.append((price,size))
    visible=min(volume,sum(size for _,size in eligible),int(n))
    def gross(qty):
        total=0
        for price,size in eligible:
            take=min(qty,size)
            total+=price*take
            qty-=take
            if not qty:break
        return total
    if sell:
        qty=sellable_shares(code,held,visible)
    else:
        star=code.startswith(("688","689"))
        step=1 if star else 100
        lo,hi=0,visible//step
        while lo<hi:
            mid=(lo+hi+1)//2
            g=gross(mid*step)
            if (g+max(500,(g+2000)//4000)+(g+50000)//100000)/100 <= cash:
                lo=mid
            else:
                hi=mid-1
        qty=lo*step
        if qty < (200 if star else 100):qty=0
    if not qty:return None,"thinBook",0
    return gross(qty)/100/qty,"depth",qty


# Stress assumptions, not measured probabilities. Never increase reported size.
DEPTH_CAPACITY = {"standard":100, "moderate":75, "conservative":50, "severe":25}


def depth_reader(days,codes,opening,p,shared):
    positions = {day:i for i,day in enumerate(days)}
    books = {}
    per_day = {}
    for j,code in enumerate(codes):
        file = p/"depth"/(code+".gz")
        minute = p/"minute"/file.name
        if not file.is_file() or not minute.is_file():
            continue
        try:
            with gzip.open(minute) as stream:
                minutes = {}
                for row in json.load(stream)[2]:
                    stamp = row["timestamp"]
                    day = stamp[:10]
                    if day not in positions or stamp != day+" 09:30:00":
                        continue
                    if row["symbol"]+"."+row["exchange"] != code:
                        continue
                    value = float(row["open"]),float(row["volume"])
                    if minutes.setdefault(day,value) != value:
                        minutes[day] = None
            with gzip.open(file) as stream:
                observations = {}
                for row in json.load(stream)[1]:
                    snapshot = validated_depth(row,code)
                    if not snapshot:
                        continue
                    received,event,sides = snapshot
                    day = received.date().isoformat()
                    pair = minutes.get(day)
                    # The first minute volume is not observable before 09:31.
                    if (event.minute < 31 or not pair or not pair[1].is_integer()
                            or not 0 < pair[1] < 2**53):
                        continue
                    i = positions[day]
                    if not abs(opening[i,j]-pair[0]) < .005:
                        continue
                    old = observations.get(event)
                    if old is None:
                        observations[event] = (received,sides)
                    else:
                        observations[event] = (min(received,old[0]),sides if old[1]==sides else None)
            for event,(received,sides) in sorted(observations.items(),key=lambda kv:(kv[1][0],kv[0])):
                if sides:
                    day = event.date().isoformat()
                    key=(positions[day],j)
                    if key in books:
                        continue
                    books[key]=(sides,int(minutes[day][1]))
                    evidence=[code,event.isoformat(),received.isoformat(),minutes[day],sides]
                    raw=json.dumps(evidence,separators=(",",":")).encode()
                    per_day.setdefault(day,[]).append(hashlib.sha256(raw).digest())
        except (OSError,EOFError,ValueError,KeyError,IndexError,TypeError,AttributeError,OverflowError):
            continue
    def match(i,j,sell,n,held,cash,lower,upper,scenario="standard"):
        quote = books.get((i,j))
        if quote is None:
            return None,"missingDepth",0
        sides,volume = quote
        pct=DEPTH_CAPACITY[scenario]
        levels=[(price,size*pct//100) for price,size in sides[int(not sell)]]
        return depth_trade(codes[j],levels,volume*pct//100,sell,n,held,cash,lower,upper)

    def fill(i,j,sell,n,op,scenario="standard"):
        # Price-only callers cannot account for a partial fill.
        if not n>0 or not float(n).is_integer():
            return None,"missingDepth"
        px,source,qty = match(i,j,sell,n,n,math.inf,0,math.inf,scenario)
        if qty and qty!=n:
            return None,"thinBook"
        return px,source
    def best_ask(i,j):
        quote=books.get((i,j))
        return quote[0][1][0][0]/100 if quote else None
    summaries={d:(len(items),hashlib.sha256(b"".join(sorted(items))).digest())
               for d,items in per_day.items()}
    def coverage(start,end):
        if start>end:raise ValueError("无效盘口区间")
        selected=sorted(d for d in summaries if start<=d<=end)
        digest=hashlib.sha256()
        for d in selected:
            digest.update(d.encode()+summaries[d][1])
        return dict(schema="visible-book-v1",sha256=digest.hexdigest(),
                    start=start,through=end,sessions=len(selected),
                    observations=sum(summaries[d][0] for d in selected),
                    capacityPct=dict(DEPTH_CAPACITY))
    fill.depth_coverage=coverage
    fill.depth_source=coverage(days[0],days[-1]) if len(days) else None
    fill.depth_ask=best_ask
    fill.depth_match=match
    fill.risk=getattr(shared,"risk",None)
    fill.distributions=getattr(shared,"distributions",None) or ({},set(),{})
    return fill


def observed(x, p, mode="standard", shared=None):
    if mode not in ("standard", "depth"):
        raise ValueError("未知撮合模式")
    days, codes, _, _, a = x[:5]
    if mode == "depth":
        return depth_reader(days,codes,a["open"],p,shared)
    if shared is not None:
        def shared_fill(i, j, sell, n, op, scenario="standard"):
            pair = shared(days[i], codes[j], op)
            if pair is None:
                return None, "missingBar"
            return window_fill(*pair, op, sell, n, scenario, days[i])
        shared_fill.window_sizing = True
        shared_fill.risk = getattr(shared,"risk",None)
        shared_fill.distributions = getattr(shared,"distributions",({},set(),{}))
        return shared_fill
    pos = {v: i for i, v in enumerate(days)}
    oi = {v: i for i, v in enumerate(codes)}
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

    def fill(i, j, sell, n, op, scenario="standard"):
        return window_fill(vwap[i, j], vol[i, j], op, sell, n, scenario, days[i])

    fill.window_sizing = True
    return fill
