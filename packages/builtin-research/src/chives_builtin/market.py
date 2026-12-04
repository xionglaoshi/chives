"""Chives market tools. Open the relevant Yahoo module only when requested."""
import csv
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


@server.tool()
async def macro_series(series: Literal["DGS3MO", "DGS2", "DGS5", "DGS10", "DGS30", "FEDFUNDS", "CPIAUCSL", "UNRATE", "GDP"],
                       start: date | None = None, end: date | None = None) -> dict:
    """从圣路易斯联储 FRED 读取国债收益率、政策利率、CPI、失业率或 GDP 的带日期历史序列。"""
    until = end or date.today()
    since = start or until - timedelta(days=366)
    if since > until or (until - since).days > 3660:
        raise ValueError("请选择十年以内的有效日期区间")
    async with httpx.AsyncClient(timeout=25, follow_redirects=True) as client:
        response = await client.get("https://fred.stlouisfed.org/graph/fredgraph.csv",
                                    params={"id": series, "cosd": since.isoformat(), "coed": until.isoformat()})
        response.raise_for_status()
    reader = csv.DictReader(StringIO(response.text))
    if series not in (reader.fieldnames or []):
        raise ValueError("FRED 暂未返回该序列")
    rows = [{"date": row[reader.fieldnames[0]], "value": float(row[series])}
            for row in reader if row[series] not in ("", ".")]
    unit = {"CPIAUCSL": "指数（1982–84=100）", "GDP": "十亿美元，季调年率"}.get(series, "%")
    return {"series": series, "unit": unit, "source": f"https://fred.stlouisfed.org/series/{series}", "observations": rows}


if __name__ == "__main__":
    server.run(transport="stdio")
