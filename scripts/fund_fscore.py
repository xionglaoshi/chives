"""Piotroski F-Score with rolling statements and reconciled financing proceeds."""
from collections import defaultdict
from datetime import datetime
import math

from fund_conditions import fact, measure
from fund_cashflow import reporting_periods
from fund_statements import finite, read_statement_table, valuation_evidence


def prior_year(period):
    return f"{int(period[:4])-1}{period[4:]}"


def fscore_periods(day):
    targets, _, _ = reporting_periods(day)
    years = set(targets)
    balances = set(targets)
    financing = set(targets)
    for end in targets:
        previous = prior_year(end)
        baseline = f"{int(end[:4])-1}-12-31"
        balances.update((previous,prior_year(previous)))
        financing.update((previous,baseline))
        years.update((previous,prior_year(previous),baseline,prior_year(baseline)))
    return targets, sorted(years), sorted(balances), sorted(financing)


def ledger_amount(row, field):
    amount = row.get(field)
    return amount if finite(amount) else None


def parent_equity_proceeds(row):
    """Use attributed cash raised rather than a change in the number of shares."""
    if not row:
        return None
    gross = ledger_amount(row,"ACCEPT_INVEST_CASH")
    minority = ledger_amount(row,"SUBSIDIARY_ACCEPT_INVEST")
    if gross is None:
        incoming = ledger_amount(row,"TOTAL_FINANCE_INFLOW")
        if incoming is None:
            outgoing = ledger_amount(row,"TOTAL_FINANCE_OUTFLOW")
            net = ledger_amount(row,"NETCASH_FINANCE")
            if outgoing is None or net is None:
                return None
            incoming = outgoing+net-(ledger_amount(row,"FINANCE_NETCASH_OTHER") or 0)-(ledger_amount(row,"FINANCE_NETCASH_BALANCE") or 0)
        other = sum(ledger_amount(row,key) or 0 for key in ("RECEIVE_LOAN_CASH","ISSUE_BOND","RECEIVE_OTHER_FINANCE",
                                                            "FINANCE_INFLOW_OTHER","FINANCE_INFLOW_BALANCE"))
        if not math.isclose(incoming,other,rel_tol=1e-8,abs_tol=1):
            return None
        gross = 0
    parent = gross-(minority or 0)
    return max(0,parent) if parent >= -.01 else None


def rolling_value(rows, period, code, read):
    current = read(rows[period][0].get(code,{}))
    if current is None or period.endswith("12-31"):
        return current
    annual = f"{int(period[:4])-1}-12-31"
    annual_value = read(rows[annual][0].get(code,{}))
    same_period = read(rows[prior_year(period)][0].get(code,{}))
    return None if annual_value is None or same_period is None else annual_value+current-same_period


def score_items(income, balances, financing, period, code):
    prior = prior_year(period)
    older = prior_year(prior)
    end, previous, initial = (balances[p][0].get(code,{}) for p in (period,prior,older))
    assets, beginning_assets, previous_assets = (ledger_amount(row,"TOTAL_ASSETS") for row in (end,previous,initial))
    long_debt, prior_debt = (ledger_amount(row,"TOTAL_NONCURRENT_LIAB") for row in (end,previous))
    current_assets, prior_current_assets = (ledger_amount(row,"TOTAL_CURRENT_ASSETS") for row in (end,previous))
    current_liabilities, prior_current_liabilities = (ledger_amount(row,"TOTAL_CURRENT_LIAB") for row in (end,previous))
    profit, prior_profit, sales, prior_sales, cost, prior_cost = (
        rolling_value(income,p,code,lambda row: ledger_amount(row,key))
        for key in ("PARENT_NETPROFIT","TOTAL_OPERATE_INCOME","OPERATE_COST") for p in (period,prior))
    cfo = rolling_value(financing,period,code,lambda row: ledger_amount(row,"NETCASH_OPERATE"))
    proceeds = rolling_value(financing,period,code,parent_equity_proceeds)
    roa = profit/beginning_assets if profit is not None and beginning_assets and beginning_assets>0 else None
    previous_roa = prior_profit/previous_assets if prior_profit is not None and previous_assets and previous_assets>0 else None
    checks = {
        "positiveRoa": roa>0 if roa is not None else None,
        "positiveCfo": cfo>0 if cfo is not None else None,
        "roaImproved": roa>previous_roa if roa is not None and previous_roa is not None else None,
        "cfoExceedsProfit": cfo>profit if cfo is not None and profit is not None else None,
        "leverageReduced": long_debt/assets<prior_debt/beginning_assets if all(x is not None for x in (long_debt,prior_debt))
                           and assets and assets>0 and beginning_assets and beginning_assets>0 else None,
        "liquidityImproved": current_assets/current_liabilities>prior_current_assets/prior_current_liabilities
                             if current_assets is not None and prior_current_assets is not None and current_liabilities
                             and current_liabilities>0 and prior_current_liabilities and prior_current_liabilities>0 else None,
        "noEquityIssuance": proceeds<=.01 if proceeds is not None and proceeds>=-.01 else None,
        "marginImproved": cost/sales<prior_cost/prior_sales if cost is not None and prior_cost is not None
                          and sales and sales>0 and prior_sales and prior_sales>0 else None,
        "turnoverImproved": sales/beginning_assets>prior_sales/previous_assets
                            if sales is not None and prior_sales is not None and beginning_assets and beginning_assets>0
                            and previous_assets and previous_assets>0 else None,
    }
    return checks, {"roa":roa,"priorRoa":previous_roa,"cfoTtm":cfo,"profitTtm":profit,
                    "parentFinancingTtm":proceeds,"netAssets":ledger_amount(end,"TOTAL_PARENT_EQUITY")}


def fscore_evidence(root, prices, industries, eligible, cutoff, previous_day):
    targets, profit_periods, balance_periods, finance_periods = fscore_periods(cutoff.date())
    financing = {p:read_statement_table(root,p,"financing",cutoff) for p in finance_periods}
    if not any(rows for rows,_ in financing.values()):
        return {}
    income = {p:read_statement_table(root,p,"income",cutoff) for p in profit_periods}
    balances = {p:read_statement_table(root,p,"parent_balance",cutoff) for p in balance_periods}
    values = valuation_evidence(root,cutoff.date().isoformat(),prices,cutoff)
    results, peers = {}, defaultdict(list)
    previous_versions = {}
    day = cutoff.date().isoformat()
    for code, industry in industries.items():
        if industry in {"48","49"}:
            continue
        latest = next((i for i,p in enumerate(targets) if code in income[p][0]), None)
        if latest is None:
            continue
        period = targets[latest]
        checks, metrics = score_items(income,balances,financing,period,code)
        score = sum(checks.values()) if None not in checks.values() else None
        previous_score = None
        if latest+1 < len(targets):
            prior_checks,_ = score_items(income,balances,financing,targets[latest+1],code)
            if None not in prior_checks.values():
                previous_score = sum(prior_checks.values())
        current = income[period][0][code]
        fresh = bool(previous_day and previous_day<=current["NOTICE_DATE"][:10]<day)
        if previous_day and not fresh:
            for kind, tables, fields in (("parent_balance", balances, ("TOTAL_ASSETS","TOTAL_NONCURRENT_LIAB","TOTAL_CURRENT_ASSETS","TOTAL_CURRENT_LIAB","TOTAL_PARENT_EQUITY")),
                                         ("financing", financing, ("NETCASH_OPERATE","ACCEPT_INVEST_CASH","SUBSIDIARY_ACCEPT_INVEST"))):
                observed = tables[period][0].get(code,{})
                updated = str(observed.get("UPDATE_DATE") or "")[:10]
                if not previous_day<=updated<day:
                    continue
                key = (kind,period)
                if key not in previous_versions:
                    before = datetime.fromisoformat(previous_day+"T23:59:59+08:00")
                    previous_versions[key] = read_statement_table(root,period,kind,before)[0]
                old = previous_versions[key].get(code)
                if old is not None and any(old.get(field)!=observed.get(field) for field in fields):
                    fresh = True
                    break
        valuation = values.get(code,{})
        reported_pb = valuation.get("pb")
        row = dict(metrics, sector=industry, fscore=score, previousFscore=previous_score,
                   fscoreChecks=checks, reportPeriod=period, pb=reported_pb, freshReport=fresh,
                   knownAt=max((observed for records,observed in income.values() if code in records),
                               key=datetime.fromisoformat))
        for field,tables in (("balanceKnownAt",balances),("financingKnownAt",financing)):
            observed=max((observed for records,observed in tables.values() if code in records),
                         key=datetime.fromisoformat,default=None)
            if observed:
                row[field]=observed
        if valuation:
            row["valuationKnownAt"]=valuation["knownAt"]
        if code in eligible and metrics["netAssets"] is not None and metrics["netAssets"]>0 and reported_pb is not None and reported_pb>0:
            peers[industry].append(row)
        results[code] = row
    for group in peers.values():
        group.sort(key=lambda row:row["pb"])
        ranks = {row["pb"]:(i+1)/len(group) for i,row in enumerate(group)}
        for row in group:
            row["pbSectorPct"] = ranks[row["pb"]]
    return results


def fscore_flags(row, trace=None, *, minimum_score=8):
    score, book = row["fscore"], row["netAssets"]
    watch=all((
        measure(trace,"观察","最新报告期归母净资产（元）",book,"gt",0),
        measure(trace,"观察","市净率行业分位",row.get("pbSectorPct"),"lte",.3),
        measure(trace,"观察","九项财务评分",score,"gte",6),
    ))
    buy=all((
        watch,
        fact(trace,"买入","出现新财报或版本更新",row["freshReport"]),
        measure(trace,"买入","九项财务评分",score,"gte",minimum_score),
    ))
    sell=any((
        measure(trace,"退出","九项财务评分",score,"lte",5),
        measure(trace,"退出","最新报告期归母净资产（元）",book,"lte",0),
    ))
    return watch,buy,sell
