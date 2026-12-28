"""Open a registered research MCP on demand for the Chives coordinator."""
import asyncio
import json
import os
from contextlib import asynccontextmanager
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class ResearchBridge:
    def __init__(self, declarations):
        self.workers = {}
        self.schemas = {}
        self.inflight = {}
        self.servers = {s['name']: s for s in declarations}

    @asynccontextmanager
    async def connect(self, name):
        if name not in self.servers:
            raise ValueError('未登记该研究接口')
        spec = self.servers[name]
        params = StdioServerParameters(command=spec['command'], args=spec['args'],
                                      env={**{k:os.environ[k] for k in ('PYTHONUTF8','PYTHONIOENCODING') if k in os.environ},
                                           **{p['name']: p['value'] for p in spec.get('env', [])}})
        async with stdio_client(params) as streams, ClientSession(*streams) as session:
            await session.initialize()
            yield session

    def reusable(self, name):
        # External providers must revalidate their grant on every call.
        return name in {"cn_research", "cn_extra", "cn_l2", "yahoo_finance"} and os.getenv("CHIVES_RESEARCH_REUSE") != "0"

    async def close(self):
        tasks = [task for task, _ in self.workers.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.workers.clear()
        self.schemas.clear()

    async def serve(self, name, queue):
        # The same coroutine owns both ends of the SDK's AnyIO cancel scopes.
        try:
            async with self.connect(name) as session:
                while True:
                    fn, reply = await queue.get()
                    if reply.done():
                        continue
                    try:
                        value = await fn(session)
                    except Exception as exc:
                        if not reply.done():
                            reply.set_exception(exc)
                        return
                    if not reply.done():
                        reply.set_result(value)
        finally:
            self.schemas.pop(name, None)
            if name in self.workers and self.workers[name][0] is asyncio.current_task():
                del self.workers[name]

    async def invoke(self, name, fn):
        if not self.reusable(name):
            async with self.connect(name) as session:
                return await fn(session)
        if name not in self.workers:
            queue = asyncio.Queue()
            self.workers[name] = asyncio.create_task(self.serve(name, queue)), queue
        task, queue = self.workers[name]
        reply = asyncio.get_running_loop().create_future()
        queue.put_nowait((fn, reply))
        try:
            await asyncio.wait((task, reply), return_when=asyncio.FIRST_COMPLETED)
            if task.done() and not task.cancelled():
                task.exception()
            if not reply.done():
                raise RuntimeError("工具连接已断开")
            return reply.result()
        except asyncio.CancelledError:
            reply.cancel()
            task.cancel()
            raise

    async def discover(self, name, query):
        if not name:
            labels = {k:v["label"] for k,v in self.servers.items() if v.get("label")}
            return {"services": sorted(self.servers), **({"labels":labels} if labels else {})}

        async def schema(session):
            cursor, tools = None, []
            while True:
                page = await session.list_tools(cursor=cursor)
                tools.extend(page.tools)
                cursor = page.nextCursor
                if not cursor:
                    return tools
        try:
            async with asyncio.timeout(40):
                tools = self.schemas.get(name)
                if tools is None:
                    tools = await self.invoke(name, schema)
                    if self.reusable(name):
                        self.schemas[name] = tools
                return {"service": name, "tools": [t.model_dump(include={"name","description","inputSchema"})
                        for t in tools if query.casefold() in (t.name+" "+(t.description or "")).casefold()]}
        except Exception as error:
            raise ValueError(f"{name} 无法连接或列举工具，请选择其他已登记接口。") from error

    async def call(self, name, tool, arguments):
        try:
            async with asyncio.timeout(120):
                async def run(session):
                    return await session.call_tool(tool, arguments)
                if self.reusable(name) and name == "cn_l2" and tool in {
                        "cn_l2_quotes", "cn_l2_trades", "cn_l2_opening_pressure", "cn_historical_factors"}:
                    key = (name, tool, json.dumps(arguments, sort_keys=True))
                    if key in self.inflight:
                        result = await asyncio.shield(self.inflight[key])
                    else:
                        self.inflight[key] = asyncio.create_task(self.invoke(name, run))
                        try:
                            result = await self.inflight[key]
                        finally:
                            self.inflight.pop(key, None)
                else:
                    result = await self.invoke(name, run)
                if result.isError:
                    self.schemas.pop(name, None)
                return result.model_dump(mode="json", exclude_none=True)
        except Exception as error:
            raise ValueError(f'{name} 的 {tool} 调用未完成，请核对服务和参数。') from error
