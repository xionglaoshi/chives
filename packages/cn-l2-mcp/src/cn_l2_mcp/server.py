"""MCP server: China A-Share Level-2 Archive (DuckDB over Hugging Face)."""
from __future__ import annotations

import json
import logging
from typing import Any

import mcp.types as types
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server

from cn_l2_mcp import __version__, service
from cn_l2_mcp.service import envelope

logger = logging.getLogger(__name__)
SERVER_NAME = "China A-Share Level-2 Archive"

_STRING = {"type": "string"}
_DATE = {"type": "string", "description": "交易日 YYYY-MM-DD（也接受 YYYYMMDD）"}
_TIME = {"type": ["string", "null"], "description": "可选，HH:MM[:SS] 或 HHMMSS（北京时间）"}
_CODE = {"type": "string", "description": "证券代码：600519、600519.SH 或 000001.SZ"}
_COLUMNS = {"type": ["array", "null"], "items": {"type": "string"},
            "description": "可选，返回字段名（小写）；不传则用默认字段（价格已换算成 CNY）"}
_LIMIT = {"type": ["integer", "null"], "description": "最多返回行数（默认 200，最大 2000）"}

TOOLS = [
    types.Tool(name="cn_historical_factors", description="研究缓存中指定日期以前最近的日线动量、反转、开盘五分钟五档统计、流动性、波动、机构调研、质押、十大股东集中度、股东户数及按公告日查询的预告、快报和业绩报告。各项保留原始日期。",
               inputSchema={"type":"object","properties":{"date":_DATE,"code":_CODE},
                            "required":["date","code"],"additionalProperties":False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_opening_pressure", description="非商业研究用沪深开盘价差(bp)、五档不平衡和深度(股)，as_of 为上海当日可见时间。",
               inputSchema={"type":"object","properties":{"date":_DATE,"code":_CODE,"as_of":_TIME},
                            "required":["date","code","as_of"],"additionalProperties":False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_archive_info",
               description="China A-Share Level-2 Archive（Hugging Face gated, 6.61TB, 2017-2026）的说明：覆盖范围、三种流的字段/规模、"
                           "与 cn_market/cn_extra 的互补关系、多数据源复合查询建议、已知质量坑。先调用它了解怎么用。",
               inputSchema={"type": "object", "properties": {}, "additionalProperties": False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_quotes",
               description="通过 DuckDB 直接读 Hugging Face 的 A 股 Level-2 十档行情（行情.parquet，66 列），不下载整份文件。"
                           "给定交易日+代码可加时间窗（如 09:30 到 09:35）与字段裁剪，价格返回 CNY。"
                           "适合看盘中十档/价差/深度；日线/分钟/公告仍用 cn_market/cn_extra。全市场扫描慢，务必带 code。",
               inputSchema={"type": "object", "properties": {"date": _DATE, "code": _CODE, "start_time": _TIME,
                                                             "end_time": _TIME, "columns": _COLUMNS, "limit": _LIMIT},
                            "required": ["date", "code"], "additionalProperties": False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_trades",
               description="通过 DuckDB 读 A 股 Level-2 逐笔成交（逐笔成交.parquet）：time/trade_code/bs_flag/price/volume 等 12 列。"
                           "默认排除深市撤单（trade_code='C'）；可用 start_time/end_time/limit 收窄。带 code 过滤才能用 Parquet 统计裁剪。",
               inputSchema={"type": "object", "properties": {"date": _DATE, "code": _CODE, "start_time": _TIME,
                                                             "end_time": _TIME, "columns": _COLUMNS, "limit": _LIMIT,
                                                             "include_cancels": {"type": "boolean", "default": False,
                                                                                  "description": "是否包含 trade_code='C' 的深市撤单"}},
                            "required": ["date", "code"], "additionalProperties": False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_orders",
               description="通过 DuckDB 读 A 股 Level-2 逐笔委托（逐笔委托.parquet）：order_id/order_type/order_code(B/S)/price/volume 等 10 列。"
                           "注意上交所逐笔委托从 2021-07-23 才有；深沪撤单编码不同。",
               inputSchema={"type": "object", "properties": {"date": _DATE, "code": _CODE, "start_time": _TIME,
                                                             "end_time": _TIME, "columns": _COLUMNS, "limit": _LIMIT},
                            "required": ["date", "code"], "additionalProperties": False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_opening_snapshot",
               description="取某只证券某个交易日 09:30:00–09:35:00 内的最早时刻的五档快照，同刻重复会标记为部分可用。"
                           "用于盘口/封单/开盘买入模拟的开盘证据；价格 CNY。若需全市场当日全部快照，请用日度派生小表（后续接入）。",
               inputSchema={"type": "object", "properties": {"date": _DATE, "code": _CODE},
                            "required": ["date", "code"], "additionalProperties": False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
    types.Tool(name="cn_l2_moneyflow",
               description="从逐笔成交聚合日度资金流（最多 30 个自然日/次）：按单笔成交额分 small<5万 / mid 5-20万 / large 20-100万 / xlarge≥100万，"
                           "按 bs_flag 主动买卖统计买入卖出额，返回 amount、buy/sell_amount、4 档 buy/sell、main_net 与 main_net_ratio。"
                           "优先读取本地派生表，缺日包时在线聚合。open_ 为开盘五分钟分档，多市场重码须指定交易所。",
               inputSchema={"type": "object", "properties": {"code": _CODE, "start_date": _DATE, "end_date": _DATE},
                            "required": ["code", "start_date", "end_date"], "additionalProperties": False},
               annotations=types.ToolAnnotations(readOnlyHint=True)),
]


def _result(payload: dict[str, Any]) -> types.CallToolResult:
    text = json.dumps(payload, ensure_ascii=False, allow_nan=False, default=str)
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], isError=not payload.get("ok", False))


def _argument_error(message: str) -> dict[str, Any]:
    return envelope("error", error_code="invalid_argument", error_message=message)


def dispatch(name: str, arguments: dict[str, Any] | None) -> dict[str, Any]:
    args = arguments or {}
    try:
        if name == "cn_historical_factors":
            return service.historical_factors(args.get("date"), args.get("code"))
        if name == "cn_l2_opening_pressure":
            return service.opening_pressure(args.get("date"), args.get("code"), args.get("as_of"))
        if name == "cn_l2_archive_info":
            return service.archive_info()
        if name == "cn_l2_quotes":
            return service.quotes(args.get("date"), args.get("code"), args.get("start_time"), args.get("end_time"),
                                  args.get("columns"), args.get("limit"))
        if name == "cn_l2_trades":
            return service.trades(args.get("date"), args.get("code"), args.get("start_time"), args.get("end_time"),
                                  args.get("columns"), args.get("limit"), bool(args.get("include_cancels", False)))
        if name == "cn_l2_orders":
            return service.orders(args.get("date"), args.get("code"), args.get("start_time"), args.get("end_time"),
                                  args.get("columns"), args.get("limit"))
        if name == "cn_l2_opening_snapshot":
            return service.opening_snapshot(args.get("date"), args.get("code"))
        if name == "cn_l2_moneyflow":
            return service.moneyflow(args.get("code"), args.get("start_date"), args.get("end_date"))
        return envelope("error", error_code="unknown_tool", error_message=f"unknown tool: {name}")
    except ValueError as exc:
        return _argument_error(str(exc))
    except Exception as exc:  # keep stdout protocol-only
        logger.error("cn_l2 %s failed: %s", name, type(exc).__name__)
        return envelope("error", error_code="internal_error",
                        error_message=f"{type(exc).__name__}: 数据读取失败，请检查权限、缓存和网络")


def create_server() -> Server:
    server: Server = Server(SERVER_NAME, version=__version__)

    @server.list_tools()
    async def list_tools() -> list[types.Tool]:
        return TOOLS

    async def call_tool_handler(request: types.CallToolRequest) -> types.ServerResult:
        name = request.params.name
        try:
            payload = dispatch(name, request.params.arguments)
        except Exception as exc:
            logger.exception("unexpected cn_l2 error %s", name)
            payload = envelope("error", error_code="internal_error", error_message=type(exc).__name__)
        return types.ServerResult(_result(payload))

    server.request_handlers[types.CallToolRequest] = call_tool_handler
    return server


async def serve() -> int:
    server = create_server()
    init_options = server.create_initialization_options()
    async with stdio_server() as (read_stream, write_stream):
        await server.run(read_stream, write_stream, init_options, raise_exceptions=False)
    return 0
