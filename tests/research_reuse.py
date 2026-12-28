"""Exercise per-invocation MCP lifetimes, request coalescing and schema refresh."""
import asyncio
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from research_bridge import ResearchBridge


class Fixture(ResearchBridge):
    opened = closed = calls = lists = 0

    @asynccontextmanager
    async def connect(self, name):
        self.opened += 1
        try:
            yield self
        finally:
            self.closed += 1

    async def list_tools(self, cursor=None):
        self.lists += 1
        return SimpleNamespace(nextCursor=None, tools=[])

    async def call_tool(self, tool, arguments):
        self.calls += 1
        await asyncio.sleep(.01)
        return SimpleNamespace(isError=False, model_dump=lambda **_: arguments)


async def check():
    bridge = Fixture([])
    try:
        for _ in range(2):
            await bridge.discover("cn_l2", "")
        assert bridge.opened == bridge.lists == 1
        args = {"date": "2026-11-27", "code": "600519"}
        assert await asyncio.gather(*(bridge.call("cn_l2", "cn_l2_quotes", args)
                                      for _ in range(2))) == [args, args]
        assert bridge.calls == 1 and bridge.opened == 1
        await bridge.call("cn_l2", "cn_l2_quotes", args)
        assert bridge.calls == 2
        await bridge.discover("ext_custom", "")
        await bridge.call("ext_custom", "custom", args)
        assert bridge.opened == 3 and bridge.closed == 2
    finally:
        await bridge.close()
    assert bridge.opened == bridge.closed
    print("One local handshake, identical in-flight reads coalesced, external grants rechecked, sessions closed")


if __name__ == "__main__":
    asyncio.run(check())
