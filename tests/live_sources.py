"""Opt-in public data smoke checks. Records provider and observation, never credentials."""
import concurrent.futures as cf
from datetime import datetime
import json, os, sys, time
from pathlib import Path

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from start import python_paths,environment,HOME,ROOT
assert HOME!=ROOT and HOME.resolve()==HOME, "Set CHIVESMCP_HOME to an isolated test directory"
HOME.mkdir(exist_ok=True)
os.environ.update(environment(0,0))
sys.path[:0]=python_paths()
from chives_data.daemon import GatewayDaemon
from chives_data.mcp_server import forward_call
date="2025-04-03"
probes={
 8:("sec_filings",dict(code="320193")),
 14:("fred",dict(code="DGS10")),31:("yahoo_daily",dict(code="AAPL")),
 37:("xueqiu",dict(code="贵州茅台")),38:("zhihu",dict(code="半导体")),
 3:("bse_codes",{}),6:("cn_futures_daily",dict(market="SHFE",code="CU",date=date)),
 7:("sge_gold",dict(code="Au99.99")),9:("cftc_positions",dict(code="067651")),
 10:("cn_property_activity",{}),11:("world_bank_wdi",dict(code="NY.GDP.MKTP.CD",market="CHN")),
 15:("us_sofr",{}),16:("hk_hibor",{}),
 17:("ecb_fx",dict(code="USD")),18:("bis_house_prices",dict(code="HK")),
 19:("oecd_house_prices",dict(code="USA")),20:("eurostat_hicp",{}),
 21:("us_cpi",{}),22:("us_housing_starts",{}),23:("eia_petroleum",dict(code="WTI")),
 24:("us_house_prices",dict(code="USA")),25:("us_treasury_curve",{}),
 26:("hk_retail_property",{}),34:("cn_stock_eod",dict(code="600519.SH",date=date)),
}
def one(key):
    dataset,extra=probes[key]
    params=dict(dataset=dataset,limit=2,**extra)
    started=time.monotonic()
    row=dict(version=(root/"VERSION").read_text().strip(),at=datetime.now().astimezone().isoformat(),
        tool="public_market_data",args=params)
    try:
        result=forward_call(row["tool"],params,port=daemon.port,timeout=48)
        row["result"]=result
    except Exception as err:
        row["error"]=type(err).__name__
    row["seconds"]=round(time.monotonic()-started,3)
    key=f"F{key:02}"
    (HOME/(key+".json")).write_text(json.dumps(row,ensure_ascii=False,indent=2),encoding="utf8")
    print(key,row.get("result",{}).get("status","error"),row["seconds"],flush=True)
if __name__=="__main__":
    daemon=GatewayDaemon(port=0)
    daemon.start()
    try:
        with cf.ThreadPoolExecutor(3) as pool:
            list(pool.map(one,map(int,sys.argv[1:]) if sys.argv[1:] else probes))
    finally:
        daemon.stop()
