"""Prepare lagged main-board references for scripts/pack-intraday.py."""

import argparse
import pathlib
import duckdb
import sqlite3
import pyarrow as pa

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("daily", type=pathlib.Path)
p.add_argument("reference", type=pathlib.Path)
p.add_argument("output", type=pathlib.Path)
p.add_argument("--archive", help="unadjusted daily Parquet file or glob")
p.add_argument(
    "--from-day", required=True, help="include at least 25 pre-sample sessions"
)
args = p.parse_args()
t = args.output.parent
q = args.reference
c = duckdb.connect(
    ":memory:",
    config={"threads": 3, "memory_limit": "1400MB", "temp_directory": str(t / "duck")},
)
db = sqlite3.connect(args.daily.resolve().as_uri() + "?mode=ro", uri=True)
dates = [
    x[0]
    for x in db.execute(
        "select date from calendar where date  >= ? order by date", (args.from_day,)
    )
]
cal = pa.table({"date": dates, "n": list(range(len(dates)))})
c.execute("create table daily(code varchar,d date,v bigint,px double)")
cur = db.execute(
    "select substr(code,1,6),date,volume,close from bars where date>=? and (code glob '60????.SH' or code glob '00????.SZ')",
    (args.from_day,),
)
while True:
    b = cur.fetchmany(100000)
    if not b:
        break
    a = pa.table(dict(zip(["code", "d", "v", "px"], zip(*b))))
    c.execute("insert into daily select * from a")
if args.archive:
    c.execute(
        """insert into daily
    select stock_code, date::date, round(volume), round(close,2)
    from read_parquet(?) a anti join daily on a.stock_code=daily.code and a.date=daily.d
    where date>=?::date and left(stock_code,2) in ('00','60')
    qualify row_number() over(partition by stock_code,date order by volume desc)=1
 """,
        [args.archive, args.from_day],
    )
c.execute(
    """create table ref as with raw as (
select left(l.symbol,6) as code,l.date as d, n,
 l.ref_prev_close as prev,l.limit_up as up,l.limit_down as lo,l.limit_uncertain as uncertain,l.is_st_used as st,
 l.close_at_up as sealed,l.hit_up as hit,c.total_shares as total,c.float_shares as floating
 from read_parquet(?) l left join read_parquet(?) c using(symbol,date)
 inner join cal on l.date=cal.date::date where left(l.symbol,2) in ('00','60')
), data as (
select raw.*,daily.v,daily.px from raw left join daily using(code,d)
)
select code,d,n,prev,up,lo,uncertain,st,
 if(lag(n) over w=n-1,lag(total) over w,null) as total,if(lag(n) over w=n-1,lag(floating) over w,null) as floating,
 avg(v) over w5 as adv,
 countif(v>0) over w5 as nv,
 n-max(case when sealed and not uncertain then n end) over w25 as sealed_age,
 n-max(case when hit and not uncertain then n end) over w25 as hit_age,
 count(n) over w20 as prior,
 countif(uncertain) over w20 as unsure,
 px,v
from data window w as (partition by code order by n),
 w5 as (partition by code order by n range between 5 preceding and 1 preceding),
 w25 as (partition by code order by n range between 25 preceding and 1 preceding),
 w20 as (partition by code order by n range between 20 preceding and 1 preceding)
""",
    [str(q / "price_limits/20*.parquet"), str(q / "share_capital_daily/20*.parquet")],
)
print(
    c.execute(
        "select count(*),min(d),max(d),countif(hit_age<=20),countif(sealed_age<=20) from ref"
    ).fetchall(),
    flush=True,
)
c.execute(
    "copy (select * from ref order by d,code) to ? (format parquet,compression zstd,row_group_size 50000)",
    [str(args.output)],
)
