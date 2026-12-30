"""Annual financial turnaround. All entry metrics use the closing session or earlier."""
from collections import defaultdict
from statistics import median
import math
import numpy as np
from fund_conditions import fact, measure
from fund_fscore import score_items
from fund_statements import read_statement_table, valuation_evidence

def periods(year):
    annual = [f"{year-k}-12-31" for k in range(4)]
    return {"income":annual[:3], "parent_balance":annual, "financing":annual[:2]}

def financial_checks(score, prior, metrics, checks, policy, minimum, trace=None):
    repaired = (prior is not None and prior <= policy["priorMax"]) or (
        metrics.get("priorRoa") is not None and metrics["priorRoa"] <= 0)
    return all((
        measure(trace,"买入","年报九项评分",score,"gte",minimum),
        fact(trace,"买入","上期评分较低或资产收益率未转正",repaired),
        fact(trace,"买入","年报资产收益率为正",checks.get("positiveRoa")),
        fact(trace,"买入","经营现金流为正",checks.get("positiveCfo")),
        fact(trace,"买入","资产收益率改善",checks.get("roaImproved")),
    ))

def decide(score, prior, metrics, checks, rank, draw, change, policy, minimum, trace=None):
    return all((
        financial_checks(score, prior, metrics, checks, policy, minimum, trace),
        measure(trace,"买入","市净率行业分位",rank,"lte",policy["pbPct"]/100),
        measure(trace,"买入","距一年高点跌幅",draw,"gte",policy["discountPct"]/100),
        measure(trace,"买入","近60日涨跌幅",change,"lte",policy["momentumPct"]/100),
    ))

def screen(day,cutoff,monthly,prior,root,universe,codes,eligible,industries,c,stock,policy,minimum):
    # No entry between month ends. Exits are evaluated from the actual book and daily prices.
    if not monthly:
        return [],dict(valid=1,expected=1)
    year=int(day[:4])-1
    filings={key:{p:read_statement_table(root,p,key,cutoff) for p in dates}
             for key,dates in periods(year).items()}
    current=f"{year}-12-31"
    old=f"{year-1}-12-31"
    values=valuation_evidence(root,day,universe['close'].to_dict(),cutoff)
    peers=defaultdict(list)
    expected=int(eligible.sum())
    valid=0
    for j,code in enumerate(codes):
        if not eligible[j] or code not in industries or code not in values:
            continue
        valid+=1
        pb=values[code].get('pb')
        if pb and pb>0:
            peers[industries[code]].append((pb,code,j))
    selected=[]
    income,balance,financing=(filings[k] for k in ('income','parent_balance','financing'))
    for sector,items in peers.items():
        items.sort()
        ranks={x[0]:(k+1)/len(items) for k,x in enumerate(items)}
        fair=median(x[0] for x in items)
        for pb,code,j in items:
            rank=ranks[pb]
            expensive=rank>policy["pbPct"]/100
            required=[tables[current][0].get(code) for tables in [income,balance,financing]]
            if not all(required):continue
            available=max(max(str(row.get('NOTICE_DATE') or '')[:10],
                              str(row.get('UPDATE_DATE') or '')[:10]) for row in required)
            if not available or available>=day:continue
            repeat=bool(prior and prior[:4]==day[:4] and available<prior)
            checks,metrics=score_items(income,balance,financing,current,code)
            if None in checks.values() or (metrics['netAssets'] or 0)<=0:continue
            score=sum(checks.values())
            if score<6 or not c[j,-61]>0 or not c[j,-1]>0:continue
            prev,_=score_items(income,balance,financing,old,code)
            prevscore=sum(prev.values()) if None not in prev.values() else None
            draw=1-c[j,-1]/np.nanmax(c[j,-252:])
            change=c[j,-1]/c[j,-61]-1
            if not math.isfinite(change):continue
            improved=financial_checks(score,prevscore,metrics,checks,policy,minimum)
            # Keep strong firms visible outside the cheap cohort. Re-pricing an old filing
            # must not create another entry, even if it now passes every price check.
            if (repeat or rank>max(.30,policy["pbPct"]/100)) and not improved:continue
            meets=decide(score,prevscore,metrics,checks,rank,draw,change,policy,minimum)
            buy=not repeat and meets
            delta=score-prevscore if prevscore is not None else -10
            evidence=dict(**metrics,sector=sector,pb=pb,pbSectorPct=rank,fscore=score,
                          previousFscore=prevscore,fscoreChecks=checks,reportPeriod=current,
                          knownAt=available,source="上年年报、当日市净率与申万一级行业",
                          mechanicalMetrics=dict(annualYear=year,turn=int(improved),pb=pb,
                              reference=float(c[j,-1]*fair/pb),
                              below60=int(c[j,-1]<np.nanmean(c[j,-60:])),pbMedian=fair,dd252=float(draw),return60=float(change),delta=delta))
            item=stock(code,j,True,buy,False,delta,np.nan,np.nan,universe.iloc[j].adj_factor,evidence)
            if improved and (repeat or expensive):
                evidence["mechanicalMetrics"].update(reviewOnly=1,priceReady=int(meets))
                item.update(waveEntryAllowed=False,reason="财务改善，市净率仍高于行业筛选线" if expensive else
                            "旧年报价格条件已满足，仅观察" if meets else "旧年报跟踪，等待价格条件")
            selected.append(item)
    selected.sort(key=lambda s:(s['evidence']['mechanicalMetrics'].get('reviewOnly',0),-s['evidence']['score'],s['evidence']['pbSectorPct'],s['code']))
    missing=sum(not data[0] for tables in filings.values() for data in tables.values())
    return selected,dict(valid=0 if missing else valid,expected=max(expected,1),
                         **({"reason":f"经营翻转缺少 {missing} 份年报数据"} if missing else {}))
