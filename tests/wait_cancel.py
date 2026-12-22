"""Cancel an MCP long poll without closing the stdio session or claiming a task."""
import asyncio
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from platform_instance import Server
from share_profiles import ROOT, profile, request


async def check(home, url):
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-B", str(ROOT/"scripts/chives_mcp.py"), "--assist", "workbuddy",
        env=dict(os.environ, CHIVESMCP_HOME=str(home)), stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE)

    async def send(method, params, seq=None):
        msg = dict(jsonrpc="2.0", method=method, params=params)
        if seq is not None:
            msg["id"] = seq
        proc.stdin.write(json.dumps(msg).encode() + b"\n")
        await proc.stdin.drain()

    async def receive(seq):
        async with asyncio.timeout(6):
            while True:
                data = json.loads(await proc.stdout.readline())
                if data.get("id") == seq:
                    return data["result"]

    async def observe(waiting):
        for _ in range(40):
            state = await asyncio.to_thread(request, url+"/api/chivesmcp/availability")
            if state["activity"]["waiting"] is waiting:
                return state
            await asyncio.sleep(0.05)
        raise AssertionError(("waiting did not change", state["activity"]))

    try:
        await send("initialize", dict(protocolVersion="2025-03-26", capabilities={},
            clientInfo=dict(name="poll-test", version="1")), 0)
        await receive(0)
        await send("notifications/initialized", {})
        await send("tools/call", dict(name="chives_next_task", arguments={"wait_seconds":25}), 1)
        assert (await observe(True))["linked"]
        await send("notifications/cancelled", dict(requestId=1, reason="stop waiting"))
        state = await observe(False)
        assert not state["linked"] and state["lastCheck"] is None
        await send("tools/call", dict(name="chives_next_task", arguments={"wait_seconds":1}), 2)
        assert json.loads((await receive(2))["content"][0]["text"]) == {"empty":True}
        assert (await observe(False))["linked"]
        print("cancel cleared waiting and link, same session resumed and normal timeout recorded")
    finally:
        if proc.returncode is None:
            proc.kill()
        await proc.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, Server(0,Path(tmp)/"hub.db") as hub:
        threading.Thread(target=hub.serve_forever, daemon=True).start()
        try:
            home = Path(tmp).resolve()/"test"
            with profile(home, f"http://127.0.0.1:{hub.server_port}", agent="workbuddy",manual_tasks=True) as url:
                asyncio.run(check(home,url))
        finally:
            hub.shutdown()
