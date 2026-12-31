"""Read the same checksum-verified monthly opening statistics as the Bot workshop."""
try:
    import fcntl
except ImportError:
    fcntl = None
import hashlib
import json
import math
import re
import struct
import time
import urllib.request
from functools import lru_cache
from pathlib import Path

from chives_factors import ROOT, atomic

BASE = "https://150.158.11.154/chives-data/windows/"
LIMIT = 8 << 20
ROW = struct.Struct("<16siI")


class DirectOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("撮合库不允许跳转")


def download(name):
    limit = 65536 if name == "index.json" else LIMIT
    with urllib.request.build_opener(DirectOnly).open(BASE + name, timeout=15) as r:
        data = r.read(limit + 1)
        if len(data) > limit:
            raise ValueError("撮合包超限")
        return data


def opening_reader(cache, through, get=download):
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    stats = dict(requests=0, hits=0, matched=0, missing=0)

    def fetch(name):
        stats["requests"] += 1
        return get(name)

    def decode(raw):
        obj = json.loads(raw)
        if (obj.get("schema") != "opening-impact-v1" or not isinstance(obj.get("months"), dict)
                or not re.fullmatch(r"\d{4}-\d\d-\d\d", obj.get("through", ""))):
            raise ValueError("撮合索引无效")
        for name, item in obj["months"].items():
            n = item["bytes"]
            if (not re.fullmatch(r"\d{4}-\d\d", name) or not isinstance(n, int)
                    or not 0 < n <= LIMIT or n % ROW.size or not re.fullmatch("[0-9a-f]{64}", item["sha256"])):
                raise ValueError("撮合包索引无效")
        meta = obj.get("distributions", {})
        if not isinstance(meta, dict) or ("through" in meta and (
                not isinstance(meta["through"], str) or not re.fullmatch(r"\d{4}-\d\d-\d\d", meta["through"])
                or meta["through"] > obj["through"])):
            raise ValueError("分派索引截止日无效")
        if "from" in meta:
            from datetime import date
            start = meta["from"]
            if not isinstance(start,str) or date.fromisoformat(start).isoformat()!=start or start>meta.get("through",""):
                raise ValueError("分派索引起始日无效")
        return obj

    @lru_cache(1)
    def index():
        path = cache / "index.json"
        with (cache / ".index.lock").open("a") as lock:
            if fcntl is not None:
                fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                info = decode(path.read_bytes())
            except (OSError, KeyError, TypeError, ValueError, AttributeError):
                info = None
            if (info is None or info["through"] < through or (get is download and "openingRisk" not in info)
                    or info.get("distributions", {}).get("through", info["through"]) < through
                    or time.time()-path.stat().st_mtime > 1800):
                raw = fetch(path.name)
                old = info
                info = decode(raw)
                if old and (info["through"] < old["through"] or any(k in old and k not in info for k in ("distributions","openingRisk"))):
                    raise ValueError("撮合索引倒退")
                if info["through"] < through:
                    raise ValueError("公共撮合数据仅更新至 " + info["through"])
                if old and old.get("distributions", {}).get("through", "") > info.get("distributions", {}).get("through", ""):
                    raise ValueError("分派索引日期倒退")
                if old and old.get("distributions",{}).get("from","9999") < info.get("distributions",{}).get("from","9999"):
                    raise ValueError("分派历史覆盖缩短")
                atomic(path, raw)
            if info.get("distributions", {}).get("through", info["through"]) < through:
                raise ValueError("公共分派仅覆盖至 " + info["distributions"]["through"])
            if get is download and "openingRisk" not in info:
                raise ValueError("公共开盘风险状态未同步，暂停撮合")
            if "openingRisk" in info:
                import gzip, io
                risk = info["openingRisk"]
                risk_path = cache / "opening-risk.json.gz"
                def valid_risk(blob):
                    return 0 < len(blob) == risk["bytes"] <= LIMIT and hashlib.sha256(blob).hexdigest() == risk["sha256"]
                blob = risk_path.read_bytes() if risk_path.is_file() else b""
                cached = valid_risk(blob)
                if not cached:
                    blob = fetch(risk_path.name)
                    if not valid_risk(blob):
                        raise ValueError("开盘风险文件校验失败")
                with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
                    raw = stream.read(2*LIMIT+1)
                if len(raw)>2*LIMIT:
                    raise ValueError("开盘风险文件超限")
                obj = json.loads(raw)
                days, states = obj["dates"], obj["states"]
                if (obj["schema"]!="opening-risk-v1" or not days or days[-1]!=info["through"]
                        or days!=sorted(set(days)) or any(not re.fullmatch(r"\d{4}-\d\d-\d\d",d) for d in days)
                        or any(not re.fullmatch(r"\d{6}\.(SH|SZ)",c) or len(v)!=len(days)
                               or not re.fullmatch("[012]+",v) for c,v in states.items())):
                    raise ValueError("开盘风险状态无效")
                offsets={d:i for i,d in enumerate(days)}
                lookup.risk_days=frozenset(days)
                lookup.risk=lambda day,code: int(states[code][offsets[day]]) if day in offsets and code in states else 0
                if not cached:
                    atomic(risk_path,blob)
                stats["riskHash"]=risk["sha256"]
            if "distributions" in info:
                meta = info["distributions"]
                if "from" in meta:
                    if meta["from"] > through:
                        raise ValueError("公共分派未覆盖研究日期")
                    stats["distributionStart"]=meta["from"]
                path = cache / "distributions.json.gz"
                def valid_action(b):
                    return 0 < len(b) == meta["bytes"] <= LIMIT and hashlib.sha256(b).hexdigest() == meta["sha256"]
                blob = path.read_bytes() if path.is_file() else b""
                cached = valid_action(blob)
                if not cached:
                    blob = fetch(path.name)
                    if not valid_action(blob):
                        raise ValueError("分派文件校验失败")
                lookup.distributions = distribution_index(blob, through, meta.get("through"))
                if not cached:
                    atomic(path,blob)
                stats["distributionHash"] = meta["sha256"]
        stats["through"] = info["through"]
        stats["packs"] = {}
        return info["months"]

    @lru_cache(48)
    def month(key):
        item = index().get(key)
        if item is None:
            raise ValueError("缺少公共撮合月份 " + key)
        path = cache / (key + ".bin")
        def valid(blob):
            return len(blob) == item["bytes"] and hashlib.sha256(blob).hexdigest() == item["sha256"]
        with (cache / (key + ".lock")).open("a") as lock:
            if fcntl is not None:
                fcntl.flock(lock, fcntl.LOCK_EX)
            blob = path.read_bytes() if path.exists() and path.stat().st_size == item["bytes"] else b""
            if valid(blob):
                stats["hits"] += 1
            else:
                blob = fetch(path.name)
                if not valid(blob):
                    raise ValueError("公共撮合包校验失败 " + key)
                atomic(path, blob)
        stats["packs"][key] = item["sha256"]
        return blob

    @lru_cache(65536)
    def lookup(day, code, op):
        if not math.isfinite(op) or op <= 0:
            return None
        cents = math.floor(op * 100 + .5)
        data = month(day[:7])
        key = hashlib.sha256(f"{day}|{code}|{cents}".encode()).digest()[:16]
        lo, hi = 0, len(data) // ROW.size
        while lo < hi:
            mid = (lo + hi) // 2
            candidate, ppm, lots = ROW.unpack_from(data, mid * ROW.size)
            if candidate == key:
                if lots and abs(ppm) <= 250000:
                    stats["matched"] += 1
                    return cents / 100 * (1 + ppm / 1e6), lots * 100
                break
            if candidate < key:
                lo = mid + 1
            else:
                hi = mid
        stats["missing"] += 1
        return None
    def coverage_start():
        months = index()
        if not months:
            raise ValueError("撮合索引为空")
        return max(min(months) + "-01",stats.get("distributionStart",""),min(lookup.risk_days,default=""))

    lookup.coverage_start = coverage_start
    lookup.index = index
    lookup.month = month
    lookup.stats = stats
    lookup.risk_days = frozenset()
    lookup.risk = None
    lookup.distributions = ({},set(),{})
    return lookup


def distribution_index(blob, through, advertised=None):
    """Pin one bounded public snapshot. Dates prior to disclosure cannot inspect the event."""
    import gzip, io
    with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
        body = stream.read(48 * 1024**2 + 1)
    if len(body) > 48 * 1024**2:
        raise ValueError("分派文件超限")
    pack = json.loads(body)
    if advertised is not None and pack["through"] != advertised:
        raise ValueError("分派文件与索引截止日不一致")
    if pack["schema"] != "chives-distributions-v1" or pack["through"] < through:
        raise ValueError("分派文件未覆盖研究截止日")
    actions, missing, reviews = {}, set(), {}
    file = ROOT / "config" / "reviewed-distributions.json"
    if file.is_file():
        verified = file.read_bytes()
        if hashlib.sha256(verified).hexdigest() != "57f9cee81b4e729e5bd1640b9ea8b06ec6f61df16c6eab7889749a80d9a590b1":
            raise ValueError("已核分派记录摘要不符")
        for term in json.loads(verified):
            gaps = [g for g in pack["missing"] if (g["code"],g["exDate"]) == (term["code"],term["exDate"])]
            amended = term["id"] == "002727.SZ@2026-09-24"
            corrections = [{"code": "002727.SZ", "filingDate": "2026-09-19", "knownAt": "2026-09-19T15:59:59.000Z", "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572158.PDF", "title": "2026年中期权益分派实施公告（更正后）"}, {"code": "002727.SZ", "filingDate": "2026-09-19", "knownAt": "2026-09-19T15:59:59.000Z", "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572157.PDF", "title": "2026年中期权益分派实施的更正公告"}] if amended else []
            if any(pack["reviews"].count(item) != 1 for item in corrections):
                continue
            filing = "2026-09-17" if amended else term["knownAt"][:10]
            if (len(gaps) != 1 or gaps[0]["filingDate"] != filing
                    or term["exDate"] > pack["through"] or any(a["id"] == term["id"] for a in pack["actions"])):
                continue
            for item in corrections:
                pack["reviews"].remove(item)
            pack["missing"].remove(gaps[0])
            pack["actions"].append(term)
    for key in ("actions", "missing", "reviews"):
        if not isinstance(pack[key], list) or len(pack[key]) > 60000:
            raise ValueError("分派文件条数无效")
        for row in pack[key]:
            code = row["code"]
            if not re.fullmatch(r"\d{6}\.(SH|SZ|BJ)", code):
                raise ValueError("分派证券无效")
            if key == "missing":
                if not row["filingDate"] < row["exDate"] <= pack["through"]:
                    raise ValueError("分派缺证日期无效")
                missing.add((row["exDate"], code))
                continue
            source = re.fullmatch(r"https://static\.cninfo\.com\.cn/finalpage/(\d{4}-\d\d-\d\d)/\d+\.(?:PDF|pdf)", row["source"])
            if not source or row["knownAt"] != source[1]+"T15:59:59.000Z" or source[1] > pack["through"]:
                raise ValueError("分派公告时点冲突")
            if key == "reviews":
                if row["filingDate"] != source[1] or "verification" in row:
                    raise ValueError("复核记录无效")
                reviews[code] = min(source[1], reviews.get(code,"9999"))
                continue
            day = row["exDate"]
            cash, stock = row["cashPerShare"], row.get("stockPerShare", 0)
            if (not source[1] <= row["recordDate"] < day <= pack["through"] or row["paymentDate"] < day
                    or row["id"] != code+"@"+day or not re.fullmatch("[0-9a-f]{64}", row["revision"])
                    or not all(math.isfinite(v) and v >= 0 for v in (cash, stock))
                    or not (0 <= row.get("cashForReference",cash) <= cash and 0 <= row.get("stockForReference",stock) <= stock)
                    or not ((row["type"]=="cash-dividend" and cash>0 and stock==0)
                            or (row["type"]=="stock-distribution" and stock>0 and row["listingDate"]>=day))):
                raise ValueError("分派条款无效")
            if (day,code) in actions and actions[day,code] != row:
                missing.add((day,code))
            actions[day,code] = row
    return actions, missing, reviews


def months_between(start, end):
    """Inclusive list of calendar months, so one prefetch covers a whole simulation."""
    for day in (start, end):
        if not re.fullmatch(r"\d{4}-\d\d-\d\d", day or ""):
            raise ValueError("日期应为 YYYY-MM-DD")
    if start > end:
        raise ValueError("起始日不得晚于截止日")
    out, year, month = [], int(start[:4]), int(start[5:7])
    while f"{year:04d}-{month:02d}" <= end[:7]:
        out.append(f"{year:04d}-{month:02d}")
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def sync(cache, start, end, get=download):
    """Warm the checksum-verified public matching library before a paid deep simulation.

    Reuses opening_reader, so the index, opening risk panel and every month pack keep the
    same bounds, digests, locks and regression guards as an actual run. Months absent from
    the public index are reported instead of being reconstructed locally.
    """
    wanted = months_between(start, end)
    reader = opening_reader(Path(cache), end, get)
    available = reader.index()
    packs, missing, fetched, reused = {}, [], 0, 0
    for key in wanted:
        if key not in available:
            missing.append(key)
            continue
        before = reader.stats["requests"]
        reader.month(key)
        packs[key] = available[key]["sha256"]
        if reader.stats["requests"] == before:
            reused += 1
        else:
            fetched += 1
    stats = reader.stats
    return {"through": stats["through"], "start": start, "end": end, "months": len(packs),
            "downloaded": fetched, "reused": reused, "missing": missing, "packs": packs,
            "riskHash": stats.get("riskHash"), "requests": stats["requests"],
            "bytes": sum(available[key]["bytes"] for key in packs)}


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["sync"])
    parser.add_argument("--cache", type=Path, default=ROOT / "runtime" / "research-factors" / "windows")
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    arguments = parser.parse_args()
    print(json.dumps(sync(arguments.cache, arguments.start, arguments.end), sort_keys=True))
