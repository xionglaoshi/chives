"""Archive the market-wide disclosure table used to research dividend strategies."""
import argparse
import hashlib
import json
import os
import re
import time
from datetime import date, datetime, timezone, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

SOURCE = "https://datacenter-web.eastmoney.com/api/data/v1/get"
LOCAL = timezone(timedelta(hours=8))
COLUMNS = ("SECUCODE,REPORT_DATE,PLAN_NOTICE_DATE,NOTICE_DATE,ASSIGN_PROGRESS,PRETAX_BONUS_RMB,"
           "BONUS_RATIO,IT_RATIO,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE,IMPL_PLAN_PROFILE,TOTAL_SHARES")


def commit(target, content):
    with NamedTemporaryFile(dir=target.parent, delete=False) as stream:
        stream.write(content)
    try:
        os.link(stream.name,target)
    finally:
        Path(stream.name).unlink(missing_ok=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-date",type=date.fromisoformat,required=True)
    parser.add_argument("--through",type=date.fromisoformat,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--code",help="隔离验证指定股票")
    parser.add_argument("--max-pages",type=int,default=80)
    args=parser.parse_args()
    started=datetime.now(LOCAL)
    if not args.from_date<=args.through<=started.date():
        parser.error("报告期范围必须有效且截止于当前日期")
    if args.code and not re.fullmatch(r"\d{6}",args.code):
        parser.error("证券代码应为六位数字")
    query={
        "sortColumns":"REPORT_DATE,SECUCODE,NOTICE_DATE","sortTypes":"-1,1,1","pageSize":"500",
        "reportName":"RPT_SHAREBONUS_DET","columns":COLUMNS,"source":"WEB","client":"WEB",
        "filter":f"(REPORT_DATE>='{args.from_date}')(REPORT_DATE<='{args.through}')"+(f'(SECURITY_CODE="{args.code}")' if args.code else ""),
    }
    opener = build_opener(ProxyHandler({}))
    rows=[]
    args.output.mkdir(parents=True,exist_ok=True)
    pages=[]
    expected=None
    last_page=1
    for p in range(1,args.max_pages+1):
        request=Request(SOURCE+"?"+urlencode(query|{"pageNumber":p}),headers={"User-Agent":"Mozilla/5.0"})
        with opener.open(request,timeout=18) as response:
            payload=json.load(response)
        result=payload.get("result")
        if not payload.get("success") or not result or not isinstance(result.get("data"),list):
            raise ValueError(f"第 {p} 页上游返回无效")
        if expected is None:
            expected=int(result["count"])
            last_page=int(result["pages"])
            if last_page>args.max_pages or last_page<1:
                raise ValueError(f"来源共 {last_page} 页，超出本次采集范围")
        if expected!=int(result["count"]) or last_page!=int(result["pages"]):
            raise ValueError("分页期间供应商范围变化，请重新采集")
        raw=json.dumps(payload,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode()
        digest=hashlib.sha256(raw).hexdigest()
        path=args.output/(f"page-{p:03d}-{digest[:10]}.json")
        commit(path,raw)
        pages.append({"file":path.name,"sha256":digest})
        rows.extend(result["data"])
        if p==last_page:
            break
        time.sleep(.35)
    if len(rows)!=expected:
        raise ValueError(f"分页数据缺失，实际 {len(rows)}，声明 {expected}")
    keys=set()
    implemented=[]
    for row in rows:
        key=(row.get("SECUCODE"),row.get("REPORT_DATE"),row.get("NOTICE_DATE"),row.get("EQUITY_RECORD_DATE"),row.get("EX_DIVIDEND_DATE"))
        if key in keys:
            raise ValueError("分页包含重复公司行动版本")
        keys.add(key)
        if row.get("ASSIGN_PROGRESS")=="实施分配" and all(row.get(k) for k in ("NOTICE_DATE","EQUITY_RECORD_DATE","EX_DIVIDEND_DATE")):
            implemented.append(row)
    metadata={
        "source":SOURCE,"query":query,"startedAt":started.isoformat(),"completedAt":datetime.now(LOCAL).isoformat(),
        "expectedRows":expected,"rows":len(rows),"implementedRows":len(implemented),
        "implementingSymbols":len({row["SECUCODE"] for row in implemented}),"pages":pages,
        "settlementPaymentDateAvailable":False,
    }
    commit(args.output/"收集回执.json",json.dumps(metadata,ensure_ascii=False,indent=2).encode())
    print(json.dumps({key:value for key,value in metadata.items() if key!="pages"},ensure_ascii=False))


if __name__=="__main__":
    main()
