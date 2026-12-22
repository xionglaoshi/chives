"""Quality screens using published annual ROE, cash conversion and relative prices."""
from collections import defaultdict
from datetime import datetime
import json
import math
from statistics import fmean

from fund_conditions import fact, measure
from fund_cashflow import reporting_periods
from fund_statements import archive_records, finite, five_year_start, read_statement_table


def pe_percentile(root, code, cutoff, sessions, current_pe):
    day = cutoff.date().isoformat()
    start = five_year_start(cutoff.date()).isoformat()
    manifest = root / "pe-history" / day / code / "manifest.json"
    if not manifest.is_file() or not finite(current_pe) or current_pe <= 0:
        return {}
    receipt = json.loads(manifest.read_bytes())
    if receipt.get("kind") != "pe-history" or receipt.get("symbol") != code or receipt.get("period") != day or receipt.get("fromDate") != start:
        raise ValueError(f"个股估值清单不匹配：{code} {day}")
    captured = datetime.fromisoformat(receipt["capturedAt"])
    if captured > cutoff:
        return {}
    dates = {session for session in sessions if start <= session < day}
    observed = {}
    for row in archive_records(manifest.parent,receipt):
        observed_day = str(row.get("TRADE_DATE") or "")[:10]
        if row.get("SECUCODE") != code or not (observed_day in dates or observed_day == day):
            continue
        pe = row.get("PE_TTM")
        if observed_day in observed and observed[observed_day] != pe:
            return {}
        observed[observed_day] = pe
    close_pe = observed.pop(day,None)
    if not finite(close_pe) or not math.isclose(close_pe,current_pe,rel_tol=1e-8,abs_tol=1e-8):
        return {}
    valid = [pe for pe in observed.values() if finite(pe)]
    positive = [pe for pe in valid if pe>0]
    detail = {"peTtm":current_pe, "peDays":len(positive), "peValidDays":len(valid),
              "peExpectedDays":len(dates), "peStart":start, "peKnownAt":receipt["capturedAt"]}
    if positive and len(valid) >= .9*len(dates):
        detail["pePct"]=sum(pe<=current_pe for pe in positive)/len(positive)
    return detail


def financial_periods(day):
    targets, _, _ = reporting_periods(day)
    annual = [f"{day.year - offset}-12-31" for offset in range(1, 7)]
    indicators = set(annual + targets)
    balances = set(targets)
    for period in targets:
        fiscal_year = int(period[:4]) - 1
        prior = f"{fiscal_year}{period[4:]}"
        balances.add(prior)
        indicators.update((prior, f"{fiscal_year}-12-31"))
    return targets, annual, sorted(indicators), sorted(balances)


def rolling_roe(indicators, balances, period, code):
    previous_year = int(period[:4]) - 1
    previous = f"{previous_year}{period[4:]}"
    current_profit = indicators[period][0].get(code, {}).get("PARENTNETPROFIT")
    current_equity = balances[period][0].get(code, {}).get("TOTAL_PARENT_EQUITY")
    previous_equity = balances[previous][0].get(code, {}).get("TOTAL_PARENT_EQUITY")
    if not all(map(finite, (current_profit, current_equity, previous_equity))) or min(current_equity, previous_equity) <= 0:
        return None
    if not period.endswith("12-31"):
        annual_profit = indicators[f"{previous_year}-12-31"][0].get(code, {}).get("PARENTNETPROFIT")
        prior_ytd = indicators[previous][0].get(code, {}).get("PARENTNETPROFIT")
        if not finite(annual_profit) or not finite(prior_ytd):
            return None
        current_profit += annual_profit - prior_ytd
    return current_profit / fmean((current_equity, previous_equity))


def quality_evidence(root, industries, eligible, cutoff):
    targets, annual, all_indicators, all_balances = financial_periods(cutoff.date())
    indicators = {period: read_statement_table(root, period, "quality", cutoff) for period in all_indicators}
    if not any(indicators[period][0] for period in annual):
        return {}
    balances = {period: read_statement_table(root, period, "parent_balance", cutoff) for period in all_balances}
    cash = {period: read_statement_table(root, period, "cashflow", cutoff) for period in annual}
    results, peers = {}, defaultdict(list)
    for code, sector in industries.items():
        if sector in {"48", "49"}:
            continue
        latest = next((i for i, period in enumerate(targets) if code in indicators[period][0]), None)
        if latest is None:
            continue
        period = targets[latest]
        current = indicators[period][0][code]
        debt = current.get("ZCFZL")
        annual_index = 0 if code in indicators[annual[0]][0] else 1
        years = annual[annual_index:annual_index + 5]
        rows = [indicators[year][0].get(code, {}) for year in years]
        profits = [row.get("PARENTNETPROFIT") for row in rows]
        rates = [row.get("ROEJQ") for row in rows]
        latest_roe = rolling_roe(indicators, balances, period, code)
        prior_roe = rolling_roe(indicators, balances, targets[latest+1], code) if latest+1 < len(targets) else None
        indicator_date=max((observed for records,observed in indicators.values() if code in records),key=datetime.fromisoformat)
        row = {"sector": sector, "debtRatio": debt/100 if finite(debt) and debt >= 0 else None,
               "qualityPeriod": period, "knownAt": indicator_date, "rollingRoe": latest_roe,
               "previousRollingRoe": prior_roe, "latestAnnualProfit": profits[0] if finite(profits[0]) else None}
        balance_dates = [balances[balance_period][1]
                         for roe_period,roe in zip(targets[latest:latest+2],(latest_roe,prior_roe)) if roe is not None
                         for balance_period in (roe_period,f"{int(roe_period[:4])-1}{roe_period[4:]}")]
        if balance_dates:
            row["balanceKnownAt"]=max(balance_dates,key=datetime.fromisoformat)
        if all(map(finite, profits)) and all(map(finite, rates)):
            row.update(profitableYears=sum(profit > 0 for profit in profits), annualPeriods=years,
                       annualRoe=[rate/100 for rate in rates], roeMean=fmean(rates)/100, roeMin=min(rates)/100,
                       knownAt=max(row["knownAt"], *[indicators[year][1] for year in years]))
            flows = [cash[year][0].get(code, {}).get("NETCASH_OPERATE") for year in years]
            if all(map(finite, flows)):
                row.update(cashConversion=sum(flows)/sum(profits) if sum(profits)>0 else None,
                           knownAt=max(row["knownAt"], *[cash[year][1] for year in years]))
        if code in eligible and row["debtRatio"] is not None:
            peers[sector].append(row)
        results[code] = row
    for group in peers.values():
        group.sort(key=lambda row: row["debtRatio"])
        ranks = {row["debtRatio"]: (i + 1) / len(group) for i, row in enumerate(group)}
        for row in group:
            row["debtPct"] = ranks[row["debtRatio"]]
    return results


def quality_flags(row, monthly, pe_pct, trace=None, *, maximum_pe_percentile=.4):
    watch=all((
        measure(trace,"观察","最近五个年度中实现盈利的年数",row.get("profitableYears"),"eq",5),
        measure(trace,"观察","五年平均加权 ROE（比例）",row.get("roeMean"),"gte",.15),
        measure(trace,"观察","五年最低加权 ROE（比例）",row.get("roeMin"),"gte",.10),
    ))
    financially_qualified=all((
        watch,
        measure(trace,"买入","五年经营现金流与归母利润比值",row.get("cashConversion"),"gte",1),
        measure(trace,"买入","资产负债率的行业分位",row.get("debtPct"),"lt",.7),
    ))
    buy=all((
        financially_qualified,
        fact(trace,"买入","日历确认月末调仓",monthly),
        measure(trace,"买入","自身 PE-TTM 历史分位",pe_pct,"lte",maximum_pe_percentile),
    ))
    actual, prior, profit = row["rollingRoe"], row["previousRollingRoe"], row["latestAnnualProfit"]
    sell=any((
        measure(trace,"退出","最近年报归母利润（元）",profit,"lt",0),
        measure(trace,"退出","最近两期滚动 ROE 较高值（比例）",max(actual,prior) if actual is not None and prior is not None else None,"lt",.10),
    ))
    return watch, financially_qualified, buy, sell
