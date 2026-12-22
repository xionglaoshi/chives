"""Chives market tools. Open the relevant Yahoo module only when requested."""
import csv
import math
from datetime import date, timedelta
from functools import lru_cache
from importlib import import_module
from io import StringIO
from typing import Literal

import httpx
from mcp.server.fastmcp import FastMCP

server = FastMCP("Chives Market Data")
Group = Literal["price", "fundamentals", "analysis", "market"]
GROUPS = ("price", "fundamentals", "analysis", "market")


@lru_cache
def provider(group: Group):
    if group not in GROUPS:
        raise ValueError("未知的 Yahoo Finance 工具组")
    return import_module(f".yf_{group}_mcp_server", __package__).mcp


@server.tool()
async def yahoo_tools(group: Group) -> list[dict]:
    """列出 Yahoo 工具及参数。price 行情分红，fundamentals 财报，analysis 分析师与股东，market 筛选与日历。"""
    tools = await provider(group).list_tools()
    return [tool.model_dump(include={"name", "description", "inputSchema"}) for tool in tools]


@server.tool()
async def yahoo_query(group: Group, tool: str, arguments: dict) -> dict:
    """执行 yahoo_tools 中列出的只读工具。保留上游报告的市场、日期、单位和缺失值。"""
    service = provider(group)
    if tool not in {item.name for item in await service.list_tools()}:
        raise ValueError("请从 yahoo_tools 中选择工具")
    result = await service.call_tool(tool, arguments)
    if isinstance(result, tuple):
        return result[1]
    if isinstance(result, dict):
        return result
    return {"content": [item.model_dump(mode="json") for item in result]}


@server.tool()
def option_chain(ticker: str, expiration: date | None = None) -> dict:
    """查询 Yahoo 可用期权到期日，传入其中一天可取得看涨和看跌合约、报价及隐含波动率。合约代码可用 price 工具查历史行情。"""
    from yfinance import Ticker
    from ._yf_common import boundary, serialize_records

    stock = Ticker(boundary(ticker)[1])
    dates = list(stock.options)
    result = {"source": "Yahoo Finance", "ticker": ticker, "expirations": dates}
    if expiration is not None:
        day = expiration.isoformat()
        if day not in dates:
            raise ValueError("供应商没有该到期日的合约")
        chain = stock.option_chain(day)
        result.update(expiration=day, calls=serialize_records(chain.calls), puts=serialize_records(chain.puts))
    return result


def _fred_table(content:bytes, series:str, since:date, until:date) -> list[dict]:
    from lxml import html
    if not content or len(content)>8_000_000:
        raise ValueError("FRED 数据表大小异常")
    doc=html.fromstring(content)
    ids=doc.xpath("//tr[th[normalize-space(.)='Series ID']]/td")
    table=doc.xpath("//table[@id='data-table-observations']")
    extra=doc.xpath("//div[@id='extra-rows']")
    if len(ids)!=1 or ids[0].text_content().strip()!=series or len(table)!=1 or len(extra)!=1:
        raise ValueError("无法核对 FRED 序列或完整表格")
    if [x.text_content().strip() for x in table[0].xpath("./thead/tr/th")]!=["DATE","VALUE"]:
        raise ValueError("FRED 列名变化")
    cells=[[x.text_content().strip() for x in row.xpath("./th|./td")] for row in table[0].xpath("./tbody/tr")]
    # FRED displays only the first block without JavaScript. Parse the rest as inert text.
    head,*tail=extra[0].text_content().split("#")
    if head.strip():
        raise ValueError("FRED 续表格式异常")
    cells.extend([v.strip() for v in item.split("|")] for item in tail)
    rows=[]
    previous=None
    for label,raw in cells:
        day=date.fromisoformat(label)
        if previous is not None and day<=previous:
            raise ValueError("FRED 观察日重复或倒序")
        previous=day
        if not since<=day<=until or raw in ("","."):
            continue
        value=float(raw)
        if not math.isfinite(value):
            raise ValueError("FRED 观测值异常")
        rows.append({"date":day.isoformat(),"value":value})
    if not cells:
        raise ValueError("FRED 未返回数据表")
    return rows


@server.tool()
async def macro_series(series: Literal["DGS3MO", "DGS2", "DGS5", "DGS10", "DGS30", "FEDFUNDS", "CPIAUCSL", "UNRATE", "GDP"],
                       start: date | None = None, end: date | None = None) -> dict:
    """从圣路易斯联储 FRED 读取国债收益率、政策利率、CPI、失业率或 GDP 的带日期历史序列。"""
    until = end or date.today()
    since = start or until - timedelta(days=366)
    if since > until or (until - since).days > 3660:
        raise ValueError("请选择十年以内的有效日期区间")
    if series not in {"DGS3MO","DGS2","DGS5","DGS10","DGS30","FEDFUNDS","CPIAUCSL","UNRATE","GDP"}:
        raise ValueError("不支持的 FRED 序列")
    source=f"https://fred.stlouisfed.org/data/{series}"
    async with httpx.AsyncClient(timeout=12,follow_redirects=True) as client:
        try:
            response=await client.get(source)
            response.raise_for_status()
            rows=_fred_table(response.content,series,since,until)
        except (ValueError,httpx.HTTPError) as error:
            if isinstance(error,httpx.HTTPStatusError) and error.response.status_code in (401,403,429):
                raise
            response=await client.get("https://fred.stlouisfed.org/graph/fredgraph.csv",
                                      params={"id":series,"cosd":since.isoformat(),"coed":until.isoformat()})
            response.raise_for_status()
            reader=csv.DictReader(StringIO(response.text))
            if series not in (reader.fieldnames or []):
                raise ValueError("FRED 暂未返回该序列")
            rows=[]
            for row in reader:
                day=date.fromisoformat(row[reader.fieldnames[0]])
                if since<=day<=until and row[series] not in ("","."):
                    value=float(row[series])
                    if not math.isfinite(value):
                        raise ValueError("FRED 观测值异常")
                    rows.append({"date":day.isoformat(),"value":value})
            source=str(response.url)
    unit = {"CPIAUCSL": "指数（1982–84=100）", "GDP": "十亿美元，季调年率"}.get(series, "%")
    return {"series": series, "unit": unit, "source": source, "observations": rows}


if __name__ == "__main__":
    server.run(transport="stdio")
