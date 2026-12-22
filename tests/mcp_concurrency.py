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


if __name__ == "__main__":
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
