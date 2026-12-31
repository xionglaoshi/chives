"""One real stdio session against a blocked quote and a local assistant fixture."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from uuid import uuid4

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parents[1]
started = threading.Event()
lock = threading.Lock()
received = set()
release = threading.Event()
answer = dict(id=str(uuid4()), lease=str(uuid4()), text="并行回执")


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, payload):
        data = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/api/health":
            self.reply(dict(product="Chives", instance="fixture"))
        elif self.path == "/v1/tools":
            self.reply(dict(tools=[dict(name="market_bars")]))
        else:
            self.send_error(404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/v1/call" and body["tool"] == "market_bars":
            index = body["args"]["index"]
            with lock:
                received.add(index)
                if len(received) >= 4:
                    started.set()
            self.reply(dict(released=release.wait(10), index=index))
        elif self.path == "/api/chivesmcp/assistant":
            assert self.headers["Authorization"] == "Bearer fixture"
            assert body == dict(agent="workbuddy", action="chives_answer", **answer)
            self.reply(dict(accepted=True))
        else:
            self.send_error(404)


async def exercise(home):
    server = StdioServerParameters(command=sys.executable,
        args=["-B", str(ROOT/"scripts/chives_mcp.py"), "--assist", "workbuddy"],
        env=dict(os.environ, CHIVESMCP_HOME=str(home)))
    async with stdio_client(server) as streams, ClientSession(*streams) as session:
        await session.initialize()
        assert "chives_bot_studio" not in [tool.name for tool in (await session.list_tools()).tools]
        slow = [asyncio.create_task(session.call_tool("market_bars", {"index": i})) for i in range(8)]
        try:
            assert await asyncio.to_thread(started.wait, 5)
            result = await asyncio.wait_for(session.call_tool("chives_answer", answer), 3)
            assert not result.isError and json.loads(result.content[0].text)["accepted"]
            assert not any(task.done() for task in slow)
            with lock:
                assert len(received) == 4
        finally:
            release.set()
            quotes = await asyncio.gather(*slow)
        for i, quote in enumerate(quotes):
            assert not quote.isError and json.loads(quote.content[0].text) == dict(released=True, index=i)
        print("same session: answer delivered before four blocked quotes, all eight responses matched")


async def cold_studio(home):
    service_key=home/"user-data/host-runs/assistant-key"
    service_key.parent.mkdir(parents=True)
    service_key.write_bytes(b"owned-by-running-service")
    # Only model discovery is needed to open an empty draft. No inference or publication.
    (home/"models_cache.json").write_text(json.dumps(dict(models=[
        dict(slug="test-route",priority=1,visibility="list",supported_reasoning_levels=[dict(effort="xhigh")])
    ])), encoding="utf8")
    env=dict(os.environ, CHIVESMCP_HOME=str(home), CHIVESMCP_AGENT="codex", CODEX_HOME=str(home),
             CHIVESMCP_HUB="http://127.0.0.1:1")
    server=StdioServerParameters(command=sys.executable,args=["-B",str(ROOT/"scripts/chives_mcp.py")],env=env)
    async def request(session, **body):
        result=await session.call_tool("chives_bot_studio", body)
        assert not result.isError, result.content
        data=json.loads(result.content[0].text)
        assert data["channel"]=="host" and "studioUrl" not in data
        return data
    async with stdio_client(server) as streams, ClientSession(*streams) as session:
        await session.initialize()
        assert [tool.name for tool in (await session.list_tools()).tools]==["chives_bot_studio"]
        draft=await request(session,action="start",mode="new")
        assert draft["policy"] and not draft["busy"]
    async with stdio_client(server) as streams, ClientSession(*streams) as session:
        await session.initialize()
        restored=await request(session,action="read",id=draft["id"])
        assert restored["revision"]==draft["revision"] and restored["id"]==draft["id"]
        bad=await session.call_tool("chives_bot_studio",dict(action="cancel",id=draft["id"],revision=99))
        assert bad.isError
        result=await request(session,action="cancel",id=draft["id"],revision=restored["revision"])
        assert result["cancelled"]
    assert not (home/"runtime/instance.json").exists()
    assert not (home/"user-data/creation-sessions").exists()
    assert service_key.read_bytes()==b"owned-by-running-service"
    print("independent host: started, reconnected and cancelled without desktop service")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        asyncio.run(cold_studio(Path(tmp)))
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as hub:
        home = Path(tmp)
        (home/"runtime").mkdir()
        (home/"user-data/host-runs").mkdir(parents=True)
        (home/"user-data/host-runs/assistant-key").write_bytes(b"fixture")
        (home/"runtime/instance.json").write_text(json.dumps(dict(instance="fixture",
            port=hub.server_port, gateway=hub.server_port)), encoding="utf8")
        threading.Thread(target=hub.serve_forever, daemon=True).start()
        try:
            asyncio.run(exercise(home))
        finally:
            hub.shutdown()
