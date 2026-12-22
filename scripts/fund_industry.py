"""Point-in-time Shenwan membership and equal-weight industry returns."""
import hashlib
import io
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

from cn_daily_store.listing_history import listing_universes
from fund_conditions import fact, measure

SHENWAN_WORKBOOK = "https://www.swsresearch.com/swindex/pdf/SwClass2021/StockClassifyUse_stock.xls"
SHANGHAI = timezone(timedelta(hours=8))
MAX_WORKBOOK_BYTES = 10 * 1024 * 1024


def workbook_history(content):
    if len(content)>MAX_WORKBOOK_BYTES:
        raise ValueError("行业表文件异常过大")
    table=pd.read_excel(io.BytesIO(content),dtype={"股票代码":str,"行业代码":str})
    if not {"股票代码","计入日期","行业代码","更新日期"}.issubset(table.columns):
        raise ValueError("申万源表字段不匹配")
    symbol=table["股票代码"].astype(str).str.strip()
    industry=table["行业代码"].astype(str).str.strip()
    effective=pd.to_datetime(table["计入日期"],errors="coerce")
    updated=pd.to_datetime(table["更新日期"],errors="coerce").dt.tz_localize(SHANGHAI)
    history=pd.DataFrame({
        "symbol":symbol,"industry":industry,"effectiveDate":effective.dt.strftime("%Y-%m-%d"),
        "updatedAt":updated.dt.strftime("%Y-%m-%dT%H:%M:%S+08:00"),
    }).dropna()
    history=history[history.symbol.str.fullmatch(r"\d{6}")&history.industry.str.fullmatch(r"\d{6}")]
    if history.symbol.nunique()<4500 or len(history)<8000 or history.industry.str[:2].nunique()<25:
        raise ValueError("申万行业表覆盖不符合全市场数据要求")
    return history


def sector_flags(row, weekly, adjusted_close, ma60, trace=None, *, maximum_sector_percentile=.15, minimum_breadth=.6):
    sector, stock = row["sectorPct"], row["stockPct"]
    watch=measure(trace,"观察","行业综合强度分位",sector,"lte",.30)
    buy=all((
        fact(trace,"买入","日历确认周末调仓",weekly),
        measure(trace,"买入","行业综合强度分位",sector,"lte",maximum_sector_percentile),
        measure(trace,"买入","行业内站上 MA20 的股票占比",row["breadth"],"gt",minimum_breadth),
        measure(trace,"买入","股票在所属行业的分位",stock,"lte",.20),
        measure(trace,"买入","收盘高于 MA60",adjusted_close,"gt",ma60),
    ))
    sell=any((
        fact(trace,"退出","周末行业分位降至 40% 之后",weekly and sector>.40),
        fact(trace,"退出","周末个股分位降至行业后半",weekly and stock>.50),
    ))
    return watch,buy,sell


def load_membership(directory, day, cutoff, *, research_as_of=None):
    """Use observed sources at the cutoff, plus verified historical workbooks in research mode."""
    available = sorted(Path(directory).glob("sw2021-*.json"), reverse=True)
    research_sources = []
    for source in available:
        payload = json.loads(source.read_text(encoding="utf-8"))
        if payload.get("version") != 1 or payload.get("taxonomy") != "SW2021":
            continue
        received = datetime.fromisoformat(payload["observedAt"])
        if not payload.get("sha256"):
            continue
        if received.date().isoformat() > day or received > cutoff or cutoff-received > timedelta(days=7):
            if (research_as_of is not None and payload.get("source")==SHENWAN_WORKBOOK
                and cutoff < received <= min(research_as_of,cutoff+timedelta(days=7))):
                research_sources.append((source,payload))
            continue
        rows = pd.DataFrame(payload["history"])
        if rows.empty:
            continue
        return payload, rows.sort_values(["effectiveDate","updatedAt","industry"])
    for source,payload in research_sources:
        # Reconstruct the classification from the original bytes, independent
        # of the derived JSON. Any post-cutoff publication in the file makes
        # it unsuitable for reconstructing a version as a whole.
        workbook=source.with_suffix(".xls")
        if not workbook.is_file() or workbook.stat().st_size>MAX_WORKBOOK_BYTES:
            continue
        content=workbook.read_bytes()
        if hashlib.sha256(content).hexdigest()!=payload["sha256"]:
            continue
        rows=workbook_history(content)
        source_update=rows.updatedAt.max()
        if datetime.fromisoformat(source_update)>cutoff or rows.effectiveDate.max()>day:
            continue
        payload={**payload,"reconstructedForResearch":True,"sourceUpdateThrough":source_update}
        return payload,rows.sort_values(["effectiveDate","updatedAt","industry"])
    return None, None


def active_members(rows, day, as_of):
    # The source includes retrospectively corrected assignments. Effective date
    # alone would expose revisions before the vendor recorded them.
    visible = rows[(rows.effectiveDate <= day) & (rows.updatedAt <= as_of)]
    latest = visible.drop_duplicates("symbol", keep="last")
    exact = visible.merge(latest[["symbol","effectiveDate","updatedAt"]],on=["symbol","effectiveDate","updatedAt"])
    conflicting = exact.groupby("symbol").industry.nunique()
    return latest[~latest.symbol.isin(conflicting[conflicting>1].index)].set_index("symbol").industry.str.slice(0, 2)


def sector_history(db, market_days, market_cutoff):
    universes, _ = listing_universes(db, market_days, as_of=market_cutoff)
    episodes = pd.DataFrame.from_dict({
        day: {code: listing.listed_on for code, listing in members.items()}
        for day, members in universes.items()
    }, orient="index").reindex(market_days)
    prices = pd.read_sql_query("""
        SELECT date, code, close * adj_factor AS adjusted
        FROM bars
        WHERE date BETWEEN ? AND ? AND volume>0 AND adj_factor>0
          AND low>0 AND high>=low AND open BETWEEN low AND high AND close BETWEEN low AND high
        """, db, params=(market_days[0], market_days[-1]))
    wide = prices.pivot(index="date", columns="code", values="adjusted").reindex_like(episodes)
    return wide.where(episodes.notna()), episodes


def sector_signals(wide, episodes, market_days, codes, adjusted, ma20, payload, rows, cutoff):
    if len(market_days) < 61 or not len(codes):
        return {}, {}
    day = market_days[-1]
    by_day = {}
    # Returns need consecutive traded sessions in the same listing episode.
    changes = wide.pct_change(fill_method=None).where(episodes.eq(episodes.shift()))
    for previous,current in zip(market_days, market_days[1:]):
        groups = active_members(rows,previous,previous+"T23:59:59+08:00")
        values = changes.loc[current, episodes.loc[previous].notna()]
        mapped = values.index.str.split(".").str[0].map(groups)
        members = values.groupby(mapped).size()
        valid = values.groupby(mapped).count()
        by_day[current] = values.groupby(mapped).mean().where((valid>=5)&(valid/members>=.8))
    daily = pd.DataFrame(by_day).T.reindex(market_days[1:])
    r20 = (1+daily.iloc[-20:]).prod(min_count=20)-1
    r60 = (1+daily).prod(min_count=60)-1
    current_groups = active_members(rows,day,cutoff.isoformat(timespec="seconds"))
    today = pd.DataFrame({"code":codes,"above20":adjusted>ma20}).set_index("code")
    today["sector"]=today.index.str.split(".").str[0].map(current_groups)
    broader_codes = wide.columns
    continuous = wide.where(episodes.eq(episodes.iloc[-1]))
    recent = continuous.iloc[-20:]
    wide_ma20 = recent.mean().where(recent.count()==20)
    broader = pd.DataFrame({"above20":wide.iloc[-1].gt(wide_ma20).where(wide.iloc[-1].notna() & wide_ma20.notna())})
    broader["sector"] = broader_codes.str.split(".").str[0].map(current_groups)
    breadth=broader.groupby("sector").above20.mean()
    stats = pd.DataFrame({"r20":r20,"r60":r60,"breadth":breadth}).dropna().astype(float)
    if len(stats)<20:
        return {}, {"knownAt":payload["observedAt"],"source":payload["source"],"industryCount":len(stats)}
    rank=stats.rank(pct=True,method="average")
    rank["score"]=.5*rank.r20+.3*rank.r60+.2*rank.breadth
    rank["sectorPct"]=rank.score.rank(ascending=False,pct=True,method="max")
    current = today.join(rank,on="sector",how="inner").dropna()
    # Relative returns are measured on the same 60 market-session window.
    returns=continuous.loc[day]/continuous.iloc[0]-1
    current["stockReturn"]=returns
    current["stockPct"]=current.groupby("sector").stockReturn.rank(pct=True,ascending=False,method="max")
    current=current.dropna(subset=["stockPct"])
    current["breadthActual"]=current.sector.map(breadth)
    records={}
    for code,row in current.iterrows():
        records[code]=dict(
            sector=row.sector,sector20Rank=float(row.r20),sector60Rank=float(row.r60),
            sectorBreadthRank=float(row.breadth),sectorPct=float(row.sectorPct),
            breadth=float(row.breadthActual),stockPct=float(row.stockPct),
        )
    evidence={"knownAt":payload["observedAt"],"source":payload["source"],"industryCount":len(stats),
              "revision":payload["sha256"],"membershipBasis":"daily-listing-episodes"}
    if payload.get("reconstructedForResearch"):
        evidence.update(membershipResearchOnly=True,membershipSourceUpdateThrough=payload["sourceUpdateThrough"])
    return records,evidence
