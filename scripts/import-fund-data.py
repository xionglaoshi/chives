"""Validate and atomically install a sourced point-in-time strategy input bundle."""
import argparse
import hashlib
import json
import math
import os
import re
import sqlite3
from datetime import date, datetime, time, timezone, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile

FIELDS = {
    "dividend": "yield years coverage profit cut cancelled belowYieldMonths",
    "quality": "profitableYears roeMean roeMin conversion debtPct pePct consecutiveWeakRoe loss",
    "fscore": "positiveRoa positiveCfo roaImproved cfoExceedsProfit leverageReduced liquidityImproved noEquityIssuance marginImproved turnoverImproved book pbSectorPct freshReport",
    "earnings": "priorChanges eps lastYearEps freshReport announcementRank",
    "sector": "sector20Rank sector60Rank sectorBreadthRank sectorPct breadth stockPct",
    "cashflow": "cfoTtm capexTtm marketCap positiveYears freshReport sectorPct conversion negativePeriods belowYieldMonths",
    "value": "pePct pbPct profitableYears book annualCfo profitChange loss",
}
BOOL_FIELDS = set(("cancelled loss freshReport positiveRoa positiveCfo roaImproved cfoExceedsProfit leverageReduced "
                   "liquidityImproved noEquityIssuance marginImproved turnoverImproved").split())
CHINA = timezone(timedelta(hours=8))


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def checked(payload, active_symbols):
    day = date.fromisoformat(payload["day"])
    as_of = datetime.fromisoformat(payload["asOf"])
    if as_of.tzinfo is None or as_of.astimezone(CHINA).date() != day:
        raise ValueError("评估时点必须带时区，且对应指定中国交易日")
    if as_of.astimezone(CHINA).time() < time(15) or as_of > datetime.now(timezone.utc):
        raise ValueError("收盘快照的时点不得早于收盘或晚于现在")
    snapshot = {"_meta": {"version": 1, "asOf": as_of.astimezone(CHINA).isoformat()}}
    for strategy, domain in payload["strategies"].items():
        fields = FIELDS[strategy].split()
        symbols = set(domain["universe"])
        if not symbols or symbols-active_symbols:
            raise ValueError(f"{strategy} 缺少交易日股票范围或含无效证券")
        rows = domain["rows"]
        if set(rows)-symbols:
            raise ValueError(f"{strategy} 含有范围外证券")
        result = {}
        for code,row in rows.items():
            if not re.fullmatch(r"\d{6}\.(SH|SZ)", code) or not str(row.get("source") or "").strip():
                raise ValueError(f"{strategy} {code} 缺少可追溯数据来源")
            available = datetime.fromisoformat(row["knownAt"])
            if available.tzinfo is None or available>as_of:
                raise ValueError(f"{strategy} {code} 不满足数据可用时点")
            if not row.get("revision"):
                raise ValueError(f"{strategy} {code} 缺少来源版本")
            for field in fields:
                v = row[field]
                if field == "priorChanges":
                    valid = isinstance(v,list) and len(v)==8 and all(finite(n) for n in v)
                elif field in BOOL_FIELDS:
                    valid = type(v) is bool
                else:
                    valid = finite(v)
                if not valid:
                    raise ValueError(f"{strategy} {code} 缺少有效字段 {field}")
            result[code] = {**row,"knownAt":available.astimezone(CHINA).isoformat()}
        snapshot[strategy] = {"expected":len(symbols),"rows":result}
    return snapshot


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input",type=Path)
    parser.add_argument("--db",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--dry-run",action="store_true")
    opts=parser.parse_args()
    raw=opts.input.read_bytes()
    payload=json.loads(raw)
    with sqlite3.connect(opts.db.resolve().as_uri()+"?mode=ro",uri=True) as db:
        active={code for (code,) in db.execute("SELECT code FROM bars WHERE date=? AND volume>0",(payload["day"],))}
    snapshot=checked(payload,active)
    snapshot["_meta"]["sourceHash"]=hashlib.sha256(raw).hexdigest()
    print(json.dumps({key:{"expected":val["expected"],"accepted":len(val["rows"])}
                      for key,val in snapshot.items() if key!="_meta"},ensure_ascii=False))
    if opts.dry_run:
        return
    output=opts.output.resolve()
    output.mkdir(parents=True,exist_ok=True)
    path=output/(payload["day"]+".json")
    if path.exists() and path.read_bytes():
        previous=json.loads(path.read_text(encoding="utf-8"))
        old_meta = previous["_meta"]
        if old_meta["sourceHash"] == snapshot["_meta"]["sourceHash"]:
            return
        # Keep decision inputs immutable. Provider revisions need a new approved bundle,
        # identified separately from the file read by the active strategy plan.
        raise FileExistsError(f"{path} 已安装，请保留原决策快照并另行审核数据修订")
    with NamedTemporaryFile("w",dir=output,encoding="utf-8",delete=False) as stream:
        json.dump(snapshot,stream,ensure_ascii=False,allow_nan=False,separators=(",",":"))
    try:
        os.link(stream.name,path)
    finally:
        Path(stream.name).unlink(missing_ok=True)


if __name__=="__main__":
    main()
