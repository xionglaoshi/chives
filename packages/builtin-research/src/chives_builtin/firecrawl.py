"""Read-only access to Firecrawl's official hosted MCP; credentials stay server-side."""
import asyncio
import json
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from dotenv import dotenv_values
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client
from mcp.server.fastmcp import FastMCP

server = FastMCP("Chives Firecrawl")
ENDPOINT = "https://mcp.firecrawl.dev/v2/mcp"
READ_TOOLS = {"firecrawl_search", "firecrawl_scrape", "firecrawl_parse", "firecrawl_map",
              "firecrawl_crawl", "firecrawl_check_crawl_status", "firecrawl_extract",
              "alexandria_library_search", "alexandria_library_read",
              "firecrawl_alexandria_search", "firecrawl_alexandria_read"}


@asynccontextmanager
async def remote(*, use_credentials: bool = True):
    path = Path(os.getenv("DSH_FINANCE_SECRETS") or Path(sys.prefix).parent / "config/secrets.env")
    key = None
    if use_credentials:
        key = os.getenv("FIRECRAWL_API_KEY") or dotenv_values(path, interpolate=False).get("FIRECRAWL_API_KEY")
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    try:
        async with asyncio.timeout(100), streamablehttp_client(ENDPOINT, headers=headers) as (read, write, _):
            async with ClientSession(read, write) as session:
                await session.initialize()
                yield session
    except Exception:
        raise ValueError("Firecrawl 请求未完成，请检查网络、可用额度或密钥权限。") from None


async def available(session):
    tools = []
    cursor = None
    while True:
        page = await session.list_tools(cursor=cursor)
        tools.extend(t for t in page.tools if t.name in READ_TOOLS)
        cursor = page.nextCursor
        if not cursor:
            return tools


@server.tool()
async def firecrawl_tools() -> list[dict]:
    """查询当前 Firecrawl 权限可用的工具及参数。访客可用限额搜索、网页读取与解析。"""
    async with remote() as session:
        return [t.model_dump(include={"name", "description", "inputSchema"}) for t in await available(session)]


@server.tool()
async def firecrawl_read(tool: str, arguments: dict) -> dict:
    """按 firecrawl_tools 返回的参数查询公开网页或 Alexandria 数据。供应商可能按账号额度计费。"""
    if tool not in READ_TOOLS:
        raise ValueError("请选择 Firecrawl 的数据读取工具")
    async with remote() as session:
        if tool not in {t.name for t in await available(session)}:
            return {"available": False, "message": "当前账号或访客额度没有此工具。"}
        result = await session.call_tool(tool, arguments)
        return result.model_dump(mode="json", exclude_none=True)


@server.tool()
async def search_community(
    source: Literal["zhihu", "xueqiu"], query: str, limit: int = 5,
) -> dict:
    """免登录搜索知乎问答、专栏或雪球帖子。返回公开搜索索引中的标题、摘要和原文链接，不含全文与评论。"""
    keyword = query.strip()
    if not keyword or len(keyword) > 200 or not 1 <= limit <= 10:
        raise ValueError("请输入 1–200 字的关键词，结果条数须在 1–10 之间。")
    domain = {"zhihu": "zhihu.com", "xueqiu": "xueqiu.com"}[source]
    async with remote(use_credentials=False) as session:
        result = await session.call_tool("firecrawl_search", {
            "query": f"site:{domain} {keyword}",
            "objective": "Find publicly indexed community discussions and original links.",
            "sources": ["web"],
            "domainTools": False,
            "limit": limit,
        })
    if result.isError:
        raise ValueError("社区搜索暂不可用，请稍后重试或检查访客额度。")
    payload = result.structuredContent
    if not payload:
        body = next((part.text for part in result.content if part.type == "text"), "")
        try:
            payload = json.loads(body)
        except ValueError:
            raise ValueError("社区搜索返回了无法读取的结果。") from None
    if not isinstance(payload, dict) or payload.get("success") is False or not isinstance(payload.get("data"), dict):
        raise ValueError("社区搜索暂不可用，请稍后重试或检查访客额度。")

    hits = {}
    for item in payload["data"].get("web", []):
        url = urlsplit(item.get("url", ""))
        host = url.hostname or ""
        if url.scheme in {"http", "https"} and (host == domain or host.endswith("." + domain)):
            link = url.geturl()
            hits.setdefault(link, {
                "title": item.get("title", ""),
                "snippet": item.get("description", ""),
                "url": link,
            })
    return {"source": source, "coverage": "public_search_index", "results": list(hits.values())[:limit]}


if __name__ == "__main__":
    server.run(transport="stdio")
