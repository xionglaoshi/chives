"""Point-in-time dividend prescreen from the archived public research table."""
import hashlib
import json
import math
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
from fund_conditions import fact, measure


def read_distribution_archive(root: Path, cutoff: datetime):
    for manifest in sorted(Path(root).glob("*/收集回执.json"),reverse=True):
        receipt=json.loads(manifest.read_text(encoding="utf-8"))
        received=datetime.fromisoformat(receipt["completedAt"])
        if received>cutoff or cutoff-received>timedelta(days=7):
            continue
        records=[]
        seen=set()
        for page in receipt["pages"]:
            name=Path(page["file"])
            if name.name!=str(name) or name.name in seen:
                raise ValueError("分红数据分页清单包含重复记录或非法文件名")
            seen.add(name.name)
            raw=(manifest.parent/name).read_bytes()
            if hashlib.sha256(raw).hexdigest()!=page["sha256"]:
                raise ValueError("分红数据分页 SHA-256 校验失败")
            records.extend(json.loads(raw)["result"]["data"])
        if len(records)!=receipt["expectedRows"]:
            raise ValueError("分红采集缺页")
        return receipt,records
    return None,[]


def dividend_screen(root,codes,closes,cutoff):
    receipt,records=read_distribution_archive(root,cutoff)
    if receipt is None:
        return {}
    cutoff_day=cutoff.date()
    cutoff_text=cutoff_day.isoformat()
    year_window=set(range(cutoff_day.year-5,cutoff_day.year))
    trailing=(cutoff_day-timedelta(days=365)).isoformat()
    codeset=set(codes)
    by_company=defaultdict(list)
    decisions=defaultdict(dict)
    for row in records:
        code=row.get("SECUCODE")
        notice=str(row.get("NOTICE_DATE") or "")[:10]
        ex=str(row.get("EX_DIVIDEND_DATE") or "")[:10]
        if code not in codeset or not (notice and notice<cutoff_text):
            continue
        progress=row.get("ASSIGN_PROGRESS")
        period=str(row.get("REPORT_DATE") or "")[:10]
        if period>=f"{cutoff_day.year-1}-12-31" and progress in ("实施分配","取消分配","股东大会否决"):
            latest, states=decisions[code].get(period,("",set()))
            if notice>=latest:
                decisions[code][period]=(notice,(states if latest==notice else set())|{progress})
        if progress=="实施分配" and ex and ex<=cutoff_text:
            by_company[code].append(row)
    results={}
    for code,price in zip(codes,closes):
        if not (np.isfinite(price) and price>0):
            continue
        source=by_company.get(code,[])
        fiscal_years=set()
        amounts={}
        comparable=True
        for row in source:
            ex=row["EX_DIVIDEND_DATE"][:10]
            if ex>trailing and any(row.get(key) for key in ("BONUS_RATIO","IT_RATIO")):
                comparable=False
            cash=row.get("PRETAX_BONUS_RMB")
            if type(cash) not in (int,float) or not math.isfinite(cash) or cash<=0:
                continue
            raw_year=str(row.get("REPORT_DATE") or "")[:4]
            if raw_year.isdigit():
                fiscal_years.add(int(raw_year))
            if ex>trailing:
                current=amounts.get(ex)
                if current is not None and current!=cash/10:
                    comparable=False
                amounts[ex]=cash/10
        dividend=float(sum(amounts.values())) if comparable else None
        company_decisions=decisions.get(code,{})
        latest=company_decisions[max(company_decisions)] if company_decisions else None
        cancelled=latest is not None and "实施分配" not in latest[1]
        results[code]={"cashYield":dividend/price if dividend is not None else None,
                       "dividendYears":len(fiscal_years&year_window),"dividendPerShare12m":dividend,
                       "cancelledAt":latest[0] if cancelled else None,"knownAt":receipt["completedAt"],
                       "source":receipt["source"],"scope":"历史分红预筛，现金流及盈利尚须核验"}
    return results


def dividend_flags(info, monthly, previous_yield, trace=None, *, entry_yield=.05):
    cash_yield=info["cashYield"]
    profit=info.get("latestAnnualProfit")
    coverage=info.get("cashFlowCoverage")
    watch=all((
        measure(trace,"观察","近五个完整报告年中的分红年数",info["dividendYears"],"gte",5),
        measure(trace,"观察","过去 12 个月股息率（比例）",cash_yield,"gte",.03),
    ))
    buy=all((
        watch,
        fact(trace,"买入","日历确认月末调仓",monthly),
        measure(trace,"买入","过去 12 个月股息率（比例）",cash_yield,"gte",entry_yield),
        measure(trace,"买入","三年经营现金流覆盖倍数",coverage,"gte",1),
        measure(trace,"买入","最近年报归母利润（元）",profit,"gt",0),
    ))
    two_low_months=monthly and cash_yield is not None and previous_yield is not None and max(cash_yield,previous_yield)<.025
    sell=any((
        measure(trace,"退出","年度分红降幅（比例）",info.get("annualDividendCut"),"gt",.3),
        measure(trace,"退出","最近年报归母利润（元）",profit,"lt",0),
        fact(trace,"退出","出现取消分红的已核对公告",info["cancelledAt"] is not None),
        fact(trace,"退出","连续两个月末股息率低于 2.5%",
             two_low_months if not monthly or cash_yield is not None and previous_yield is not None else None),
    ))
    return watch,buy,sell
