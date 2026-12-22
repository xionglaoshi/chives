"""Cash-flow signals computed from dated consolidated statements and market values."""
from collections import defaultdict
from datetime import date

from fund_conditions import fact, measure
from fund_statements import finite, read_statement_table, valuation_evidence


def reporting_periods(day):
    ends = [date(year, month, end) for year in (day.year, day.year - 1)
            for month, end in ((12, 31), (9, 30), (6, 30), (3, 31))]
    targets = [end.isoformat() for end in ends if end < day][:4]
    annual = [f"{day.year - n}-12-31" for n in range(1, 5)]
    cash = set(annual + targets)
    for end in targets:
        past = int(end[:4]) - 1
        cash.update((f"{past}{end[4:]}", f"{past}-12-31"))
    return targets, annual, sorted(cash)


def cash_pair(tables, period, code):
    records, observed = tables[period]
    row = records.get(code, {})
    cfo, capex = row.get("NETCASH_OPERATE"), row.get("CONSTRUCT_LONG_ASSET")
    if finite(cfo) and finite(capex) and capex >= 0:
        return cfo, capex, observed, row["NOTICE_DATE"][:10]
    return None


def rolling_cash(tables, period, code):
    current = cash_pair(tables, period, code)
    if current is None or period.endswith("12-31"):
        return current
    last_year = int(period[:4]) - 1
    annual = cash_pair(tables, f"{last_year}-12-31", code)
    year_to_date = cash_pair(tables, f"{last_year}{period[4:]}", code)
    if annual is None or year_to_date is None:
        return None
    cfo = annual[0] + current[0] - year_to_date[0]
    capex = annual[1] + current[1] - year_to_date[1]
    if capex < 0:
        return None
    return cfo, capex, max(current[2], annual[2], year_to_date[2]), current[3]


def cashflow_evidence(root, prices, industries, eligible, cutoff, previous_day):
    targets, annual, cash_periods = reporting_periods(cutoff.date())
    values = valuation_evidence(root, cutoff.date().isoformat(), prices, cutoff)
    if not values:
        return {}
    cash = {p: read_statement_table(root, p, "cashflow", cutoff) for p in cash_periods}
    income = {p: read_statement_table(root, p, "income", cutoff) for p in annual}
    records = {}
    for code, valuation in values.items():
        industry = industries.get(code)
        if industry is None or industry in {"48", "49"}:
            continue
        # A missing companion period cannot make a newer disclosed report actionable.
        latest = next((i for i, p in enumerate(targets) if code in cash[p][0]), None)
        if latest is None:
            continue
        period = targets[latest]
        rolling = rolling_cash(cash, period, code)
        if rolling is None:
            continue
        cfo, capex, cash_known_at, notice = rolling
        previous_period = targets[latest + 1] if latest + 1 < len(targets) else None
        prior = rolling_cash(cash, previous_period, code) if previous_period else None
        first_annual = 0 if code in cash[annual[0]][0] or code in income[annual[0]][0] else 1
        years = annual[first_annual:first_annual + 3]
        annual_cash = [cash_pair(cash, p, code) for p in years]
        profits = [income[p][0].get(code, {}).get("PARENT_NETPROFIT") for p in years]
        score = (cfo - capex) / valuation["marketCap"]
        item = {"cfoTtm": cfo, "capexTtm": capex, "fcfTtm": cfo - capex, "fcfYield": score,
                "sector": industry, "marketCap": valuation["marketCap"], "cashflowPeriod": period,
                "noticeDate": notice, "knownAt": max(cash_known_at, valuation["knownAt"]),
                "freshReport": bool(previous_day and previous_day <= notice < cutoff.date().isoformat()),
                "previousFcfTtm": prior[0] - prior[1] if prior else None}
        if all(annual_cash) and all(map(finite, profits)):
            total_cfo = sum(row[0] for row in annual_cash)
            total_profit = sum(profits)
            item.update(positiveYears=sum(row[0] > row[1] for row in annual_cash), annualPeriods=years,
                        conversion=total_cfo / total_profit if total_profit > 0 else None,
                        cumulativeCfo=total_cfo, cumulativeProfit=total_profit,
                        knownAt=max(item["knownAt"], *[row[2] for row in annual_cash], *[income[p][1] for p in years]))
        records[code] = item

    peers = defaultdict(list)
    for code, row in records.items():
        if code in eligible:
            peers[row["sector"]].append(row)
    for group in peers.values():
        group.sort(key=lambda row: row["fcfYield"], reverse=True)
        ranks = {row["fcfYield"]: (i + 1) / len(group) for i, row in enumerate(group)}
        for row in group:
            row["sectorPct"] = ranks[row["fcfYield"]]
    return records


def cashflow_flags(row, monthly, previous_yield, trace=None, *, minimum_fcf_yield=.07):
    score = row["fcfYield"]
    watch=all((
        measure(trace,"观察","自由现金流为正的报告年数",row.get("positiveYears"),"gte",3),
        measure(trace,"观察","自由现金流收益率（比例）",score,"gte",.04),
    ))
    buy=all((
        watch,
        fact(trace,"买入","处于月末或有新财报",monthly or row["freshReport"]),
        measure(trace,"买入","自由现金流收益率（比例）",score,"gte",minimum_fcf_yield),
        measure(trace,"买入","行业内收益率排名分位",row.get("sectorPct"),"lte",.2),
        measure(trace,"买入","经营现金流与正利润比值",row.get("conversion"),"gt",1),
    ))
    prior = row["previousFcfTtm"]
    two_losses=measure(trace,"退出","最近两期滚动自由现金流较高值（元）",
                       max(row["fcfTtm"],prior) if prior is not None else None,"lt",0)
    two_low_months=fact(trace,"退出","连续两个月末自由现金流收益率低于 3%",
                        (max(score,previous_yield)<.03 if previous_yield is not None else None) if monthly else False)
    return watch, buy, two_losses or two_low_months
