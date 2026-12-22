"""Opt-in provider checks for the adapters outside public_market_data."""
from live_sources import HOME,root,cf,time,datetime,json,sys
from datetime import date
import asyncio
from chives_data.service import GatewayService
from chives_data.public_data import failure_hint
from chives_data.risk_service import RiskSources

g=GatewayService()
r=RiskSources(g.governor)
c=g.company_sources
start=date(2025,3,31)
end=date(2025,4,10)
checks={
 1:("sh_names",r.sh_names),2:("sz_names",r.sz_names),
 4:("HKEX 00700.HK",lambda:g.public.hk_announcements(dict(code='00700.HK',start='2025-03-01',end='2025-04-30',limit=2))['data']['announcements']),
 12:("cninfo 600519",lambda:g.news_sources.announcements("600519",category="",start=start,end=end,limit=2)[1]),
 27:("flash_cls",g.news_sources.flash_cls),
 28:("sina_daily sh600519",lambda:g.sources.sina_daily('sh600519',start,end,'')),
 29:("tencent_quotes",lambda:g.sources.tencent_quotes(['sh600519','sh000001'])),
 30:("eastmoney search",lambda:c.search('600519',2)),
 32:("index_constituents",lambda:c.index_constituents('000300')),
 33:("profit_forecast_ths",lambda:c.profit_forecast_ths('600519','预测年报每股收益')),
 35:("baidu_valuation",lambda:c.baidu_valuation('600519','市盈率(TTM)','近一年')),
 36:("index_valuation",lambda:c.index_valuation('沪深300')),
}
def one(key):
    name,fn=checks[key]
    record=dict(version=(root/'VERSION').read_text().strip(),at=datetime.now().astimezone().isoformat(),tool=name)
    t=time.monotonic()
    try:
        data=fn()
        if isinstance(data,dict):
            data=list(data.values())
        record.update(status="sample" if data else "empty",count=len(data),rows=data[:3])
    except Exception as e:
        record.update(status=type(e).__name__,message=failure_hint(e))
    record.update(seconds=round(time.monotonic()-t,3))
    (HOME/f"F{key:02}.json").write_text(json.dumps(record,indent=2,default=str,ensure_ascii=False),encoding='utf8')
    print(key,name,record["status"],record.get("count",0),record.get("message",""),flush=True)
if __name__=='__main__':
    with cf.ThreadPoolExecutor(3) as pool:
        list(pool.map(one,map(int,sys.argv[1:]) if sys.argv[1:] else checks))
