"""Value restoration rules using point-in-time consolidated reports and dual valuation history."""
import json
import math
from datetime import date, datetime, timedelta

from fund_conditions import fact, measure
from fund_cashflow import reporting_periods
from fund_statements import FINANCIAL_BALANCE_KINDS, archive_records, finite, five_year_start, read_statement_table


def previous_year(period):
    return f"{int(period[:4])-1}{period[4:]}"


def value_periods(day):
    targets, annual, _ = reporting_periods(day)
    income_periods = set(annual)
    for period in targets:
        previous = previous_year(period)
        older = previous_year(previous)
        income_periods.update((period, previous, older, previous[:4]+"-12-31", older[:4]+"-12-31"))
    return targets, annual, sorted(income_periods)


def rolling_profit(tables, period, code):
    def profit(report_period):
        return tables[report_period][0].get(code,{}).get("PARENT_NETPROFIT")

    current = profit(period)
    if not finite(current):
        return None
    if period.endswith("-12-31"):
        return current
    prior = previous_year(period)
    interim, annual = profit(prior), profit(prior[:4]+"-12-31")
    if finite(interim) and finite(annual):
        return current + annual - interim


def value_financials(root, listing, cutoff):
    targets, annual, periods = value_periods(cutoff.date())
    income = {period:read_statement_table(root,period,"income",cutoff) for period in periods}
    cash = {period:read_statement_table(root,period,"cashflow",cutoff) for period in annual}
    books = {period:[read_statement_table(root,period,kind,cutoff) for kind in ("parent_balance",*FINANCIAL_BALANCE_KINDS)]
             for period in targets}
    evidence = {}
    for code, listed in listing.items():
        period = next((end for end in targets if code in income[end][0]),None)
        if period is None:
            continue
        candidates = [(rows[code].get("TOTAL_PARENT_EQUITY"),observed)
                      for rows,observed in books[period] if code in rows and finite(rows[code].get("TOTAL_PARENT_EQUITY"))]
        book = candidates[0][0] if candidates and len({value for value,_ in candidates})==1 else None
        index = 0 if code in income[annual[0]][0] else 1
        years = annual[index:index+3]
        annual_profits = [income[end][0].get(code,{}).get("PARENT_NETPROFIT") for end in years]
        current, previous = (rolling_profit(income,end,code) for end in (period,previous_year(period)))
        report_year = years[0]
        annual_flow = cash[report_year][0].get(code,{}).get("NETCASH_OPERATE")
        change = (current-previous)/abs(previous) if current is not None and previous not in (None,0) else None
        profits = sum(value > 0 for value in annual_profits) if all(map(finite,annual_profits)) else None
        known = [when for rows, when in income.values() if code in rows]
        known.extend(when for _,when in candidates)
        if code in cash[report_year][0]:
            known.append(cash[report_year][1])
        evidence[code] = dict(valuePeriod=period,valueAnnualPeriod=report_year,valueProfitableYears=profits,
            valueAnnualProfit=annual_profits[0],valueAnnualFlow=annual_flow,valueBook=book,
            valueTtmProfit=current,valuePriorTtmProfit=previous,valueProfitChange=change,
            knownAt=max(known),valueHasFiveYears=bool(listed and listed<=five_year_start(cutoff.date()).isoformat()))
    return evidence


def value_flags(financials, valuation, month_end, above_ma, trace=None, *, maximum_valuation_percentile=.1):
    years, book, flow = (financials[k] for k in ("valueProfitableYears","valueBook","valueAnnualFlow"))
    annual, change = (financials[k] for k in ("valueAnnualProfit","valueProfitChange"))
    pe, pb = valuation.get("pePct"), valuation.get("pbPct")
    watch=all((
        measure(trace,"观察","最近三个年度中实现盈利的年数",years,"eq",3),
        measure(trace,"观察","最近归母净资产（元）",book,"gt",0),
        measure(trace,"观察","最近年报经营现金净流量（元）",flow,"gt",0),
        measure(trace,"观察","自身五年 PE-TTM 分位",pe,"lte",.2),
        measure(trace,"观察","自身五年 PB-MRQ 分位",pb,"lte",.2),
    ))
    threshold=all((
        watch,
        measure(trace,"买入","自身五年 PE-TTM 分位",pe,"lte",maximum_valuation_percentile),
        measure(trace,"买入","自身五年 PB-MRQ 分位",pb,"lte",maximum_valuation_percentile),
        measure(trace,"买入","滚动归母净利润同比（比例）",change,"gte",-.2),
        fact(trace,"买入","连续三日收盘站上 MA20",above_ma),
    ))
    rebalance=fact(trace,"买入","日历确认月末调仓",month_end)
    failed=any((
        measure(trace,"退出","最近年报归母利润（元）",annual,"lt",0),
        measure(trace,"退出","最近归母净资产（元）",book,"lt",0),
        measure(trace,"退出","滚动归母净利润同比（比例）",change,"lt",-.4),
    ))
    restored=min(pe,pb) if pe is not None and pb is not None else None
    repaired=restored is not None and restored>=.5
    exit_repaired=fact(trace,"退出","月末 PE 与 PB 均修复至五年中位及以上",repaired if month_end and restored is not None else None if month_end else False)
    return watch, rebalance and threshold and not failed, failed or exit_repaired, threshold, repaired, failed


def dual_percentiles(root, code, cutoff, sessions, current, supplemental):
    day = cutoff.date().isoformat()
    start = five_year_start(cutoff.date()).isoformat()
    today_values = (current.get("peTtm"),current.get("pb"))
    if not all(finite(value) and value > 0 for value in today_values):
        return {}
    history = root/"dual-history"
    oldest = cutoff.date()-timedelta(days=10)
    versions = sorted((path for path in history.glob(f"*/{code}/manifest.json")
                       if oldest.isoformat() <= path.parent.parent.name <= day),reverse=True)
    dates = {session for session in sessions if start <= session < day}
    for path in versions:
        receipt = json.loads(path.read_bytes())
        through = path.parent.parent.name
        if (receipt.get("kind")!="dual-history" or receipt.get("symbol")!=code or receipt.get("period")!=through
                or receipt.get("fromDate")!=five_year_start(date.fromisoformat(through)).isoformat()):
            raise ValueError(f"捡漏王估值清单不匹配：{code} {through}")
        if datetime.fromisoformat(receipt["capturedAt"])>cutoff:
            continue
        history_rows = {}
        for row in archive_records(path.parent,receipt):
            trading_day = str(row.get("TRADE_DATE") or "")[:10]
            if row.get("SECUCODE")!=code or not (trading_day in dates or trading_day==day):
                continue
            values = (row.get("PE_TTM"),row.get("PB_MRQ"))
            if trading_day in history_rows and history_rows[trading_day]!=values:
                return {}
            history_rows[trading_day] = values
        if through == day:
            close=history_rows.pop(day,(None,None))
            if not all(finite(x) and math.isclose(x,y,abs_tol=1e-8,rel_tol=1e-8) for x,y in zip(close,today_values)):
                return {}
        else:
            missing={session for session in dates if session>through}
            if not missing.issubset(supplemental):
                continue
            history_rows.update({session:supplemental[session] for session in missing})
        usable = [tuple(x) for x in history_rows.values() if all(map(finite,x))]
        result = dict(peTtm=today_values[0],pbMrq=today_values[1],valuationExpectedDays=len(dates),
                      valuationVerifiedDays=len(usable),valuationHistoryThrough=through,valuationKnownAt=receipt["capturedAt"])
        for axis, today_value, key in zip((0,1),today_values,("pePct","pbPct")):
            positive = [values[axis] for values in usable if values[axis]>0]
            if positive and dates and len(usable)>=.9*len(dates):
                result[key]=sum(x<=today_value for x in positive)/len(positive)
        return result
    return {}
