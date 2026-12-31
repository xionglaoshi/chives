"""MCP market forwarding and private, host-side Bot creation."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from functools import partial
import argparse
import asyncio
import http.client
import json
import logging
import os
import socket
import sys
import urllib.error
import urllib.request
from datetime import datetime
from typing import Any

import mcp.types as types
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server

from . import __version__, config, schemas
from .envelope import now_iso, unavailable

logger = logging.getLogger(__name__)
SERVER_NAME = "cn_market"
STARTUP_MESSAGE = "数据服务没有启动"
TIMEOUT_MESSAGE = "数据服务这次响应太慢，请约 1 分钟后再试"
#: Must exceed the daemon's CALL_BUDGET_SECONDS (40 s) and stay under dsh's 60 s MCP limit.
CALL_TIMEOUT_SECONDS = 55.0
# Leave the default executor available for leases and answers during slow quotes.
_QUOTES = ThreadPoolExecutor(max_workers=4, thread_name_prefix="chives-quote")


def _opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _base_url(host: str, port: int) -> str:
    return f"http://{host}:{port}"


def fetch_tools(host: str = config.DEFAULT_HOST, port: int = config.DEFAULT_PORT, timeout: float = 3.0) -> list[dict[str, Any]]:
    """Read the tool list from the daemon; fall back to the packaged static list."""
    url = _base_url(host, port) + "/v1/tools"
    try:
        with _opener().open(urllib.request.Request(url, method="GET"), timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
        tools = payload.get("tools") if isinstance(payload, dict) else None
        if isinstance(tools, list) and tools:
            return tools
    except (urllib.error.URLError, OSError, ValueError, TimeoutError):
        logger.info("tool list unavailable; using the static list")
    return schemas.static_tools()


def forward_call(
    tool: str,
    args: dict[str, Any] | None,
    *,
    host: str = config.DEFAULT_HOST,
    port: int = config.DEFAULT_PORT,
    timeout: float = CALL_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Forward one call. A missing daemon yields the uniform unavailable envelope."""
    body = json.dumps({"tool": tool, "args": args or {}}, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        _base_url(host, port) + "/v1/call",
        data=body,
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    try:
        with _opener().open(request, timeout=timeout) as response:
            raw = response.read()
    except (TimeoutError, socket.timeout):
        # The daemon is up but slower than this call allows (it answers within
        # CALL_BUDGET_SECONDS, so this should be rare): do not claim it is down.
        return unavailable(now_iso(datetime.now(config.CN_TZ)), TIMEOUT_MESSAGE)
    except (http.client.HTTPException, urllib.error.HTTPError):
        return unavailable(now_iso(datetime.now(config.CN_TZ)), "本机数据服务响应异常或传输中断，请稍后再试")
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, (TimeoutError, socket.timeout)):
            return unavailable(now_iso(datetime.now(config.CN_TZ)), TIMEOUT_MESSAGE)
        return unavailable(now_iso(datetime.now(config.CN_TZ)), STARTUP_MESSAGE)
    except OSError:
        return unavailable(now_iso(datetime.now(config.CN_TZ)), STARTUP_MESSAGE)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return unavailable(now_iso(datetime.now(config.CN_TZ)), "数据服务返回了无法识别的内容，请稍后再试")
    if not isinstance(payload, dict):
        return unavailable(now_iso(datetime.now(config.CN_TZ)), "数据服务返回了无法识别的内容，请稍后再试")
    return payload


def _result(payload: dict[str, Any]) -> types.CallToolResult:
    text = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], isError=False)


def build_server(
    tools: list[dict[str, Any]],
    *,
    host: str = config.DEFAULT_HOST,
    port: int = config.DEFAULT_PORT,
    call_timeout: float = CALL_TIMEOUT_SECONDS,
) -> Server:
    server: Server = Server(SERVER_NAME, version=__version__)
    desk = os.environ.get('CHIVES_MARKET_DESK', '')
    common = {'market_quote', 'market_bars', 'company_search', 'public_market_data'}
    by_desk = {
        'wave_fund': {'market_quote', 'market_bars', 'company_search', 'market_intraday', 'market_overview', 'market_sectors', 'market_fund_flow', 'market_limit_pool', 'news', 'company_financials', 'company_announcements', 'company_profile', 'policy_events'},
        'hqr': common | {'market_overview', 'market_limit_pool', 'market_trading_activity'},
        'mmo': common | {'market_intraday', 'market_trading_activity'},
        'ceo': common | {'market_global', 'market_overview', 'news', 'company_profile', 'company_announcements'},
        'analyst': common | {'company_profile', 'company_financials', 'company_valuation', 'company_consensus', 'company_reports', 'company_earnings', 'company_holders', 'company_announcements'},
        'cro': common | {'market_global', 'market_sectors', 'market_fund_flow', 'market_limit_pool', 'market_trading_activity','market_overview','company_financials', 'company_announcements', 'news', 'company_holders'},
        'cio': common | {'market_global', 'market_overview', 'market_movers', 'market_limit_pool','market_sectors', 'market_fund_flow', 'market_northbound','news','company_financials','company_announcements','company_profile','company_holders'},
    }
    for role in ('wave_fund', 'hqr', 'mmo', 'cio', 'cro'):
        by_desk[role].add('market_history_factors')
    director_tools = {'market_macro', 'policy_events', 'company_risk'}
    for director in ('cio', 'cro'):
        by_desk[director].update(director_tools)
    allowed = by_desk.get(desk, by_desk['wave_fund'] if desk.endswith('_fund') else None) if desk else None
    if requested := os.environ.get('CHIVES_MCP_ONLY'):
        chosen = set(requested.split(','))
        allowed = chosen if allowed is None else allowed & chosen
    tool_objects = [
        types.Tool(
            name=str(tool["name"]),
            description=str(tool.get("description", "")),
            inputSchema=tool.get("inputSchema") or {"type": "object"},
            annotations=types.ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=True),
        )
        for tool in tools
        if isinstance(tool, dict) and tool.get("name") and (allowed is None or tool["name"] in allowed)
    ]

    home=os.getenv('CHIVES_MCP_WORKBENCH')
    agent=os.getenv('CHIVES_MCP_ASSIST','')
    native=os.getenv('CHIVES_MCP_HERMES_ASSETS')=='1'
    if native:
        tool_objects=[]
        allowed=set()
    local=set()
    if home and not desk and not os.environ.get('CHIVES_MCP_ONLY'):
        from . import workbench_tools
        for entry in workbench_tools.tools(agent):
            if not native and not port and entry['name']!='chives_bot_studio':
                continue
            if native:
                if entry['name']!='chives_task_tool':continue
                entry['inputSchema']['properties'].pop('lease')
                entry['inputSchema']['required'].remove('lease')
                entry['description']='使用当前工作台任务的 id，传 tool=list 和 arguments={} 查看可用岗位工具，再按授权执行。'
            local.add(entry['name'])
            read=entry['name'] not in ('chives_bot_studio','chives_next_task','chives_answer','chives_task_tool')
            tool_objects.append(types.Tool(**entry,annotations=types.ToolAnnotations(readOnlyHint=read,
                destructiveHint=entry["name"]=="chives_bot_studio",idempotentHint=read,openWorldHint=read or entry["name"]=="chives_bot_studio")))

    @server.list_tools()
    async def list_tools() -> list[types.Tool]:
        return tool_objects

    async def call_tool_handler(request: types.CallToolRequest) -> types.ServerResult:
        if request.params.name in local and home:
            from pathlib import Path
            try:
                args=dict(request.params.arguments or {})
                if native:
                    args['lease']=args['id']
                if request.params.name=="chives_next_task":
                    seconds=args.pop("wait_seconds",0)
                    if args or type(seconds) is not int or not 0<=seconds<=25:
                        raise ValueError("invalid wait")
                    if seconds:
                        # Cancellation while waiting must not take a lease in a background thread.
                        state=await workbench_tools.wait_task(Path(home),agent,seconds)
                        if not state["available"]:
                            return types.ServerResult(_result({"empty":True}))
                data=await asyncio.to_thread(workbench_tools.call,Path(home),agent,request.params.name,args)
                return types.ServerResult(_result(data))
            except Exception as error:
                message="请检查本机工作台、所选宿主及任务是否仍有效。"
                if request.params.name=="chives_bot_studio":
                    message="宿主建档未完成。请用原 id 执行 read 核对状态，勿重复提交。"
                    if isinstance(error,ValueError) and str(error):
                        message=str(error)[:500]
                if (request.params.name=="chives_bot" and isinstance(error,urllib.error.HTTPError)
                        and error.code==400 and (request.params.arguments or {}).get("holdings") is True):
                    message="持仓页码无效或上报已更新。请丢弃旧页，仅传 uid、bot 和 holdings=true 从首页重读。"
                return types.ServerResult(types.CallToolResult(isError=True,content=[types.TextContent(type="text",text=message)]))
        if allowed is not None and request.params.name not in allowed:
            return types.ServerResult(_result(unavailable(now_iso(datetime.now(config.CN_TZ)), "该岗位未获此行情工具授权")))
        try:
            query = partial(forward_call,
                request.params.name,
                request.params.arguments or {},
                host=host,
                port=port,
                timeout=call_timeout,
            )
            # Count time spent waiting for a worker against the same MCP deadline.
            async with asyncio.timeout(call_timeout):
                payload = await asyncio.get_running_loop().run_in_executor(_QUOTES, query)
        except TimeoutError:
            payload = unavailable(now_iso(datetime.now(config.CN_TZ)), TIMEOUT_MESSAGE)
        except Exception:  # protocol errors must not escape the forwarding layer
            logger.exception("forwarding failed")
            payload = unavailable(now_iso(datetime.now(config.CN_TZ)), "数据服务没有启动")
        return types.ServerResult(_result(payload))

    server.request_handlers[types.CallToolRequest] = call_tool_handler
    return server


async def serve(host: str, port: int) -> int:
    tools = [] if not port or os.getenv('CHIVES_MCP_HERMES_ASSETS')=='1' else fetch_tools(host, port)
    server = build_server(tools, host=host, port=port)
    init_options = server.create_initialization_options()
    async with stdio_server() as (read_stream, write_stream):
        await server.run(read_stream, write_stream, init_options, raise_exceptions=False)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="cn-market-mcp", description="MCP forwarding layer for chives-data")
    parser.add_argument("--host", default=config.DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=config.DEFAULT_PORT)
    parser.add_argument("--only", help="comma-separated subset of local market tools")
    parsed = parser.parse_args(argv)
    if parsed.only:
        os.environ['CHIVES_MCP_ONLY'] = parsed.only
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    return asyncio.run(serve(parsed.host, parsed.port))


if __name__ == "__main__":
    raise SystemExit(main())
