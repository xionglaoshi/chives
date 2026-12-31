"""Deterministic shared daily strategy calculation. Writes one JSON result to stdout."""
import argparse
import os
import gzip
import io
import json
import re
import sqlite3
import sys
from datetime import datetime
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

import numpy as np
import pandas as pd
from cn_daily_store.db import names_on
from cn_daily_store.delisting import consolidation_on
from cn_daily_store.ended_history import attach_ended_history
from cn_daily_store.limits import is_delisting_name, is_st_name
from cn_daily_store.listing_history import prepare_listed_securities
from cn_daily_store.name_history import research_names_on
from cn_daily_store.session_status import status_on

from fund_industry import active_members, load_membership, sector_flags, sector_history, sector_signals
from fund_distributions import dividend_flags, dividend_screen
from fund_statements import (dividend_periods, dividend_statement_evidence, five_year_start,
                             research_dated_valuation, statement_input_status, valuation_evidence)
from fund_cashflow import cashflow_evidence, cashflow_flags, reporting_periods
from fund_fscore import fscore_evidence, fscore_flags, fscore_periods
from fund_earnings import earnings_evidence, earnings_flags, research_filing_summary
from fund_quality import financial_periods, pe_percentile, quality_evidence, quality_flags
from fund_value import dual_percentiles, value_financials, value_flags
from fund_conditions import Conditions
from fund_mechanical import calculate as mechanical_signals
from fund_composite import calculate as composite_signals, closes_period, reference_session

parser = argparse.ArgumentParser()
parser.add_argument("--isolate-unavailable", action="store_true")
parser.add_argument("--session-risk", type=Path)
parser.add_argument("db", type=Path)
parser.add_argument("day")
parser.add_argument("catalog", type=Path)
parser.add_argument("fundamentals", type=Path)
parser.add_argument("--quality-candidates",action="store_true")
parser.add_argument("--value-candidates",action="store_true")
parser.add_argument("--value-holding",action="append",default=[])
parser.add_argument("--opening-session")
parser.add_argument("--as-of",type=datetime.fromisoformat)
parser.add_argument("--diagnose-close-as-of", type=datetime.fromisoformat)
parser.add_argument("--research-as-of", type=datetime.fromisoformat)
parser.add_argument("--filings-after",type=datetime.fromisoformat)
parser.add_argument("--opening-case-symbols")
parser.add_argument("--diagnose", nargs=2, metavar=("STRATEGY", "CODES"))
parser.add_argument("--wave-board",type=Path)
parser.add_argument("--replay-valuation",type=Path)
parser.add_argument("--compressed",action="store_true",help="以 gzip 输出批量策略结果")
args = parser.parse_args()
opening_case_symbols=set(args.opening_case_symbols.split(",")) if args.opening_case_symbols else set()
if opening_case_symbols and (not args.opening_session or len(opening_case_symbols)>8
                             or any(not re.fullmatch(r"\d{6}\.(SH|SZ|BJ)",code) for code in opening_case_symbols)):
    parser.error("盘前案例须提供已登记交易日及有效证券代码")


def emit_boards(boards):
    if args.compressed:
        with gzip.GzipFile(fileobj=sys.stdout.buffer,mode="wb",compresslevel=3,mtime=0) as compressed:
            with io.TextIOWrapper(compressed,encoding="utf-8") as stream:
                json.dump(boards,stream,ensure_ascii=False,allow_nan=False,separators=(",",":"))
    else:
        print(json.dumps(boards,ensure_ascii=False,allow_nan=False,separators=(",",":")))

day = args.day
day_end = datetime.fromisoformat(day+"T23:59:59+08:00")
cutoff = min(day_end, datetime.now(day_end.tzinfo))
if args.as_of and args.as_of.utcoffset() is None:
    parser.error("策略扫描时间需要时区")
if args.as_of:
    cutoff = min(cutoff,args.as_of)
if args.diagnose_close_as_of:
    observed = args.diagnose_close_as_of
    if (not args.diagnose or args.opening_session or args.as_of or args.research_as_of
            or observed.utcoffset() is None
            or not datetime.fromisoformat(day+"T15:00:00+08:00") <= observed <= cutoff):
        parser.error("收盘诊断时点只用于当日盘后诊断")
    cutoff = observed
# The trial may start today after close and reach this session hours later.
# Freeze the decision clock before loading any time-sensitive evidence.
if args.isolate_unavailable and args.research_as_of:
    observed = args.research_as_of
    if observed.utcoffset() is None or not datetime.fromisoformat(day+"T15:00:00+08:00") <= observed <= cutoff:
        parser.error("历史选股时点必须在该日收盘后且不晚于当前时间")
    cutoff = observed
if args.research_as_of and (args.research_as_of.utcoffset() is None or args.research_as_of < cutoff
                          or args.research_as_of > datetime.now(day_end.tzinfo) or args.as_of):
    parser.error("研究复核须使用收盘结束后至当前之间的带时区时点，独立于实时截止时间")
catalog = json.loads(args.catalog.read_text(encoding="utf-8"))

# The rotation executor has a separate point-in-time cross-sectional reader.
catalog = [spec for spec in catalog if spec.get('executor') != 'rotation']

def earnings_composite(spec):
    return any(part.get("source",{}).get("executor")=="earnings"
               for part in spec.get("composite",{}).get("components",()))

if args.opening_session:
    catalog = [spec for spec in catalog if spec.get("executor",spec["id"])=="earnings" or earnings_composite(spec)]
opening_composites = {spec["id"] for spec in catalog if args.opening_session and earnings_composite(spec)}

def scan_key(spec):
    if "nativeParameters" in spec:
        return spec["id"] + ("__configured" if spec["id"] == spec.get("executor") else "")
    return spec.get("executor", spec["id"])


catalog_keys = {scan_key(spec) for spec in catalog}
diagnosis_key=args.diagnose[0] if args.diagnose else None
native_variants = {scan_key(spec): spec for spec in catalog
                   if "nativeParameters" in spec and spec.get("executor")!="zhushenglang"}
native_definitions = json.loads((Path(__file__).resolve().parent.parent / "config" / "fund-native-parameters.json").read_text(encoding="utf-8"))
# The percentile strategies require the entire daily universe even for a single-symbol diagnosis.
financial_keys={"dividend","cashflow","quality","fscore","earnings","sector","value"}

def source_key(source):
    serialized=json.dumps(source,sort_keys=True,separators=(",",":"))
    return "component_"+sha256(serialized.encode()).hexdigest()

def financial_children(spec):
    for part in spec.get("composite",{}).get("components",()):
        source=part.get("source")
        if source and source["executor"] in financial_keys:
            yield source

component_financial={}
for spec in catalog:
    if diagnosis_key not in (None,spec["id"]):
        continue
    for source in financial_children(spec):
        if source["version"]!="v1":
            raise ValueError("组合财务子规则版本未登记")
        key=source_key(source)
        component_financial[key]=source["executor"]
        native_variants[key]={"executor":source["executor"],"nativeParameters":source["parameters"]}
registered_executors=catalog_keys | {spec["executor"] for spec in native_variants.values()}
financial_variants={key:[] for key in financial_keys}
for key,spec in native_variants.items():
    executor=spec["executor"]
    constraints=native_definitions[executor]
    parameters=spec["nativeParameters"]
    if parameters.keys()!=constraints.keys() or any(
        type(value) not in (int,float) or not constraints[field]["min"]<=value<=constraints[field]["max"]
        or constraints[field].get("integer",False) and not float(value).is_integer()
        for field,value in parameters.items()
    ):
        raise ValueError("专用策略参数超出登记范围: " + key)
    if executor in financial_keys and not spec.get("turnaround"):
        arguments={re.sub(r"[A-Z]",lambda match:"_"+match[0].lower(),field):value for field,value in parameters.items()}
        financial_variants[executor].append((key,arguments))
if diagnosis_key and diagnosis_key not in catalog_keys:
    parser.error("策略未在此目录登记")
if args.opening_session and "earnings" not in registered_executors:
    parser.error("业绩快报执行器未在此目录登记")
diagnosis_symbols=set(args.diagnose[1].split(",")) if args.diagnose else set()
diagnosis_executor=native_variants.get(diagnosis_key,{}).get("executor",diagnosis_key)
cross_section_keys={"momentum","lowvol","reversal"}
composite_cross_section=any(spec["id"]==diagnosis_key and any(
    part.get("source",{}).get("executor") in cross_section_keys for part in spec.get("composite",{}).get("components",())
) for spec in catalog)
restrict_diagnosis = (args.diagnose and not composite_cross_section and not component_financial
                      and diagnosis_executor not in financial_keys | cross_section_keys)
restricted_symbols = sorted(diagnosis_symbols) if restrict_diagnosis else []
symbol_filter=" AND b.code IN ("+",".join("?" for _ in restricted_symbols)+")" if restricted_symbols else ""
with sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True) as db:
    partitioned = (args.isolate_unavailable and args.research_as_of and not restricted_symbols
                   and not args.replay_valuation and os.getenv("CHIVES_FACTORS") != "off")
    if partitioned:
        from research_cache import generation, partitioned_frame
        stamp = generation(args.db)
        db.execute("BEGIN")
    if args.replay_valuation:
        # Pin reads to one SQLite snapshot and restrict archived dates to the original rows.
        db.execute("BEGIN")
        pinned = json.loads(args.replay_valuation.read_text(encoding="utf-8"))
        unit_basis = day in pinned.get("unitBasis", {})
        if "sessions" in pinned:
            pinned = pinned["sessions"]
        db.execute("CREATE TEMP TABLE replay_dates(date TEXT PRIMARY KEY) WITHOUT ROWID")
        db.execute("""CREATE TEMP TABLE replay_values(date TEXT,code TEXT,close REAL,adj_factor REAL,volume REAL,
                      PRIMARY KEY(date,code)) WITHOUT ROWID""")
        db.executemany("INSERT INTO replay_dates VALUES(?)", [(date,) for date in pinned])
        db.executemany("INSERT INTO replay_values VALUES(?,?,?,?,?)", [
            (date,row["code"],row["close"],row["adj_factor"],row["volume"])
            for date, rows in pinned.items() for row in rows])
        mismatch = db.execute("""SELECT r.date,r.code FROM replay_values r LEFT JOIN main.bars b
                   ON b.date=r.date AND b.code=r.code WHERE b.code IS NULL OR b.close IS NOT r.close
                   OR b.adj_factor IS NOT r.adj_factor OR b.volume IS NOT r.volume LIMIT 1""").fetchone()
        if mismatch:
            raise ValueError(f"{mismatch[0]} {mismatch[1]} 原始收盘字段与日线不一致")
        # A single scale per security for the entire lookback preserves returns.
        # Never replace each historical row with that row's own unit factor.
        projection, join_basis = "b.*", ""
        if unit_basis:
            db.execute("CREATE TEMP TABLE basis AS SELECT code,adj_factor FROM replay_values WHERE date=?", (day,))
            db.execute("CREATE UNIQUE INDEX replay_basis_code ON basis(code)")
            columns = [r[1] for r in db.execute("PRAGMA main.table_info(bars)")]
            projection = ",".join("b.adj_factor / COALESCE(anchor.adj_factor,1.0) AS adj_factor"
                                  if col == "adj_factor" else 'b."' + col.replace('"', '""') + '"' for col in columns)
            join_basis = "LEFT JOIN basis anchor ON anchor.code=b.code"
        db.execute(f"""CREATE TEMP VIEW bars AS SELECT {projection} FROM main.bars b {join_basis}
                      WHERE NOT EXISTS (SELECT 1 FROM replay_dates d WHERE d.date=b.date)
                         OR EXISTS (SELECT 1 FROM replay_values r WHERE r.date=b.date AND r.code=b.code)""")
    calendar = [row[0] for row in db.execute("SELECT date FROM calendar ORDER BY date")]
    today = calendar.index(day)
    published_calendar = Path(os.environ.get("CHIVES_TRADING_CALENDAR",args.catalog.with_name("trade_calendar.json")))
    if not published_calendar.is_file():
        published_calendar = Path(__file__).resolve().parent.parent / "config" / "trade_calendar.json"
    if published_calendar.is_file():
        calendar = sorted(set(calendar) | set(json.loads(published_calendar.read_text(encoding="utf-8"))))
        today = calendar.index(day)
    following = calendar[today + 1] if today + 1 < len(calendar) else None
    monthly = closes_period(calendar, today, "monthly")
    weekly = closes_period(calendar, today, "weekly")
    market_cutoff = args.research_as_of or (min(cutoff, args.as_of) if args.as_of else cutoff)
    if args.research_as_of:
        attach_ended_history(db, as_of=market_cutoff)
    listing_sha = prepare_listed_securities(db, day, as_of=market_cutoff)
    industry_root = args.fundamentals / "industry"
    sector_days = calendar[max(0,today-60):today+1]
    sector_payload = None
    if ("sector" in registered_executors and
        (diagnosis_executor in {None,"sector"} or "sector" in component_financial.values()) and
        len(sector_days)==61 and not (args.quality_candidates or args.value_candidates)):
        sector_payload, sector_members = load_membership(industry_root, day, cutoff, research_as_of=args.research_as_of)
        if sector_payload is not None:
            sector_prices, sector_episodes = sector_history(db, sector_days, market_cutoff)
    frame = partitioned_frame(db, args.db, calendar[max(0,today-335)], day, stamp) if partitioned else None
    if frame is None:
        frame = pd.read_sql_query(f"""
            SELECT b.*, s.list_date
            FROM bars b JOIN listed_securities s USING(code)
            WHERE b.date BETWEEN ? AND ? AND b.date>=s.list_date AND b.volume>0 AND b.adj_factor>0
              AND b.low>0 AND b.high>=b.low AND b.open BETWEEN b.low AND b.high
              AND b.close BETWEEN b.low AND b.high{symbol_filter}
            ORDER BY b.code,b.date
            """, db, params=(calendar[max(0,today-335)],day,*restricted_symbols))
    session_names = names_on(db, day, as_of=market_cutoff)
    name_history_sha = None
    if args.research_as_of:
        historical, name_history_sha = research_names_on(db, day, as_of=market_cutoff)
        session_names = historical | session_names
    consolidations = consolidation_on(db, day, as_of=market_cutoff)
    archive = status_on(db, day, as_of=market_cutoff)
    # Count securities with both verified state and daily data, including documented suspensions.
    market_rows = db.execute("""
        SELECT s.code, b.open, b.close, b.volume
        FROM listed_securities s LEFT JOIN bars b ON b.code=s.code AND b.date=?
          AND b.low>0 AND b.high>=b.low AND b.open BETWEEN b.low AND b.high
          AND b.close BETWEEN b.low AND b.high AND b.adj_factor>0 AND b.volume>=0
        """, (day,)).fetchall()
    expected = len(market_rows)
    from fund_session_risk import resolve, exclusions
    panel = {}
    if args.isolate_unavailable and args.research_as_of:
        from fund_history import risk_panel
        risk_dir = args.db.resolve().parent.parent / "fund-lab/archive/research-status"
        panel = risk_panel(risk_dir, calendar, [])
    public_risk = None
    if args.session_risk:
        if not (args.isolate_unavailable and args.research_as_of):
            parser.error("公共风险切片仅用于历史选股")
        from fund_session_risk import session_risk, reviewed_names
        snapshot = json.loads(args.session_risk.read_text(encoding="utf-8"))
        public_risk = session_risk(snapshot, day)
        session_names = reviewed_names(snapshot, day, session_names)
    risk, disagreed, halted = resolve(today, panel, market_rows, session_names, archive, public_risk)
    if not args.isolate_unavailable:
        risk = {c: is_st_name(n) for c, n in session_names.items()}
    covered = sum(close is not None and code in risk and code not in disagreed for code, _, close, _ in market_rows)
    names_missing = sum(code not in risk for code, *_ in market_rows)
    diagnosis_gaps = []
    for code, _, close, _ in market_rows:
        if code not in diagnosis_symbols or code not in session_names:
            continue
        status = archive.rows.get(code) if archive else None
        if close is None and (status is None or status.trading):
            diagnosis_gaps.append(dict(code=code,name=session_names[code],reason="missing-daily-bar"))
        elif close is not None and code in disagreed:
            diagnosis_gaps.append(dict(code=code,name=session_names[code],reason="conflicting-daily-bar"))

market_ready=expected>0 and covered/expected>=.95
market_coverage=dict(valid=covered,expected=expected,status="complete" if market_ready else "missing")
if args.research_as_of:
    market_coverage["researchOnly"] = True
    market_coverage["researchAsOf"] = args.research_as_of.isoformat()
    if name_history_sha:
        market_coverage["nameHistorySha256"] = name_history_sha
if listing_sha:
    market_coverage["listingHistorySha256"] = listing_sha
if consolidations:
    market_coverage["delistingConsolidation"] = consolidations
if args.isolate_unavailable:
    blocked = exclusions(market_rows, risk, disagreed, halted)
    market_coverage["riskWithoutName"] = sum(c in risk and c not in session_names and c not in blocked
                                             for c, *_ in market_rows)
    if public_risk:
        market_coverage["openingRiskSha256"] = snapshot["sha256"]
    if panel:
        market_coverage["riskPanelSha256"] = (risk_dir / "daily-risk.sha256").read_text().strip()
    available = expected - len(blocked)
    market_coverage["originalCoverage"] = dict(valid=covered, expected=expected)
    market_coverage["unavailable"] = blocked
    if available:
        market_ready = True
        market_coverage.update(valid=available, expected=available, status="complete")
if not market_ready and names_missing:
    market_coverage["reason"] = f"{names_missing} 只证券缺少当时可核验的简称，无法据此核对 ST 状态"
elif not market_ready and disagreed:
    market_coverage["reason"] = f"{len(disagreed)} 只证券的当日交易状态或收盘价与来源冲突"
if archive:
    market_coverage["securityStatus"] = {"sourceSha256": archive.sha256, "observedAt": archive.observed_at,
                                          "conflicts": len(disagreed)}

if frame.empty or not (frame.date == day).any():
    if restricted_symbols:
        spec=next((spec for spec in catalog if scan_key(spec)==diagnosis_key),None)
        if spec is not None:
            version=spec.get("mechanical",spec.get("composite",{})).get("version","v1")
            print(json.dumps(dict(date=day,version=diagnosis_key+"-"+version,criteria=[],stocks=[],coverage=market_coverage,
                                  dataGaps=diagnosis_gaps)))
            raise SystemExit(0)
    raise ValueError("当日没有可计算的日线")
groups = frame.groupby("code", sort=False)
last = groups.tail(1).set_index("code")
last["count"] = groups.size()
last["liquid"] = groups.tail(20).groupby("code").amount.median()
universe = last[last.date == day].copy()
names = [session_names.get(code) for code in universe.index]
known_names = np.array([code in risk and (not args.isolate_unavailable or code not in blocked) for code in universe.index], dtype=bool)
normal_names = np.array([
    not risk.get(code, True) and (not name or not is_delisting_name(name))
    and (not args.isolate_unavailable or code not in blocked)
    and code not in disagreed and code not in consolidations
    for code, name in zip(universe.index, names, strict=True)
], dtype=bool)
eligible = ((universe["count"] >= 60)
            & universe.list_date.notna()
            & (universe.list_date <= day)
            & normal_names
            & (universe.liquid >= 50_000_000)).to_numpy()
codes = universe.index
from research_cache import aligned, indicators
from chives_factors import scanner_factors, CACHE
raw, (c,h,l,o,v) = aligned(frame, codes)
C,Y,H,L,O,V = c[:,-1],c[:,-2],h[:,-1],l[:,-1],o[:,-1],v[:,-1]

@lru_cache(maxsize=4)
def composite_reference_snapshot(reference):
    if reference == day:
        return (c,h,l,v),eligible,known_names
    historical = frame[(frame.date<=reference)&frame.code.isin(codes)].copy()
    groups = historical.groupby("code", sort=False)
    counts = groups.size().reindex(codes,fill_value=0).to_numpy()
    last_bars = groups.tail(1).set_index("code").reindex(codes)
    valid_date = (last_bars.date==reference).to_numpy()
    liquidity = groups.tail(20).groupby("code").amount.median().reindex(codes).to_numpy()
    timestamp = datetime.fromisoformat(reference+"T23:59:59+08:00")
    with sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True) as db:
        reference_names = names_on(db, reference, as_of=timestamp)
        reference_status = status_on(db, reference, as_of=timestamp)
        reference_consolidations = consolidation_on(db, reference, as_of=timestamp)
    names = [reference_names.get(code) for code in codes]
    conflicts = set()
    if reference_status is not None:
        for code,name,is_dated,price,shares in zip(codes,names,valid_date,last_bars.close,last_bars.volume,strict=True):
            status = reference_status.rows.get(code)
            if is_dated and status is not None and (
                not status.agrees_with_bar(float(price),int(shares)) or name is not None and is_st_name(name)!=status.st
            ):
                conflicts.add(code)
    known = np.array([name is not None and code not in conflicts for code,name in zip(codes,names,strict=True)],dtype=bool) & valid_date
    normal = np.array([bool(name) and not is_st_name(name) and not is_delisting_name(name)
                       and code not in reference_consolidations
                       and (reference_status is None or code not in reference_status.rows or not reference_status.rows[code].st)
                       for code,name in zip(codes,names,strict=True)],dtype=bool)
    if args.isolate_unavailable:
        rows = [(code, row.open, row.close, int(row.volume))
                for code, row in last_bars[valid_date].iterrows()]
        states, conflicts, suspended = resolve(calendar.index(reference), panel, rows, reference_names, reference_status)
        excluded = exclusions(rows, states, conflicts, suspended)
        known = valid_date & np.array([c in states and c not in excluded for c in codes], dtype=bool)
        normal = np.array([not states.get(c, True) and c not in reference_consolidations
                           and not is_delisting_name(reference_names.get(c, "")) for c in codes], dtype=bool)
    historical["window"] = groups.cumcount(ascending=False)
    historical = historical[historical.window<=252]
    def aligned(metric):
        values=historical[metric] if metric=="volume" else historical[metric]*historical.adj_factor
        matrix=historical.assign(value=values).pivot(index="code",columns="window",values="value")
        matrix=matrix.reindex(index=codes,columns=range(252,-1,-1)).to_numpy()
        return np.where(valid_date[:,None],matrix,np.nan)
    return tuple(aligned(key) for key in ("close","high","low","volume")),known&normal&(counts>=60)&(liquidity>=50_000_000),known


def retained_composite_signal(cadence,valid):
    reference = reference_session(calendar,today,cadence,valid)
    if reference is None:
        return None
    signal_day = calendar[reference]
    windows,admitted,known = composite_reference_snapshot(signal_day)
    return signal_day,today-reference,windows,admitted,known


@lru_cache(maxsize=32)
def ma(n, lag=0):
    return c[:, -n-lag:len(c[0])-lag].mean(axis=1) if len(c) else np.array([])

def high(n):
    return h[:,-n-1:-1].max(axis=1)

def low(n):
    return l[:,-n-1:-1].min(axis=1)

def percentile(a, ascending=True):
    return pd.Series(np.where(eligible,a,np.nan)).rank(pct=True, ascending=ascending,method="max").to_numpy()

use_cache = args.isolate_unavailable and args.research_as_of and os.getenv("CHIVES_FACTORS") != "off"
shared = (lambda: scanner_factors(day, c)) if use_cache else None
features = indicators(day, c, h, l, v, shared, CACHE if use_cache else None)
ma10, ma20, ma60, ma120, vr, sd, bandwidth, atr = (
    features[k] for k in ("ma10","ma20","ma60","ma120","vr","sd","bandwidth","atr"))
nr7 = h[:,-2]-l[:,-2] == (h[:,-8:-1]-l[:,-8:-1]).min(1)
mom = percentile(c[:,-21]/c[:,-253]-1,False)
vol = percentile(features["vol"])
reversal = percentile(Y/c[:,-7]-1)
technical={}
rankings={}
pool=Conditions()
pool.compare("股票池","有效日线至少 60 根",universe["count"].to_numpy(),"gte",60)
pool.state("股票池","上市日期有效",((universe.list_date.notna())&(universe.list_date<=day)).to_numpy(),
           universe.list_date.notna().to_numpy())
pool.state("股票池","状态可核验且非 ST 或退市整理",normal_names,known_names)
pool.compare("股票池","近 20 日成交额中位数（元）",universe.liquid.to_numpy(),"gte",50_000_000)

def technical_conditions(key):
    rules=technical[key]=Conditions()
    return rules.compare,rules.state

h55,l20=high(55),low(20)
below120, known120 = features["below"], features["known"]

def turtle_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    return (cmp("观察",f'收盘接近前 55 日高点的 {parameters["watchFraction"]:.1%}',C,"gte",h55*parameters["watchFraction"]),
        cmp("买入","收盘突破前 55 日最高价",C,"gt",h55),
        cmp("退出","收盘跌破前 20 日最低价",C,"lt",l20),C/h55-1,C-2*atr,l20)

def squeeze_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    cutoffs=[np.nanquantile(bandwidth[-60-k:-k],parameters["bandwidthQuantile"],axis=0) for k in (2,3,4)]
    values=[bandwidth[-k] for k in (2,3,4)]
    known=np.logical_and.reduce([np.isfinite(value)&np.isfinite(threshold) for value,threshold in zip(values,cutoffs)])
    squeeze=np.logical_and.reduce([value<=threshold for value,threshold in zip(values,cutoffs)])
    contraction=state("观察","前三个检查日的布林带宽均不高于收缩分位",squeeze,known)
    upper=cmp("买入","收盘突破布林上轨",C,"gt",ma20+2*sd)
    volume_pass=cmp("买入","量比",vr,"gte",parameters["volumeRatio"])
    return (contraction,contraction&upper&volume_pass,cmp("退出","收盘跌破布林中轨",C,"lt",ma20),vr,ma20+2*sd,ma20)

def pullback_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察","MA20 高于 MA60",ma20,"gt",ma60)&cmp("观察","收盘高于 MA60",C,"gt",ma60)&cmp("观察","最低价回踩 MA20",L,"lte",ma20)
    buy=watch&cmp("买入","收盘收回 MA20",C,"gt",ma20)&cmp("买入","收盘高于昨收",C,"gt",Y)&cmp("买入","缩量回踩的量比",vr,"lt",parameters["maximumVolumeRatio"])
    trend_break=state("退出","MA20 弱于 MA60，或连续两日收盘在 MA20 下方",
        (ma20<ma60)|((C<ma20)&(Y<ma(20,1))),np.isfinite(ma20)&np.isfinite(ma60)&np.isfinite(ma(20,1))&np.isfinite(Y))
    return (watch,buy,trend_break,1-vr,L,ma20)

def bollinger_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    band=ma20-parameters["deviations"]*sd
    prior_lower=ma(20,1)-parameters["deviations"]*c[:,-21:-1].std(1)
    watch=cmp("观察","收盘跌破布林下轨",C,"lt",band)
    buy=cmp("买入","昨收在昨日下轨下方",Y,"lt",prior_lower)&cmp("买入","收盘重回下轨",C,"gte",band)&cmp("买入","当前收盘仍低于中轨",C,"lt",ma20)
    return (watch,buy,cmp("退出","收盘到达布林中轨",C,"gte",ma20),(ma20-C)/C,np.minimum(L,l[:,-2]),ma20)

def spring_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察","日内探破前 20 日支撑",L,"lt",l20)
    buy=watch&cmp("买入","收盘越过支撑及修复门槛",C,"gt",l20*(1+parameters["minimumRecovery"]))&cmp("买入","收盘高于开盘",C,"gt",O)
    return (watch,buy,cmp("退出","收盘重新跌破前 20 日支撑",C,"lt",l20),C/l20-1,L,high(20))

def gap_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察",'开盘超过昨日最高价 × %.4g'%(1+parameters["minimumGap"]),O,"gt",h[:,-2]*(1+parameters["minimumGap"]))
    buy=watch&cmp("买入","全天最低价未回补缺口",L,"gt",h[:,-2])&cmp("买入","跳空所需量比",vr,"gte",parameters["volumeRatio"])
    sell=state("退出","连续两日收盘低于各自 MA10",(C<ma10)&(Y<ma(10,1)),np.isfinite(ma10)&np.isfinite(ma(10,1))&np.isfinite(Y))
    return (watch,buy,sell,vr,h[:,-2],H)

def nr7_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=state("观察","昨日振幅为最近七个交易日最低",nr7,np.isfinite((h[:,-8:-1]-l[:,-8:-1]).min(1)))
    buy=watch&cmp("买入","收盘突破昨日最高价",C,"gt",h[:,-2])&cmp("买入","突破所需量比",vr,"gte",parameters["volumeRatio"])
    return (watch,buy,C<0,vr,l[:,-2],H)

def momentum_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察","剔除近 20 日后的动量排名分位",mom,"lte",.2)
    buy=state("买入","日历确认月末调仓",monthly)&cmp("买入","动量排名达到买入分位",mom,"lte",parameters["entryPercentile"])&cmp("买入","收盘高于 MA120",C,"gt",ma120)
    sell=state("退出","连续五日收盘低于 MA120",below120,known120)|state("退出","月末动量排名跌出退出分位",monthly&(mom>parameters["exitPercentile"]),np.isfinite(mom))
    return (watch,buy,sell,-mom,ma120,ma120)

def lowvol_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察","60 日波动率排名分位",vol,"lte",.2)
    buy=state("买入","日历确认月末调仓",monthly)&cmp("买入","波动率进入买入分位",vol,"lte",parameters["entryPercentile"])&cmp("买入","收盘高于 MA120",C,"gt",ma120)
    sell=state("退出","连续五日收盘低于 MA120",below120,known120)|state("退出","月末波动率升至退出分位以上",monthly&(vol>parameters["exitPercentile"]),np.isfinite(vol))
    return (watch,buy,sell,-vol,ma120,ma120)

def reversal_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察","前一日的五日涨跌幅达到反转观察分位",reversal,"lte",parameters["watchPercentile"])
    buy=watch&cmp("买入","收盘突破昨日最高价",C,"gt",h[:,-2])
    return (watch,buy,cmp("退出","收盘达到 MA10",C,"gte",ma10),-reversal,low(5),ma10)

def ma_conditions(key, parameters):
    cmp,state=technical_conditions(key)
    watch=cmp("观察","昨收低于昨日 MA20",Y,"lt",ma(20,1))&cmp("观察","收盘重新站上 MA20",C,"gt",ma20)
    buy=watch&cmp("买入","MA20 高于五个交易日前",ma20,"gt",ma(20,5))&cmp("买入","启动所需量比",vr,"gte",parameters["volumeRatio"])
    sell=state("退出","收盘跌破 MA20，且昨收已跌破或 MA20 转弱",
        (C<ma20)&((Y<ma(20,1))|(ma20<ma(20,5))),np.isfinite(ma20)&np.isfinite(ma(20,1))&np.isfinite(ma(20,5))&np.isfinite(Y))
    return (watch,buy,sell,vr,ma20,ma20)

def volume_conditions(key, parameters):
    volume_ratio=parameters["volumeRatio"]
    closing_range=parameters["closingRange"]
    minimum_gain=parameters["minimumGain"]
    cmp,_=technical_conditions(key)
    watch=cmp("观察","放量量比",vr,"gte",volume_ratio)
    tail=f"{(1-closing_range)*100:.5g}%"
    gain=f"{(1+minimum_gain)*100:.5g}%"
    buy=watch&cmp("买入","收盘高于开盘",C,"gt",O)&cmp("买入",f"收盘位于日内价格区间顶部 {tail}",C,"gte",L+closing_range*(H-L))&cmp("买入",f"收盘超过昨收的 {gain}",C,"gt",Y*(1+minimum_gain))
    return watch,buy,cmp("退出","收盘跌破 MA10",C,"lt",ma10),vr,L,H

native_calculators = {
    "turtle": turtle_conditions, "squeeze": squeeze_conditions, "pullback": pullback_conditions,
    "bollinger": bollinger_conditions, "spring": spring_conditions, "gap": gap_conditions,
    "nr7": nr7_conditions, "momentum": momentum_conditions, "lowvol": lowvol_conditions,
    "reversal": reversal_conditions, "ma": ma_conditions, "volume": volume_conditions,
}

@lru_cache(maxsize=1)
def composite_wave_rows():
    if args.wave_board is None:
        return {}
    try:
        board=json.loads(args.wave_board.read_text(encoding="utf-8"))
        coverage=board["coverage"]
        generated=datetime.fromisoformat(board["generated"].replace("Z","+00:00"))
        expected,valid=coverage["expected"],coverage["valid"]
        rows=board["stocks"]
        if not isinstance(rows,list) or any(not isinstance(row.get("events"),list)
                                         or not all(isinstance(item,str) for item in row["events"]) for row in rows):
            return {}
        by_code={row["code"]:row for row in rows}
    except (OSError,ValueError,TypeError,AttributeError,KeyError):
        return {}
    if (board.get("date")!=day or board.get("version")!="v1"
            or coverage.get("status")!="complete" or coverage.get("researchOnly")
            or type(expected) is not int or type(valid) is not int or not 0<expected or not .95*expected<=valid<=expected
            or generated.tzinfo is None or not datetime.fromisoformat(day+"T15:00:00+08:00")<=generated<=cutoff):
        return {}
    return by_code if len(by_code)==len(rows) else {}


@lru_cache(maxsize=16)
def evaluate_composite_source(encoded):
    source=json.loads(encoded)
    executor,parameters=source["executor"],source["parameters"]
    if executor not in native_calculators.keys()|{"zhushenglang"} or source["version"]!="v1":
        raise ValueError("组合子规则的执行器或版本未登记")
    limits=native_definitions[executor]
    if parameters.keys()!=limits.keys() or any(
        type(value) not in (int,float) or not limits[key]["min"]<=value<=limits[key]["max"]
        or limits[key].get("integer",False) and not float(value).is_integer()
        for key,value in parameters.items()
    ):
        raise ValueError("组合子规则参数不符合登记")
    if executor!="zhushenglang":
        key="component_"+sha256(encoded.encode()).hexdigest()
        watch,buy,sell,rank,anchor,target=native_calculators[executor](key,parameters)
        trace=technical.pop(key)
        def known(stages,default):
            checks=[row[0] for criterion,row in trace.entries() if criterion["stage"] in stages]
            return np.logical_and.reduce(np.broadcast_arrays(*checks,default))
        return watch,buy,sell,known(("观察","买入"),np.isfinite(rank)),known(("退出",),True),trace,{
            "score":rank,"anchor":anchor,"target":target,
        }
    rows=composite_wave_rows()
    trace=Conditions()
    present=[rows.get(code) for code in codes]
    exists=np.array([row is not None and isinstance(row.get("price"),(int,float)) and row["price"]>0 for row in present])
    watch=np.array([bool(row and (row.get("first") or row.get("main"))) for row in present])
    launch=np.array([bool(row and set(row["events"])&{"启动","优先级一确定","优先级二确定"}) for row in present])
    sell=np.array([bool(row and "主升浪移出" in row["events"]) for row in present])
    def numeric(row,key):
        value=row.get(key) if isinstance(row,dict) else None
        return float(value) if type(value) in (int,float) else np.nan
    ratio=np.array([numeric(row,"volumeRatio") for row in present])
    score=np.array([numeric(row.get("main"),"score") if row else np.nan for row in present])
    trace.state("观察","主升浪快照与证券可核对",exists)
    trace.state("买入","主升浪触发启动或优先级确认",launch,exists)
    needs_qualification=launch.copy()
    entry_known=exists.copy()
    for label,values,threshold in [
        ("主升浪前五日基准量比",ratio,parameters["minimumEntryVolumeRatio"]),
        ("主升浪趋势评分",score,parameters["minimumTrendScore"]),
    ]:
        if threshold:
            launch = launch & trace.compare("买入",label,values,"gte",threshold)
            entry_known &= ~needs_qualification | np.isfinite(values)
    trace.state("退出","主升浪移出",sell,exists)
    return watch,launch,sell,entry_known,exists,trace,{
        "volume_ratio":ratio,"trend_score":score,
    }


def composite_native(source):
    if source["executor"] in financial_keys:
        return composite_financial_vote(source_key(source))
    return evaluate_composite_source(json.dumps(source,sort_keys=True,separators=(",",":")))


for key, calculate_native in native_calculators.items():
    if key in catalog_keys and diagnosis_key in (None,key):
        defaults={field: constraint["default"] for field,constraint in native_definitions[key].items()}
        rankings[key]=calculate_native(key,defaults)
for key,spec in native_variants.items():
    if key in native_calculators or key in financial_keys or key=="zhushenglang":
        raise ValueError("专用策略副本标识已注册: " + key)
    if spec["executor"] not in financial_keys and diagnosis_key in (None,key):
        executor=spec["executor"]
        rankings[key]=native_calculators[executor](key,spec["nativeParameters"])

def number(value):
    return round(float(value),7) if value is not None and np.isfinite(value) else None

def stock(code, index, watch, buy, sell, score, anchor, target, factor, extra=None):
    return dict(code=code,name=session_names.get(code,code),round=1,price=float(universe.loc[code,"close"]),
                change=number(C[index]/Y[index]-1),gap=None,volumeRatio=number(vr[index]),
                events=[event for enabled,event in [(eligible[index] and watch,"观察"),
                        (eligible[index] and buy and not sell,"可买入"),(sell and code not in disagreed,"策略退出")] if enabled],
                evidence=dict(score=number(score),adjusted=number(C[index]),factor=number(factor),
                              anchor=number(anchor),target=number(target),atr=number(atr[index]), **(extra or {})))

result={}
declared={}
component_issues={}
composite_filings={}
reserved=set(native_calculators)|set(native_variants)|{"zhushenglang"}|financial_keys
def declare_strategy(spec):
    key=spec["id"]
    if key in reserved or key in declared:
        raise ValueError("技术策略标识已注册: " + key)
    diagnostics=technical[key]=Conditions()
    if "composite" in spec:
        rule=spec["composite"]
        if any(part.get("source",{}).get("executor")=="zhushenglang" for part in rule["components"]) and not composite_wave_rows():
            component_issues.setdefault(key,[]).append("主升浪当日快照待核")
        watch,buy,sell,rank,metrics=composite_signals(rule,spec["cadence"],c,h,l,v,weekly=weekly,
            monthly=monthly,conditions=diagnostics,retained=retained_composite_signal,native=composite_native)
    else:
        rule=spec["mechanical"]
        watch,buy,sell,rank,metrics=mechanical_signals(rule,spec["cadence"],c,h,l,v,weekly=weekly,monthly=monthly,
            conditions=diagnostics,metric_labels=spec.get("reviewFocus",{}).get("metrics",{}))
    declared[key]=(rule["version"],metrics)
    rankings[key]=(watch,buy,sell,rank,np.full(len(codes),np.nan),np.full(len(codes),np.nan))

def declared_rule(spec):
    return ("mechanical" in spec or "composite" in spec) and diagnosis_key in (None,spec["id"])

for spec in catalog:
    if declared_rule(spec) and not any(financial_children(spec)):
        declare_strategy(spec)

def technical_coverage(key):
    gaps=component_issues.get(key)
    return market_coverage | {"componentIssues":gaps} if gaps else market_coverage


def technical_stock(key,i,code,watch,buy,sell,rank,anchor,target,metrics):
    extra=dict(signalHigh=number(H[i]),recentHigh5=number(h[i,-5:].max()))
    if native_variants.get(key,{}).get("executor",key)=="volume":
        extra["signalVolume"]=number(V[i])
        if recent_three.get(code,0)==3:
            extra.update(recentVolumeMax3=number(v[i,-3:].max()),recentHigh3=number(h[i,-3:].max()))
    if metrics:
        extra["mechanicalMetrics"]={name:number(values[i]) for name,values in metrics.items()}
    filing=composite_filings.get(key,{}).get(code)
    if filing:
        extra.update({name:value for name,value in filing.items() if name not in {"score","adjusted","factor","anchor","target","atr"}})
    return stock(code,i,watch[i],market_ready and buy[i],sell[i],rank[i],anchor[i],target[i],universe.iloc[i].adj_factor,extra)

recent_three=raw[raw.date.isin(calendar[max(0,today-2):today+1])].groupby("code").size().to_dict() if diagnosis_executor in (None,"volume") else {}

def emit_technical_diagnosis():
    strategy,_=args.diagnose
    if strategy not in technical:
        parser.error("该策略没有技术条件诊断")
    criteria=technical[strategy]
    version,metrics=declared.get(strategy,("v1",{}))
    rows=[]
    for i,code in enumerate(codes):
        if code in diagnosis_symbols:
            row=technical_stock(strategy,i,code,*rankings[strategy],metrics)
            row["conditionValues"]=pool.row(i,number)+criteria.row(i,number)
            rows.append(row)
    print(json.dumps(dict(date=day,version=strategy+"-"+version,criteria=pool.criteria+criteria.criteria,stocks=rows,
                         coverage=technical_coverage(strategy),dataGaps=diagnosis_gaps),
                     ensure_ascii=False,allow_nan=False,separators=(",",":")))
    raise SystemExit(0)

if args.diagnose and diagnosis_executor not in financial_keys and not component_financial:
    emit_technical_diagnosis()

def technical_rows(key):
    metrics=declared.get(key,("",{}))[1]
    items=[technical_stock(key,i,code,*rankings[key],metrics) for i,code in enumerate(codes)]
    for i,item in enumerate(items):
        if item["events"] or item["code"] in opening_case_symbols:
            item["entryChecks"]=pool.entry_evidence(i,number)+technical[key].entry_evidence(i,number)
            item["exitChecks"]=technical[key].exit_evidence(i,number)
    if declared.get(key,("",{}))[0]=="v17" and "w17_gate" in metrics:
        from fund_surprise import screen
        try:
            screen(args.db.resolve().parent.parent,calendar[:today+1],frame,items,eligible & market_ready,not args.research_as_of and not args.replay_valuation)
        except Exception as error:
            # An unreadable research archive must not stop unrelated strategies in this batch.
            component_issues[key]=["W17 数据待核："+(str(error)[:100] if isinstance(error,ValueError) else type(error).__name__)]
            for item in items:
                item["events"]=[]
                item.pop("entryChecks",None)
                item["evidence"]["mechanicalMetrics"].pop("w17_ready",None)
    items.sort(key=lambda s:(-(s["evidence"]["score"] if s["evidence"]["score"] is not None else -1e30),s["code"]))
    return items


def requires(key):
    return key in registered_executors and (diagnosis_executor in (None,key) or key in component_financial.values())

def wants_variant(key):
    return diagnosis_key in (None,key) or key in component_financial


financial_traces={}
variant_decisions={}


def evaluate(key,code,evaluator,*inputs):
    entry_index=2 if key=="quality" else 1
    for variant,parameters in financial_variants[key]:
        if not wants_variant(variant):
            continue
        assessed=evaluator(*inputs,**parameters)
        variant_decisions[(variant,code)]=(assessed[entry_index],assessed[3] if key=="value" else None)
        detailed=code in opening_case_symbols or (code in diagnosis_symbols and
                  (diagnosis_key==variant or variant in component_financial))
        if detailed or (not diagnosis_key and (assessed[entry_index] or assessed[0])):
            trace=financial_traces[(variant,code)]=Conditions()
            evaluator(*inputs,trace=trace,**parameters)
    if code in opening_case_symbols or (diagnosis_key==key and code in diagnosis_symbols):
        trace=financial_traces[(key,code)]=Conditions()
        return evaluator(*inputs,trace=trace)
    result=evaluator(*inputs)
    if not diagnosis_key and (result[entry_index] or result[0]):
        trace=financial_traces[(key,code)]=Conditions()
        return evaluator(*inputs,trace=trace)
    return result


def materialize_financial_variants(executors):
    for executor in executors:
        for variant,_ in financial_variants[executor]:
            if not wants_variant(variant):
                continue
            rows=[]
            for row in result[executor]:
                code=row["code"]
                buy,threshold=variant_decisions.get((variant,code),(False,None))
                events=[event for event in row["events"] if event!="可买入"]
                if buy and eligible[idx[code]] and (executor=="earnings" or "策略退出" not in events):
                    events.insert(events.index("策略退出") if "策略退出" in events else len(events),"可买入")
                values=dict(row["evidence"])
                if threshold is not None:
                    values["valueThresholdMet"]=threshold
                rows.append(dict(row,events=events,evidence=values))
            result[variant]=rows
            if executor in metadata:
                metadata[variant]=dict(metadata[executor])


def assess_imported_variants(executor,code,row,watch,score):
    for variant,parameters in financial_variants[executor]:
        if not wants_variant(variant):
            continue
        trace=Conditions()
        trace.state("观察","导入快照达到观察要求",watch)
        if executor=="dividend":
            buy=all((watch,monthly,row["coverage"]>=1,row["profit"]>0,
                     trace.compare("买入","过去 12 个月股息率（比例）",score,"gte",parameters["entry_yield"])))
        elif executor=="quality":
            buy=all((watch,monthly,row["conversion"]>=1,row["debtPct"]<.7,
                     trace.compare("买入","自身 PE-TTM 历史分位",row["pePct"],"lte",parameters["maximum_pe_percentile"])))
        elif executor=="fscore":
            buy=all((watch,row["freshReport"],trace.compare("买入","九项财务评分",score,"gte",parameters["minimum_score"])))
        elif executor=="sector":
            buy=all((weekly,row["stockPct"]<=.2,C[idx[code]]>ma60[idx[code]],
                     trace.compare("买入","行业综合强度分位",row["sectorPct"],"lte",parameters["maximum_sector_percentile"]),
                     trace.compare("买入","行业内站上 MA20 的股票占比",row["breadth"],"gt",parameters["minimum_breadth"])))
        elif executor=="cashflow":
            buy=all((watch,monthly or row["freshReport"],row["sectorPct"]<=.2,row["conversion"]>1,
                     trace.compare("买入","自由现金流收益率（比例）",score,"gte",parameters["minimum_fcf_yield"])))
        else:
            continue
        trace.state("买入","导入快照达到日期和买入要求",bool(buy))
        variant_decisions[(variant,code)]=(buy,None)
        if (not diagnosis_key and (watch or buy)) or (diagnosis_key==variant or variant in component_financial) and code in diagnosis_symbols:
            financial_traces[(variant,code)]=trace


def attach_financial_entry_checks(key, rows):
    for row in rows:
        code=row["code"]
        if not row["events"] and code not in opening_case_symbols:
            continue
        trace=financial_traces.get((key,code))
        if trace is not None:
            row["entryChecks"]=pool.entry_evidence(idx[code],number)+trace.entry_evidence(0,number)
            row["exitChecks"]=trace.exit_evidence(0,number)

# 财务与行业快照按可用日及数据来源验收。缺字段时保持待补。
file=args.fundamentals / (day+".json")
inputs=json.loads(file.read_text(encoding="utf-8")) if file.is_file() else {}
metadata=inputs.get("_meta",{})
if args.opening_session or args.as_of:
    if (not following or args.opening_session != following or not args.as_of or args.as_of.utcoffset() is None
            or not day_end.replace(hour=15,minute=0,second=0) <= args.as_of
                   < datetime.fromisoformat(following+"T09:30:00+08:00")
            or args.as_of > datetime.now(day_end.tzinfo)):
        parser.error("盘前策略扫描需要上一交易日、下一开盘日和有效观测时点")
if file.is_file() and (metadata.get("version")!=1 or not metadata.get("sourceHash")
                       or datetime.fromisoformat(metadata["asOf"])>cutoff):
    inputs={}
idx={code:i for i,code in enumerate(codes)}
for key in sorted(financial_keys & registered_executors):
    result[key]=[]
    if not requires(key):
        continue
    domain=inputs.get(key,{})
    rows=domain.get("rows",{})
    reports=[]
    for code,row in rows.items():
        i=idx.get(code)
        if i is None or not row.get("source") or not row.get("revision") or not row.get("knownAt") or datetime.fromisoformat(row["knownAt"])>cutoff:
            continue
        try:
            if key=="dividend":
                y=row["yield"]
                watch=row["years"]>=5 and y>=.03
                buy=monthly and watch and y>=.05 and row["coverage"]>=1 and row["profit"]>0
                sell=row["cut"]>.3 or row["profit"]<0 or row["cancelled"] or (monthly and row["belowYieldMonths"]>=2)
                score=y
            elif key=="quality":
                watch=row["profitableYears"]>=5 and row["roeMean"]>=.15 and row["roeMin"]>=.10
                buy=monthly and watch and row["conversion"]>=1 and row["debtPct"]<.7 and row["pePct"]<=.4
                sell=row["consecutiveWeakRoe"]>=2 or row["loss"]
                score=row["roeMean"]
            elif key=="fscore":
                checks=[row[k] for k in ("positiveRoa","positiveCfo","roaImproved","cfoExceedsProfit","leverageReduced",
                                          "liquidityImproved","noEquityIssuance","marginImproved","turnoverImproved")]
                if not all(isinstance(flag,bool) for flag in checks):
                    continue
                score=sum(checks)
                watch=row["book"]>0 and row["pbSectorPct"]<=.3 and score>=6
                buy=bool(row["freshReport"]) and watch and score>=8
                sell=score<=5 or row["book"]<=0
            elif key=="earnings":
                continue
            elif key=="sector":
                score=.5*row["sector20Rank"]+.3*row["sector60Rank"]+.2*row["sectorBreadthRank"]
                watch=row["sectorPct"]<=.3
                buy=weekly and row["sectorPct"]<=.15 and row["breadth"]>.6 and row["stockPct"]<=.2 and C[i]>ma60[i]
                sell=weekly and (row["sectorPct"]>.4 or row["stockPct"]>.5)
            elif key=="cashflow":
                score=(row["cfoTtm"]-row["capexTtm"])/row["marketCap"]
                watch=row["positiveYears"]>=3 and score>=.04
                buy=(monthly or row["freshReport"]) and watch and score>=.07 and row["sectorPct"]<=.2 and row["conversion"]>1
                sell=row["negativePeriods"]>=2 or (monthly and row["belowYieldMonths"]>=2)
            else:
                continue
            external=dict(knownAt=row["knownAt"],source=row["source"])
            if key=="fscore":
                external.update(fscore=score,netAssets=row["book"],pbSectorPct=row["pbSectorPct"],
                                fscoreChecks={k:row[k] for k in ("positiveRoa","positiveCfo","roaImproved","cfoExceedsProfit",
                                    "leverageReduced","liquidityImproved","noEquityIssuance","marginImproved","turnoverImproved")})
            if (diagnosis_key==key and code in diagnosis_symbols) or (not diagnosis_key and (watch or buy or sell)):
                trace=financial_traces[(key,code)]=Conditions()
                trace.state("观察","导入快照达到观察要求",watch)
                trace.state("买入","导入快照达到日期和买入要求",buy)
                trace.state("退出","导入快照触发退出条件",sell)
            assess_imported_variants(key,code,row,watch,score)
            reports.append(stock(code,i,watch,buy,sell,score,np.nan,np.nan,universe.iloc[i].adj_factor,external))
        except (KeyError,ValueError,TypeError,ZeroDivisionError):
            continue
    result[key]=sorted(reports,key=lambda s:(-s["evidence"]["score"],s["code"]))

# Ex-dividend dates establish the yield window. Declared cash amounts come
# from the separate completed annual distribution totals.
metadata={}
def isolate_financial(key, scope, verified):
    if not args.isolate_unavailable or not market_ready:
        return
    missing = (set(scope) | {r["code"] for r in result[key]}) - set(verified)
    result[key] = [r for r in result[key] if r["code"] not in missing]
    record = metadata[key]
    record["originalCoverage"] = dict(record)
    record["unavailable"] = market_coverage["unavailable"] | dict.fromkeys(sorted(missing), "策略所需资料缺失")
    record["valid"] = len(set(scope) & set(verified))
    record["expected"] = max(1, record["valid"])
    if native_variants.get(key,{}).get("executor",key)=="fscore":
        # Eligibility exclusions refer to a smaller financial universe. Keep
        # market risk proof separate, and require sufficient coverage of both.
        record["financialCoverage"]=record.pop("originalCoverage")
        record["originalCoverage"]=market_coverage["originalCoverage"]
        for field in ("openingRiskSha256","riskPanelSha256"):
            if field in market_coverage:record[field]=market_coverage[field]
        if args.research_as_of:
            record["marketValid"]=market_coverage["valid"]
            record["marketUnavailable"]=len(market_coverage["unavailable"])

distributions=args.fundamentals / "distributions"
statements=args.fundamentals / "statements"
previous_session=calendar[today-1] if today else day
filing_start=datetime.fromisoformat(previous_session+"T23:59:59+08:00")
filing_cutoff=cutoff
if args.opening_session:
    filing_start=datetime.fromisoformat(day+"T09:30:00+08:00")
    if args.filings_after is not None:
        if (args.filings_after.utcoffset() is None
                or not datetime.fromisoformat(day+"T09:00:00+08:00") <= args.filings_after < filing_start):
            parser.error("上一期开盘公告检查点超出范围")
        filing_start=args.filings_after.astimezone(day_end.tzinfo)
    filing_cutoff=args.as_of.astimezone(day_end.tzinfo)
try:
    earnings, verified_earnings, filing_coverage=earnings_evidence(statements,args.fundamentals/"filings",
        universe["list_date"].fillna("").to_dict(),filing_cutoff,filing_start,following or day) if requires("earnings") else ({},set(),False)
except (KeyError, OSError, TypeError, ValueError):
    earnings, verified_earnings, filing_coverage={},set(),False
if earnings:
    for code, row in earnings.items():
        i=idx[code]
        watch,buy,sell=evaluate("earnings",code,earnings_flags,row)
        candidate=stock(code,i,watch,buy,False,row["sue"],np.nan,np.nan,universe.iloc[i].adj_factor,
            dict(row,source="东方财富单季度基本每股收益及公告公开时间"))
        if sell:
            candidate["events"].append("策略退出")
        result["earnings"].append(candidate)
    result["earnings"].sort(key=lambda row:(-(row["evidence"]["score"] if row["evidence"]["score"] is not None else -1e30),row["code"]))
    scope=set(codes[eligible])
    metadata["earnings"]={"valid":len(scope & verified_earnings),"expected":max(1,len(scope)),
                          "awaitingFilings":not filing_coverage}
    isolate_financial("earnings",scope,verified_earnings)
if args.opening_session and not opening_composites:
    materialize_financial_variants(("earnings",))
    coverage_row=metadata.get("earnings",{"valid":0,"expected":max(1,int(eligible.sum())),"awaitingFilings":True})
    coverage_row["status"]="complete" if (not coverage_row["awaitingFilings"]
                             and coverage_row["valid"]/coverage_row["expected"]>=.95) else "missing"
    # EPS completeness within a partially imported universe cannot certify market coverage.
    if not market_ready:
        coverage_row = dict(market_coverage, awaitingFilings=coverage_row["awaitingFilings"])
    boards={}
    for key in ["earnings",*(variant for variant,_ in financial_variants["earnings"])]:
        if key not in catalog_keys:
            continue
        rows=result[key]
        attach_financial_entry_checks(key,rows)
        if coverage_row["status"]!="complete":
            for row in rows:
                row["events"]=[event for event in row["events"] if event!="可买入"]
        boards[key]=dict(date=day,version=key+"-v1",generated=filing_cutoff.isoformat(),coverage=coverage_row,
                         stocks=rows,picks=[row["code"] for row in rows if "可买入" in row["events"]][:10])
    emit_boards(boards)
    raise SystemExit()

listing=universe["list_date"].fillna("").to_dict()
value={}
if requires("value") and not args.quality_candidates:
    try:
        value=value_financials(statements,listing,cutoff)
    except (KeyError,OSError,TypeError,ValueError):
        if args.value_candidates:
            raise
value_eligible=set(codes[eligible])
value_prices={}
base_value={code for code,row in value.items() if row["valueHasFiveYears"] and row["valueProfitableYears"]==3
            and (row["valueBook"] or 0)>0 and (row["valueAnnualFlow"] or 0)>0}
if base_value or args.value_candidates:
    try:
        value_prices=valuation_evidence(statements,day,universe["close"].to_dict(),cutoff)
    except (KeyError,OSError,TypeError,ValueError):
        if args.value_candidates:
            raise
value_positive={code for code,row in value_prices.items() if (row["peTtm"] or 0)>0 and (row["pb"] or 0)>0}
running_value=sorted((base_value & value_eligible & value_positive) | set(args.value_holding))
if args.value_candidates:
    print(json.dumps({"symbols":running_value,"monthEnd":monthly,"expected":len(value_eligible),
                      "baseQualification":len(base_value & value_eligible),"dailyValuation":len(value_prices)}))
    raise SystemExit()
if value:
    # Keep recent stock histories reusable as the five-year window rolls forward.
    lookback=five_year_start(cutoff.date()).isoformat()
    existing={code for later in calendar[max(0,today-7):today+1]
              for code in (path.name for path in (statements/"dual-history"/later).glob("*") if path.is_dir())}
    needs_history=(set(running_value)|existing) & value_positive & set(codes)
    dated={}
    for recent in calendar[max(0,today-7):today]:
        prices_on_day=frame.loc[frame.date==recent].set_index("code")["close"].to_dict()
        try:
            dated[recent]=valuation_evidence(statements,recent,prices_on_day,cutoff)
        except (KeyError,OSError,TypeError,ValueError):
            continue
    pe_dates={}
    if needs_history:
        with sqlite3.connect(args.db.resolve().as_uri()+"?mode=ro",uri=True) as db:
            for code in needs_history:
                pe_dates[code]=[observed for observed, in db.execute("""SELECT date FROM bars WHERE code=?
                    AND volume>0 AND close>0 AND date BETWEEN ? AND ?""",(code,lookback,day))]
    proven={code for code,listed in listing.items() if listed and listed>lookback}
    coverage_gaps = dict(financial=0, currentValuation=0, dualHistory=0)
    for code,row in value.items():
        quotes=value_prices.get(code,{})
        detail={}
        if code in needs_history:
            supplements={session:(prices[code]["peTtm"],prices[code]["pb"])
                         for session,prices in dated.items() if code in prices}
            try:
                detail=dual_percentiles(statements,code,cutoff,pe_dates[code],quotes,supplements)
            except (KeyError,OSError,TypeError,ValueError):
                detail={}
        if quotes:
            valuation_dates=[quotes["knownAt"]]
            if history_through:=detail.get("valuationHistoryThrough"):
                valuation_dates.append(detail["valuationKnownAt"])
                valuation_dates.extend(prices[code]["knownAt"] for session,prices in dated.items()
                                       if session>history_through and code in prices)
            detail["valuationKnownAt"]=max(valuation_dates,key=datetime.fromisoformat)
        i=idx[code]
        above=all(c[i,-1-offset]>ma(20,offset)[i] for offset in range(3))
        watch,buy,sell,threshold,repaired,risk=evaluate("value",code,value_flags,row,detail,monthly,above)
        complete_value=all(row[key] is not None for key in ("valueProfitableYears","valueBook","valueAnnualFlow"))
        if (complete_value and (code not in base_value or quotes and code not in value_positive
                                or "pePct" in detail and "pbPct" in detail)):
            proven.add(code)
        if code in value_eligible and code not in proven:
            reason = ("financial" if not complete_value else
                      "currentValuation" if not quotes else "dualHistory")
            coverage_gaps[reason] += 1
        extra=dict(row,**detail,valueTrendConfirmed=above,valueThresholdMet=threshold,valueRepaired=repaired,valueRisk=risk,
                   source="东方财富原始财报、归母权益及五年 PE-TTM / PB-MRQ")
        score=1-max(detail["pePct"],detail["pbPct"]) if {"pePct","pbPct"}<=detail.keys() else None
        result["value"].append(stock(code,i,watch,buy,sell,score,np.nan,np.nan,universe.iloc[i].adj_factor,extra))
    result["value"].sort(key=lambda row:(-(row["evidence"]["score"] if row["evidence"]["score"] is not None else -1),
                                         row["code"]))
    metadata["value"]={"valid":len(proven & value_eligible),"expected":max(1,len(value_eligible)),
                       "inputGaps":coverage_gaps}
    isolate_financial("value",value_eligible,proven)
prior_month_end=next((d for d in reversed(calendar[:today]) if d[:7]!=day[:7]),None) if monthly else None
if prior_month_end:
    prior_prices=frame.loc[frame.date==prior_month_end].set_index("code")["close"]
    prior_cutoff=datetime.fromisoformat(prior_month_end+"T23:59:59+08:00")
dividend_rows=dividend_screen(distributions,codes,universe["close"].to_numpy(),cutoff) if requires("dividend") else {}
if dividend_rows:
    existing={row["code"] for row in result["dividend"]}
    previous_month={}
    if prior_month_end:
        previous_month=dividend_screen(distributions,codes,prior_prices.reindex(codes).to_numpy(),prior_cutoff)
    statement_details=dividend_statement_evidence(statements,dividend_rows,cutoff)
    dividend_verified=set(existing)
    verified=sum(bool(eligible[idx[code]]) for code in existing)
    for code,info in dividend_rows.items():
        if code in existing:
            continue
        i=idx[code]
        evidence=dict(info,**statement_details.get(code,{}))
        previous_yield=previous_month.get(code,{}).get("cashYield")
        if previous_yield is not None:
            evidence.update(previousMonthYield=previous_yield,previousMonthEnd=prior_month_end,
                            previousMonthKnownAt=previous_month[code]["knownAt"])
        watch,buy,sell=evaluate("dividend",code,dividend_flags,evidence,monthly,previous_yield)
        if eligible[i] and "latestAnnualProfit" in evidence and (info["cashYield"] is not None or info["dividendYears"]<5):
            if not watch or "cashFlowCoverage" in evidence:
                verified+=1
                dividend_verified.add(code)
        if watch or sell or "latestAnnualProfit" in evidence:
            result["dividend"].append(stock(code,i,watch,buy,sell,info["cashYield"],np.nan,np.nan,
                                            universe.iloc[i].adj_factor,evidence))
    result["dividend"].sort(key=lambda row:(-(row["evidence"]["score"] or 0),row["code"]))
    metadata["dividend"]={"valid":verified,"expected":max(1,int(eligible.sum()))}
    isolate_financial("dividend",set(codes[eligible]),dividend_verified)

industry_stamp, industry_rows=load_membership(industry_root,day,cutoff) if any(
    requires(key) for key in ("quality","fscore","cashflow")) else (None,None)
if industry_rows is not None:
    classified=active_members(industry_rows,day,cutoff.isoformat(timespec="seconds"))
    industries={code:classified[code[:6]] for code in codes if code[:6] in classified.index}
    scope={code for code in codes[eligible] if industries.get(code) not in {"48","49"}}
    quality=quality_evidence(statements,industries,scope,cutoff) if requires("quality") else {}
    if quality:
        prices=valuation_evidence(statements,day,universe["close"].to_dict(),cutoff)
        five_years_ago=five_year_start(cutoff.date()).isoformat()
        ready={code for code in scope if code in quality and quality_flags(quality[code],False,None)[1]
               and universe.loc[code,"list_date"]<=five_years_ago}
        if args.quality_candidates:
            if not prices:
                raise ValueError("当前收盘估值尚未完成核验")
            symbols=sorted(code for code in ready if (prices.get(code,{}).get("peTtm") or 0)>0)
            print(json.dumps({"monthEnd":monthly,"symbols":symbols}))
            raise SystemExit(0)
        pe_dates={code:[] for code in ready}
        if ready:
            with sqlite3.connect(args.db.resolve().as_uri()+"?mode=ro",uri=True) as db:
                for code in ready:
                    pe_dates[code]=[date for date, in db.execute("""SELECT date FROM bars WHERE code=?
                        AND volume>0 AND close>0 AND date BETWEEN ? AND ?""",(code,five_years_ago,day))]
        existing={row["code"] for row in result["quality"]}
        proven=set(existing)
        missing_prices=set()
        unverified=0
        for code,row in quality.items():
            if code in existing:
                continue
            i=idx[code]
            current_pe=prices.get(code,{}).get("peTtm")
            price=pe_percentile(statements,code,cutoff,pe_dates[code],current_pe) if code in ready else {}
            watch,_,buy,sell=evaluate("quality",code,quality_flags,row,monthly,price.get("pePct"))
            if code in ready and monthly and (code not in prices or current_pe is not None and current_pe>0 and "peKnownAt" not in price):
                unverified+=1
                missing_prices.add(code)
            if "profitableYears" in row and (not watch or "cashConversion" in row and "debtPct" in row):
                proven.add(code)
            elif universe.loc[code,"list_date"]>five_years_ago:
                proven.add(code)
            evidence=dict(row,**price,source="东方财富财务指标、经营现金流及估值，申万一级行业",
                          industryKnownAt=industry_stamp["observedAt"],industryRevision=industry_stamp["sha256"])
            if code in prices:
                evidence["valuationKnownAt"]=prices[code]["knownAt"]
            result["quality"].append(stock(code,i,watch,buy,sell,row.get("roeMean"),np.nan,np.nan,
                                            universe.iloc[i].adj_factor,evidence))
        result["quality"].sort(key=lambda row:(-(row["evidence"]["score"] or 0),row["code"]))
        metadata["quality"]={"valid":len(scope & proven),"expected":max(1,len(scope)),"unverifiedPrices":unverified}
        isolate_financial("quality",scope,proven-missing_prices)
        if args.isolate_unavailable and market_ready:metadata["quality"]["unverifiedPrices"]=0
    before=calendar[today-1] if today else None
    standard_fscore=requires("fscore") and ("fscore" in catalog_keys or any(
        wants_variant(key) for key,_ in financial_variants["fscore"]))
    recoveries=fscore_evidence(statements,universe["close"].to_dict(),industries,scope,cutoff,before) if standard_fscore else {}
    if recoveries:
        existing={row["code"] for row in result["fscore"]}
        proven=set(existing)
        for code,row in recoveries.items():
            if code in existing:
                continue
            watch,buy,sell=evaluate("fscore",code,fscore_flags,row)
            i=idx[code]
            if (row["netAssets"] is not None and row["netAssets"]<=0
                    or "pbSectorPct" in row and (row["pbSectorPct"]>.3 or row["fscore"] is not None)):
                proven.add(code)
            evidence=dict(row,source="东方财富合并报表、当日市净率与申万一级行业",
                          industryRevision=industry_stamp["sha256"],industryKnownAt=industry_stamp["observedAt"])
            result["fscore"].append(stock(code,i,watch,buy,sell,row["fscore"],np.nan,np.nan,
                                            universe.iloc[i].adj_factor,evidence))
        result["fscore"].sort(key=lambda row:(-(row["evidence"]["score"] or 0),row["evidence"].get("pbSectorPct",1),row["code"]))
        metadata["fscore"]={"valid":len(scope & proven),"expected":max(1,len(scope))}
        isolate_financial("fscore",scope,proven)
    operating=cashflow_evidence(statements,universe["close"].to_dict(),industries,scope,cutoff,before) if requires("cashflow") else {}
    if operating:
        prior_operating={}
        if prior_month_end:
            prior_stamp, prior_members=load_membership(industry_root,prior_month_end,prior_cutoff)
            if prior_members is not None:
                prior_class=active_members(prior_members,prior_month_end,prior_cutoff.isoformat(timespec="seconds"))
                prior_industries={code:prior_class[code[:6]] for code in prior_prices.index if code[:6] in prior_class.index}
                prior_operating=cashflow_evidence(statements,prior_prices.to_dict(),prior_industries,set(),prior_cutoff,None)
        existing={row["code"] for row in result["cashflow"]}
        for code,row in operating.items():
            if code in existing:
                continue
            i=idx[code]
            previous_yield=prior_operating.get(code,{}).get("fcfYield")
            watch,buy,sell=evaluate("cashflow",code,cashflow_flags,row,monthly,previous_yield)
            evidence=dict(row,source="东方财富合并报表与收盘市值、申万一级行业",
                          industryKnownAt=industry_stamp["observedAt"],industryRevision=industry_stamp["sha256"])
            if previous_yield is not None:
                evidence.update(previousMonthEnd=prior_month_end,previousMonthFcfYield=previous_yield)
                evidence["previousMonthKnownAt"]=max(prior_operating[code]["knownAt"],
                    prior_stamp["observedAt"],key=datetime.fromisoformat)
            result["cashflow"].append(stock(code,i,watch,buy,sell,row["fcfYield"],np.nan,np.nan,
                                             universe.iloc[i].adj_factor,evidence))
        proven={code for code,row in operating.items() if "positiveYears" in row or row["fcfYield"]<.04}
        result["cashflow"].sort(key=lambda row:(-row["evidence"]["score"],row["code"]))
        metadata["cashflow"]={"valid":len(scope & (proven | existing)),"expected":max(1,len(scope))}
        isolate_financial("cashflow",scope,proven | existing)

if args.quality_candidates:
    raise ValueError("财务质量或行业资料尚未完成核验")

sector_rows, sector_meta = ({},{})
if sector_payload is not None:
    sector_rows, sector_meta = sector_signals(sector_prices, sector_episodes, sector_days, codes, C, ma20,
                                              sector_payload, sector_members, cutoff)
if sector_rows:
    sector_stocks=[]
    for code,row in sector_rows.items():
        i=idx[code]
        score=.5*row["sector20Rank"]+.3*row["sector60Rank"]+.2*row["sectorBreadthRank"]
        watch,buy,sell=evaluate("sector",code,sector_flags,row,weekly,C[i],ma60[i])
        sector_stocks.append(stock(code,i,watch,buy,sell,score,np.nan,np.nan,universe.iloc[i].adj_factor,
                                  dict(sector_meta,**row)))
    result["sector"]=sorted(sector_stocks,key=lambda row:(-row["evidence"]["score"],row["code"]))
    scope=set(codes[eligible])
    metadata["sector"]={"valid":len(scope & set(sector_rows)),"expected":max(1,len(scope))}
    isolate_financial("sector",scope,sector_rows)
    if sector_meta.get("membershipResearchOnly"):
        metadata["sector"].update(membershipObservedAt=sector_meta["knownAt"],
                                  membershipSourceUpdateThrough=sector_meta["membershipSourceUpdateThrough"],
                                  membershipRevision=sector_meta["revision"])


def coverage(key, stocks):
    if not market_ready or key in rankings:
        return technical_coverage(key)
    if key in metadata:
        record=metadata[key]
        return dict(**record,status="complete" if record["valid"]/record["expected"]>=.95
                    and not record.get("unverifiedPrices") and not record.get("awaitingFilings") else "missing")
    domain=inputs.get(native_variants.get(key,{}).get("executor",key),{})
    base=domain.get("expected",0)
    verified=sum("scope" not in stock["evidence"] for stock in stocks)
    expected_financial=max(int(eligible.sum()),base,1)
    return dict(valid=verified,expected=expected_financial,status="complete" if base and verified/expected_financial>=.95 else "missing")


@lru_cache(maxsize=16)
def composite_financial_vote(key):
    rows=result[key]
    by_code={row["code"]:row for row in rows}
    matched=[by_code.get(code) for code in codes]
    available=coverage(key,rows)["status"]=="complete"
    scores=np.array([row["evidence"].get("score") if row else None for row in matched],dtype=float)
    verified=np.array([bool(row and "scope" not in row["evidence"]) for row in matched]) & np.isfinite(scores)
    def flags(event):
        return np.array([bool(row and event in row["events"]) for row in matched],dtype=bool)
    watch=flags("观察")
    buy=flags("可买入") & available & verified
    is_earnings=component_financial[key]=="earnings"
    sell=flags("策略退出")
    if is_earnings:
        # A correction for a different report is not evidence against an entry.
        # Preserve the source evidence for the account to match the held lot's period.
        sell &= np.array([any(isinstance(value.get("sue"),(int,float)) and value["sue"]<0
                              for value in row["evidence"].get("earningsCorrections",{}).values())
                          if row else False for row in matched])
        # A verified filing window with no new filing is a known negative vote.
        # Missing EPS histories must keep the corresponding vote unknown.
        verified |= np.array([code in verified_earnings and not row for code,row in zip(codes,matched)])
    trace=Conditions()
    trace.state("观察","财务或行业证据可核对",verified)
    trace.state("买入","财务或行业输入覆盖达标",available)
    trace.state("买入","已核对的证据符合入场规则",buy,available & verified)
    trace.state("退出","已核对的证据触发退出规则",sell,verified)
    aligned={}
    for row in rows:
        source_trace=financial_traces.get((key,row["code"]))
        if source_trace is None:
            continue
        for criterion,values in zip(source_trace.criteria,source_trace.row(0,number)):
            identity=(criterion["stage"],criterion["label"],criterion.get("operator"))
            aligned.setdefault(identity,[]).append((idx[row["code"]],values))
    for (stage,label,operator),values in aligned.items():
        known=np.zeros(len(codes),dtype=bool)
        passed=np.zeros(len(codes),dtype=bool)
        left,right=(np.full(len(codes),np.nan) for _ in range(2))
        for position,(value,actual,threshold) in values:
            known[position]=value is not None
            passed[position]=value is True
            if actual is not None:left[position]=actual
            if threshold is not None:right[position]=threshold
        trace.add({"stage":stage,"label":label,**({"operator":operator} if operator else {})},known,passed,left,right)
    values = {"score":scores}
    if component_financial[key]=="fscore":
        for field in ("fscore","netAssets","pbSectorPct"):
            values[field]=np.array([row["evidence"].get(field) if row else None for row in matched],dtype=float)
    return watch,buy,sell,verified & available,verified,trace,values


materialize_financial_variants(sorted(financial_keys))
for variant,spec in native_variants.items():
    if not spec.get("turnaround") or not wants_variant(variant):continue
    from fund_turnaround import screen,decide
    result[variant],metadata[variant]=screen(day,cutoff,monthly,prior_month_end,statements,universe,
        codes,eligible,industries if industry_rows is not None else {},c,stock,spec["turnaround"],spec["nativeParameters"]["minimumScore"])
    for row in result[variant]:
        if row["events"] or row["code"] in diagnosis_symbols|opening_case_symbols:
            evidence=row["evidence"]
            metrics=evidence["mechanicalMetrics"]
            trace=financial_traces[variant,row["code"]]=Conditions()
            decide(evidence["fscore"],evidence["previousFscore"],evidence,evidence["fscoreChecks"],
                   evidence["pbSectorPct"],metrics["dd252"],metrics["return60"],spec["turnaround"],
                   spec["nativeParameters"]["minimumScore"],trace)

for spec in catalog:
    children=list(financial_children(spec)) if declared_rule(spec) else []
    if not children:
        continue
    for part in spec["composite"]["components"]:
        source=part.get("source")
        if source not in children:
            continue
        rows=result[source_key(source)]
        if coverage(source_key(source),rows)["status"]!="complete":
            component_issues.setdefault(spec["id"],[]).append(part["label"]+"当日数据待核")
        if source["executor"]=="earnings":
            composite_filings[spec["id"]]={row["code"]:row["evidence"] for row in rows}
    declare_strategy(spec)
if args.diagnose and diagnosis_executor not in financial_keys:
    emit_technical_diagnosis()
if not args.diagnose:
    for key in rankings:
        if key in catalog_keys:
            result[key]=technical_rows(key)
coverages={key:coverage(key,stocks) for key,stocks in result.items()}
if args.research_as_of:
    coverages={key:report | {"researchOnly":True,"researchAsOf":args.research_as_of.isoformat()}
               for key,report in coverages.items()}
    if "earnings" in coverages and requires("earnings"):
        filing_review = research_filing_summary(args.fundamentals/"filings-research",filing_start,cutoff,args.research_as_of)
        if filing_review:
            coverages["earnings"]["filingResearch"] = filing_review
    valuation_keys = {key for key in {"quality","fscore","cashflow","value"} & coverages.keys() if requires(key)}
    if valuation_keys:
        prices = universe.loc[eligible,"close"].to_dict()
        review = research_dated_valuation(args.fundamentals/"statements-research",day,prices,cutoff,
                                          args.research_as_of,symbols=diagnosis_symbols)
        if review:
            for key in valuation_keys:
                coverages[key]["valuationResearch"] = review
output_financial={key for key in result if native_variants.get(key,{}).get("executor",key) in financial_keys}
for key in output_financial:
    if coverages[key]["status"]=="missing":
        for row in result[key]:
            if "可买入" in row["events"]:
                row["events"].remove("可买入")

def statement_diagnosis(strategy):
    """List the report versions consulted by the strategy, including fallbacks."""
    if strategy == "dividend":
        periods = dividend_periods(cutoff.date())
        tables = {"income": periods[:1], "cashflow": periods, "dividend": periods}
    elif strategy == "quality":
        _, annual, indicators, balance = financial_periods(cutoff.date())
        tables = {"quality": indicators, "parent_balance": balance, "cashflow": annual}
    elif strategy == "fscore" and native_variants.get(diagnosis_key,{}).get("turnaround"):
        from fund_turnaround import periods as annual_periods
        tables=annual_periods(cutoff.year-1)
    elif strategy == "fscore":
        _, income, balance, financing = fscore_periods(cutoff.date())
        tables = {"income": income, "parent_balance": balance, "financing": financing}
    elif strategy == "cashflow":
        _, income, cashflow = reporting_periods(cutoff.date())
        tables = {"income": income, "cashflow": cashflow}
    else:
        return {}

    reports = [statement_input_status(statements, period, kind, cutoff)
               for kind, periods in tables.items() for period in sorted(periods, reverse=True)]
    if strategy != "dividend":
        valuation = statement_input_status(statements, day, "valuation", cutoff,
                                           research_root=args.fundamentals / "statements-research")
        reports.append(valuation)
    return {"statementInputs": {"cutoff": cutoff.isoformat(), "reports": reports,
                                "hasDistributionRecords": bool(dividend_rows) if strategy == "dividend" else None,
                                "industryObservedAt": industry_stamp["observedAt"] if industry_stamp else None}}


if diagnosis_executor in financial_keys:
    stocks=result[diagnosis_key]
    found=[row for row in stocks if row["code"] in diagnosis_symbols]
    criteria={}
    values={}
    for (key,code),trace in financial_traces.items():
        if key!=diagnosis_key:
            continue
        pairs={}
        values[code]=pairs
        for criterion,value in zip(trace.criteria,trace.row(0,number)):
            key=(criterion["stage"],criterion["label"],criterion.get("operator"))
            criteria.setdefault(key,criterion)
            pairs[key]=value
    for row in found:
        row["conditionValues"]=pool.row(idx[row["code"]],number)+[
            values.get(row["code"],{}).get(key,(None,None,None)) for key in criteria]
    coverage_row = coverages[diagnosis_key]
    inputs = statement_diagnosis(diagnosis_executor) if coverage_row["status"] == "missing" else {}
    print(json.dumps(dict(date=day,version=diagnosis_key+"-v1",criteria=pool.criteria+list(criteria.values()),
                     coverage=coverage_row,stocks=found,dataGaps=diagnosis_gaps,**inputs),
                     ensure_ascii=False,allow_nan=False,separators=(",",":")))
    raise SystemExit(0)

for key in output_financial:
    attach_financial_entry_checks(key, result.get(key, ()))

emit_boards({key:dict(date=day,version=key+"-"+(declared[key][0] if key in declared else "v1"),
                           generated=filing_cutoff.isoformat() if args.opening_session else day,coverage=coverages[key],stocks=stocks,
                           picks=[s["code"] for s in stocks if "可买入" in s["events"]][:10])
                  for key,stocks in result.items() if key in catalog_keys})
