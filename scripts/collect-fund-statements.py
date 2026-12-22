"""Archive point-in-time, market-wide consolidated statement pages."""
import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

from fund_statements import EPS_KINDS, FINANCIAL_BALANCE_KINDS, QUARTER_TYPES, REPORT_TYPES, five_year_start

SOURCE="https://datacenter-web.eastmoney.com/api/data/v1/get"
F10_SOURCE="https://datacenter.eastmoney.com/securities/api/data/v1/get"
LOCAL=timezone(timedelta(hours=8))
FIELDS={
 "income":"PARENT_NETPROFIT,TOTAL_OPERATE_INCOME,OPERATE_COST",
 "balance":"TOTAL_ASSETS,TOTAL_EQUITY,TOTAL_LIABILITIES,CURRENT_RATIO,DEBT_ASSET_RATIO",
 "cashflow":"NETCASH_OPERATE,CONSTRUCT_LONG_ASSET",
}
COMMON="SECUCODE,REPORT_DATE,NOTICE_DATE,INDUSTRY_CODE,INDUSTRY_NAME,DATA_STATE,REPORT_TYPE_CODE"
DIVIDEND_FIELDS="SECUCODE,REPORT_DATE,PARENTNETPROFIT,DIVIDEND_IMPLE,DIVIDEND_PLAN"
VALUATION_FIELDS="SECUCODE,TRADE_DATE,CLOSE_PRICE,TOTAL_SHARES,TOTAL_MARKET_CAP,PE_TTM,PB_MRQ"
F10_COMMON="SECUCODE,REPORT_DATE,REPORT_TYPE,NOTICE_DATE,UPDATE_DATE,CURRENCY"
F10={"quality":("RPT_F10_FINANCE_MAINFINADATA","ROEJQ,PARENTNETPROFIT,ZCFZL"),
     "parent_balance":("RPT_F10_FINANCE_GBALANCE","TOTAL_PARENT_EQUITY,TOTAL_ASSETS,TOTAL_CURRENT_ASSETS,TOTAL_CURRENT_LIAB,TOTAL_NONCURRENT_LIAB"),
     "financing":("RPT_F10_FINANCE_GCASHFLOW","NETCASH_OPERATE,ACCEPT_INVEST_CASH,SUBSIDIARY_ACCEPT_INVEST,RECEIVE_LOAN_CASH,ISSUE_BOND,RECEIVE_OTHER_FINANCE,FINANCE_INFLOW_OTHER,FINANCE_INFLOW_BALANCE,TOTAL_FINANCE_INFLOW,TOTAL_FINANCE_OUTFLOW,NETCASH_FINANCE,FINANCE_NETCASH_OTHER,FINANCE_NETCASH_BALANCE")}
F10.update({kind:(f"RPT_F10_FINANCE_{prefix}INCOMEQC","BASIC_EPS,PARENT_NETPROFIT") for kind,prefix in zip(EPS_KINDS,"GBIS")})
F10.update({kind:(f"RPT_F10_FINANCE_{prefix}BALANCE","TOTAL_PARENT_EQUITY") for kind,prefix in zip(FINANCIAL_BALANCE_KINDS,"BIS")})
request_lock=threading.Lock()
last_request=0.0


def save(path,content):
    path.parent.mkdir(parents=True,exist_ok=True)
    with NamedTemporaryFile(dir=path.parent,delete=False) as stream:
        stream.write(content)
    try:
        os.link(stream.name,path)
    except FileExistsError:
        if path.read_bytes()!=content:
            raise
    finally:
        Path(stream.name).unlink(missing_ok=True)


def fetch(params,source=SOURCE):
    global last_request
    for attempt in range(3):
        try:
            with request_lock:
                time.sleep(max(0,.22-(time.monotonic()-last_request)))
                last_request=time.monotonic()
            request=Request(source+"?"+urlencode(params),headers={"User-Agent":"Mozilla/5.0"})
            with build_opener(ProxyHandler({})).open(request,timeout=15) as response:
                return json.load(response)
        except (URLError,TimeoutError) as exc:
            if attempt==2 or (isinstance(exc,HTTPError) and exc.code not in (429,500,502,503,504)):
                raise
            time.sleep(2**attempt)


def collect(kind,period,root,skip_empty=False,symbol=None):
    directory=root/kind/period/symbol if symbol else root/period/kind
    manifest=directory/"manifest.json"
    if manifest.exists():
        return json.loads(manifest.read_bytes())
    pages=[]
    source=SOURCE
    query={"pageSize":500,"source":"WEB","client":"WEB"}
    if kind=="dividend":
        query.update(reportName="RPT_F10_DIVIDEND_HISTOGRAM",columns=DIVIDEND_FIELDS,
                     sortColumns="SECUCODE",sortTypes="1",filter=f"(REPORT_DATE='{period}')")
    elif kind=="valuation":
        query.update(reportName="RPT_VALUEANALYSIS_DET",columns=VALUATION_FIELDS,
                     sortColumns="SECUCODE",sortTypes="1",filter=f"(TRADE_DATE='{period}')")
    elif kind in ("pe-history","dual-history"):
        start=five_year_start(date.fromisoformat(period)).isoformat()
        columns="SECUCODE,TRADE_DATE,PE_TTM"+(",PB_MRQ" if kind=="dual-history" else "")
        query.update(reportName="RPT_VALUEANALYSIS_DET",columns=columns,pageSize=1000,
                     sortColumns="TRADE_DATE",sortTypes="1",
                     filter=f"""(SECUCODE="{symbol}")(TRADE_DATE>='{start}')(TRADE_DATE<='{period}')""")
    elif kind in F10:
        source=F10_SOURCE
        table,fields=F10[kind]
        types=QUARTER_TYPES if kind in EPS_KINDS else REPORT_TYPES
        query.update(reportName=table,columns=F10_COMMON+","+fields,source="F10",client="PC",
                     sortColumns="SECUCODE,NOTICE_DATE,UPDATE_DATE",sortTypes="1,1,1",
                     filter=f"""(SECURITY_TYPE_CODE="058001001")(REPORT_DATE='{period}')(REPORT_TYPE="{types[period[5:]]}")""")
    else:
        query.update(reportName="RPT_DMSK_FN_"+kind.upper(),columns=COMMON+","+FIELDS[kind],
                     sortColumns="SECUCODE,NOTICE_DATE",sortTypes="1,1",
                     filter=f"""(SECURITY_TYPE_CODE in ("058001001","058001008"))(TRADE_MARKET_CODE!="069001017")(REPORT_DATE='{period}')""")
    expected=None
    processed=0
    total_pages=1
    for number in range(1,25):
        response=fetch(query|{"pageNumber":number},source)
        result=response.get("result")
        if skip_empty and number==1 and (response.get("code")==9201
                or response.get("success") and (result is None or result.get("count")==0)):
            return {"kind":kind,"period":period,"rows":0}
        if not response.get("success") or not result or not isinstance(result.get("data"),list):
            raise ValueError(f"{kind} {period} 第 {number} 页来源无有效结果")
        if expected is None:
            expected=int(result["count"])
            total_pages=int(result["pages"])
            if not 1<=total_pages<=24:
                raise ValueError("单个报告期分页超出预期")
        if expected!=int(result["count"]) or total_pages!=int(result["pages"]):
            raise ValueError("来源分页范围在采集过程中变化")
        content=json.dumps(response,ensure_ascii=False,separators=(",",":"),allow_nan=False).encode()
        digest=hashlib.sha256(content).hexdigest()
        name=f"page-{number:02d}-{digest[:10]}.json"
        save(directory/name,content)
        pages.append({"file":name,"sha256":digest})
        processed+=len(result["data"])
        if number==total_pages:
            break
    if processed!=expected:
        raise ValueError(f"{period} {kind} 行数不符")
    summary={"period":period,"kind":kind,"source":source,"capturedAt":datetime.now(LOCAL).isoformat(),
             "rows":processed,"pages":pages,"fields":query["columns"].split(",")}
    if symbol:
        summary.update(symbol=symbol,fromDate=start)
    save(manifest,json.dumps(summary,ensure_ascii=False,indent=2).encode())
    print(period,kind,symbol or "全部",processed,flush=True)
    return summary


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    dates=parser.add_mutually_exclusive_group(required=True)
    dates.add_argument("--period",type=date.fromisoformat,action="append")
    dates.add_argument("--trade-date",type=date.fromisoformat,action="append")
    dates.add_argument("--pe-date",type=date.fromisoformat)
    parser.add_argument("--symbols-file",type=Path)
    parser.add_argument("--with-pb",action="store_true")
    parser.add_argument("--kind",choices=(*FIELDS,*F10,"dividend"),action="append")
    parser.add_argument("--skip-empty",action="store_true")
    options=parser.parse_args()
    now=datetime.now(LOCAL)
    today=now.date()
    if bool(options.pe_date)!=bool(options.symbols_file):
        parser.error("历史市盈率须同时指定截止日期和证券清单")
    if options.with_pb and not options.pe_date:
        parser.error("双估值历史须指定历史估值截止日期")
    if options.pe_date:
        if options.pe_date>today or options.pe_date==today and now.hour<15 or options.kind or options.skip_empty:
            parser.error("历史市盈率只按已收盘交易日采集")
        symbols=list(dict.fromkeys(options.symbols_file.read_text(encoding="utf-8").split()))
        if not symbols or not all(re.fullmatch(r"\d{6}\.(SH|SZ)",symbol) for symbol in symbols):
            parser.error("证券清单只接受沪深证券代码，每行一个")
        history_kind="dual-history" if options.with_pb else "pe-history"
        tasks=[(history_kind,options.pe_date.isoformat(),symbol) for symbol in symbols]
    elif options.trade_date:
        if options.kind or options.skip_empty or any(d>today or d==today and now.hour<15 for d in options.trade_date):
            parser.error("估值按已结束交易日采集，无须指定报表类型")
        selected=options.trade_date
        kinds=("valuation",)
    else:
        selected=options.period
        kinds=options.kind or FIELDS
        if any(d>today or (d.month,d.day) not in {(3,31),(6,30),(9,30),(12,31)} for d in selected):
            parser.error("报告期必须是已经结束的季度")
        if "dividend" in kinds and any(d.month!=12 for d in selected):
            parser.error("年度分红合计只支持年报报告期")
    if not options.pe_date:
        periods=list(dict.fromkeys(d.isoformat() for d in selected))
        tasks=[(kind,period,None) for period in periods for kind in kinds]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        results=list(pool.map(lambda task:collect(task[0],task[1],options.output,options.skip_empty,task[2]),tasks))
    receipt={"rows":sum(row["rows"] for row in results),"tables":len(results),
             "completedAt":datetime.now(LOCAL).isoformat(),
             "scope":[{"kind":row["kind"],"period":row["period"],"rows":row["rows"]} for row in results]}
    print(json.dumps(receipt,ensure_ascii=False))


if __name__=="__main__":
    main()
