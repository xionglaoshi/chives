"""Collect sourced inputs for 捡漏王 from the existing Chives Data Station."""
import argparse
import hashlib
import json
import math
import os
import sqlite3
import statistics
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from cn_daily_store.db import names_on
from cn_daily_store.limits import is_delisting_name, is_st_name
from cn_daily_store.listing_history import prepare_listed_securities

LOCAL = timezone(timedelta(hours=8))
STATEMENTS = {"income": 24, "balance": 10, "cashflow": 20}


def number(row, key):
    value = row.get(key)
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("缺少 "+key)
    return value


def trading_universe(path, day):
    """Use the same eligibility used by the shared scanner, including historical names."""
    with sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True) as db:
        day_end = datetime.combine(date.fromisoformat(day),time.max,tzinfo=LOCAL)
        as_of = min(day_end,datetime.now(LOCAL))
        names = names_on(db, day, as_of=as_of)
        prepare_listed_securities(db, day, as_of=as_of)
        current = db.execute("""
          SELECT b.code
          FROM bars b JOIN listed_securities s USING(code)
          WHERE b.date=? AND b.volume>0 AND b.adj_factor>0
        """,(day,)).fetchall()
        sessions = [d for (d,) in db.execute("SELECT date FROM calendar WHERE date<=? ORDER BY date DESC LIMIT 336",(day,))]
        if not sessions:
            return []
        amounts={}
        for code,amount in db.execute("""
          SELECT code,amount FROM bars JOIN listed_securities USING(code)
          WHERE date BETWEEN ? AND ? AND date>=list_date AND volume>0 AND adj_factor>0 ORDER BY code,date DESC
        """,(sessions[-1],day)):
            amounts.setdefault(code,[]).append(amount)
    return [code for (code,) in current if code in names and not is_st_name(names[code]) and not is_delisting_name(names[code])
            and len(amounts.get(code,()))>=60
            and all(value is not None for value in amounts[code][:20])
            and statistics.median(amounts[code][:20])>=50_000_000]


def fetch(gateway, tool, body):
    request=Request(gateway+"/v1/call",json.dumps({"tool":tool,"args":body}).encode(),
                    {"content-type":"application/json"})
    with urlopen(request,timeout=20) as response:
        result=json.load(response)
    if result.get("status") not in ("ok","partial") or result.get("stale") or not result.get("data"):
        raise ValueError(result.get("message") or tool+" 数据不可用或过期")
    as_of=datetime.fromisoformat(result["as_of"])
    if as_of.tzinfo is None or as_of>datetime.now(timezone.utc):
        raise ValueError("网关数据时间不合格")
    return result


def released_reports(payload, through):
    """An announcement with date only becomes usable from the next local day."""
    seen={}
    for row in payload["data"]["periods"]:
        announcement=row.get("announce_date")
        if not announcement:
            continue
        period=date.fromisoformat(row["report_date"])
        disclosed=date.fromisoformat(announcement)
        if not period<=disclosed<through:
            continue
        if row.get("currency") not in ("CNY","人民币","人民币元"):
            continue
        old=seen.get(period)
        if old is not None:
            raise ValueError("报告期有多版本，源接口须提供可判定的修订顺序")
        seen[period]=row
    return seen


def derive(day, code, records, observed_at):
    for label,payload in records.items():
        if payload["data"]["code"]!=code:
            raise ValueError(label+" 证券代码不符")
    valuation=records["valuation"]["data"]
    stats=valuation["percentile"]
    latest=valuation["current"]
    if latest["date"]!=day.isoformat() or number(latest,"pe_ttm")<=0 or number(latest,"pb_mrq")<=0:
        raise ValueError("同日正值 PE/PB 缺失")
    coverage=number(stats,"samples")
    if number(stats,"window_years")!=5 or coverage<900:
        raise ValueError("五年估值有效样本不足")
    if date.fromisoformat(valuation["series"][0]["date"])>day-timedelta(days=365*5-62):
        raise ValueError("历史估值时间跨度不足")
    pe,pb=number(stats,"pe_ttm_pctile")/100,number(stats,"pb_mrq_pctile")/100
    if not (0<=pe<=1 and 0<=pb<=1):
        raise ValueError("估值分位范围错误")
    income=released_reports(records["income"],day)
    balance=released_reports(records["balance"],day)
    cfo=released_reports(records["cashflow"],day)
    last=sorted(income)[-1]
    last_year=last.replace(year=last.year-1)
    annual_periods=sorted(d for d in income if d.month==12 and d.day==31)[-3:]
    if len(annual_periods)!=3 or any(b.year-a.year!=1 for a,b in zip(annual_periods,annual_periods[1:])):
        raise ValueError("连续三份年报不足")
    prior=number(income[last_year],"net_profit_parent_yuan")
    if prior<=0:
        raise ValueError("同期利润不为正，增速不可用")
    book=number(balance[max(balance)],"parent_equity_yuan")
    digest=hashlib.sha256(json.dumps(records,sort_keys=True,allow_nan=False).encode()).hexdigest()
    return {
        "source": "Chives数据站 company_financials / company_valuation",
        "revision": digest, "knownAt": observed_at.isoformat(),
        "pePct":pe, "pbPct":pb,
        "profitableYears":sum(number(income[d],"net_profit_parent_yuan")>0 for d in annual_periods),
        "book": book, "annualCfo": number(cfo[annual_periods[-1]],"operating_cash_flow_yuan"),
        "profitChange":number(income[last],"net_profit_parent_yuan")/prior-1,
        "loss":number(income[annual_periods[-1]],"net_profit_parent_yuan")<0,
        "reportPeriod":last.isoformat(), "reportAnnounced":income[last]["announce_date"],
    }


def save(path,payload):
    path.parent.mkdir(parents=True,exist_ok=True)
    with NamedTemporaryFile("w",dir=path.parent,encoding="utf-8",delete=False) as stream:
        json.dump(payload,stream,ensure_ascii=False,allow_nan=False,indent=2)
    os.replace(stream.name,path)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--evidence",type=Path,required=True)
    p.add_argument("--gateway",default="http://127.0.0.1:18972")
    p.add_argument("--code",action="append")
    p.add_argument("--limit",type=int,default=5)
    args=p.parse_args()
    gateway=urlsplit(args.gateway)
    if gateway.hostname not in ("127.0.0.1","localhost","::1") or gateway.scheme not in ("http","https"):
        p.error("采集程序只访问本机 Chives 数据站")
    clock=datetime.now(LOCAL)
    day=clock.date()
    if clock.time()<time(15):
        p.error("同日采集须在收盘后进行")
    universe=trading_universe(args.db,day.isoformat())
    if not universe:
        p.error("当天日线股票范围为空")
    bundle=json.loads(args.output.read_text(encoding="utf-8")) if args.output.is_file() else {
        "day":day.isoformat(),"strategies":{"value":{"universe":universe,"rows":{}}},
    }
    if bundle["day"]!=day.isoformat() or set(bundle["strategies"]["value"]["universe"])!=set(universe):
        p.error("本次证券范围与已有采集不一致")
    rows=bundle["strategies"]["value"]["rows"]
    selected=args.code or [code for code in universe if code not in rows][:max(0,args.limit)]
    if set(selected)-set(universe):
        p.error("证券不在当日策略股票范围")
    for code in selected:
        if code in rows:
            continue
        try:
            records={
                label:fetch(args.gateway,"company_financials",{"code":code,"statement":label,"periods":periods})
                for label,periods in STATEMENTS.items()
            }
            records["valuation"]=fetch(args.gateway,"company_valuation",{"code":code,"scope":"stock","years":5})
            observed=datetime.now(LOCAL)
            if observed.date()!=day:
                raise ValueError("采集跨过自然日，留待下一交易日")
            result=derive(day,code,records,observed)
            save(args.evidence/(day.isoformat()+"-"+code+"-"+result["revision"][:12]+".json"),records)
            rows[code]=result
            bundle["asOf"]=observed.isoformat()
            save(args.output,bundle)
            print(code,"已归档",flush=True)
        except (ValueError,KeyError,IndexError,URLError,TimeoutError) as exc:
            print(code,str(exc),file=sys.stderr,flush=True)
    print(json.dumps({"day": day.isoformat(),"universe":len(universe),"collected":len(rows)},ensure_ascii=False))


if __name__=="__main__":
    main()
