"""Fixed local adapter checks. Return counts without provider content."""
from datetime import date
import math

from .envelope import envelope, now_iso, unavailable


def present(value):
    return ((isinstance(value, date) and value==value)
            or (isinstance(value, str) and value.strip() not in ("", "-", "--", "nan", "None"))
            or (type(value) in (float, int) and math.isfinite(value)))


def check_adapter(g, args):
    stamp=now_iso(g.now())
    if not isinstance(args,dict) or set(args)!={"adapter"} or not isinstance(args["adapter"],str):
        return unavailable(stamp,"未知样本")
    key=args["adapter"]
    start,end=date(2025,3,31),date(2025,4,10)
    checks={
        "sse": (lambda:g.risk.sources.sh_names(), ("code","name")),
        "szse": (lambda:g.risk.sources.sz_names(), ("code","name")),
        "cninfo": (lambda:g.news_sources.announcements("600519",category="",start=start,end=end,limit=2)[1], ("date","title")),
        "cls": (lambda:g.news_sources.flash_cls(), ("标题",)),
        "sina": (lambda:g.sources.sina_daily("sh600519",start,end,""), ("date","close")),
        "tencent": (lambda:g.sources.tencent_quotes(["sh600519","sh000001"]).values(), ("name","price")),
        "eastmoney": (lambda:g.company_sources.search("600519",2), ("code","name")),
        "csi": (lambda:g.company_sources.index_constituents("000300"), ("指数代码","成分券代码")),
        "ths": (lambda:g.company_sources.profit_forecast_ths("600519","预测年报每股收益"), ("年度","均值")),
        "baidu": (lambda:g.company_sources.baidu_valuation("600519","市盈率(TTM)","近一年"), ("date","value")),
        "legu": (lambda:g.company_sources.index_valuation("沪深300"), ("日期","指数")),
    }
    stale=False
    status="ok"
    try:
        if key=="hf_local":
            from .history_coverage import inventory
            data = inventory(stamp[:10])
            full = all(data[k]["days"] == data["total"] for k in ("books", "profile", "flow"))
            return envelope("ok" if full else "partial", as_of=stamp, data=data)
        if key=="hkex":
            response=g.public.hk_announcements(dict(code="00700.HK",start="2025-03-01",end="2025-04-30",limit=2))
            rows,fields=response["data"]["announcements"],("id","title")
            status,stale=response["status"],response.get("stale",False)
            stamp=response["as_of"]
        elif key in checks:
            load,fields=checks[key]
            rows=load()
        else:
            return unavailable(stamp,"未知样本")
        count=sum(1 for row in rows if isinstance(row,dict) and all(present(row.get(f)) for f in fields))
        return envelope(status,as_of=stamp,stale=stale,data={"count":count})
    except Exception as exc:
        from .public_data import failure_hint
        return unavailable(stamp,failure_hint(exc))
