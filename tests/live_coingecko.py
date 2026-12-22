"""Opt-in CoinGecko probe. Disposable settings and one fixed public quote."""
import asyncio
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


def node(data, operation, key=""):
    script = """
import {addProvider, installed, manageConnection, mountConnections} from './apps/server/dist/settings/mcp-connections.js';
import assert from 'node:assert/strict';
const [data,op,key]=process.argv.slice(1);
if(op==='add'){
  const entry=await addProvider(data,'coingecko',undefined);
  assert(entry.tools.includes('execute'));
  assert.equal(mountConnections(data,[]).length,0);
  console.log(JSON.stringify(mountConnections(data,[entry.id])));
}else{
  const {id,revision}=installed(data)[0];
  assert.equal(id,key);
  await manageConnection(data,{id,revision,action:op,enabled:false},[]);
  assert.equal(mountConnections(data,[id]).length,0);
  if(op==='delete')assert.equal(installed(data).length,0);
}
"""
    return subprocess.check_output(["node", "--input-type=module", "-e", script,
                                    data, operation, key], cwd=root, timeout=45)


async def check(data):
    services = json.loads(node(data, "add"))
    service, = services
    key = service["name"]
    if "--expect-proxy" in sys.argv:
        settings = {item["name"]: item["value"] for item in service["env"]}
        assert settings.get("NODE_USE_ENV_PROXY") == "1"
        assert settings["HTTPS_PROXY"] == (os.getenv("https_proxy") or os.environ["HTTPS_PROXY"])
    tools = ["research_tools", "research_call"]
    scope = Path(data) / "host-runs/advisor/scope.json"
    scope.parent.mkdir(parents=True)
    (Path(data) / "bots/advisor/profile").mkdir(parents=True)
    scope.write_text(json.dumps(dict(CHIVES_HOST_TOOLS=tools,
        CHIVES_EFFECTIVE_RESOURCES=json.dumps(dict(shared=True, tools=tools)),
        CHIVES_RESEARCH_SERVERS=json.dumps(services))), encoding="utf8")
    params = StdioServerParameters(command=sys.executable,
        args=[str(root / "scripts/bot-assets.py"), data, "advisor", str(scope)])
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        assert sorted(t.name for t in (await client.list_tools()).tools) == sorted(tools)
        found = await client.call_tool("research_tools", dict(service=key))
        assert not found.isError
        names = [t["name"] for t in (found.structuredContent or json.loads(found.content[0].text))["tools"]]
        assert "execute" in names
        print("tools", names, flush=True)
        args = dict(service=key, tool="execute", arguments=dict(
            code="async function run(client) { return await client.simple.price.get({ids:'bitcoin',vs_currencies:'usd'}); }"))
        response = await client.call_tool("research_call", args)
        assert not response.isError
        result = response.structuredContent or json.loads(response.content[0].text)
        assert not result.get("isError")
        value = json.loads(result["content"][0]["text"])["result"]["bitcoin"]["usd"]
        assert type(value) in (int, float) and math.isfinite(value) and value > 0
        print("verified positive numeric USD response")
        node(data, "toggle", key)
        denied = await client.call_tool("research_call", args)
        assert denied.isError and "调用未完成" in str(denied) and str(value) not in str(denied)
    node(data, "delete", key)
    print("revoked and removed")


if __name__ == "__main__":
    if not __debug__ or sys.argv[1:] not in (["--live"], ["--live", "--expect-proxy"]):
        raise SystemExit("Run with --live to query CoinGecko")
    with tempfile.TemporaryDirectory() as folder:
        (Path(folder) / "secrets").mkdir()
        asyncio.run(check(folder))
