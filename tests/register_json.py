"""Run against a started workbench. Does not edit any host profile."""
import asyncio,json,os,subprocess,sys,tempfile
from pathlib import Path
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client

root=Path(__file__).resolve().parents[1]

async def probe(entry,assist):
    inherited={"CHIVES_MCP_DATA_PORT":"1","CHIVES_MCP_ASSIST":"hermes","CHIVES_MCP_WORKBENCH":str(root/"unused")}
    if assist:
        inherited.update(CHIVES_MCP_HERMES_ASSETS="1")
    params=StdioServerParameters(**entry,env=inherited)
    async with stdio_client(params) as streams,ClientSession(*streams) as client:
        await client.initialize()
        names={t.name for t in (await client.list_tools()).tools}
        private={"chives_next_task","chives_answer","chives_task_tool"}
        assert names & private == (private if assist else set())
        assert len(names)==(32 if assist else 29)
        response=await client.call_tool("market_bars",dict(code="600519.SH",interval="1d",adjust="none",start="2025-04-01",end="2025-04-03",limit=3))
        assert not response.isError
        bars=json.loads(response.content[0].text)["data"]["bars"]
        assert [b["close"] for b in bars]==[1556.02,1549.02,1568.88]
        print(assist or "default",len(names),"3 bars")

async def hermes_assets():
    import yaml
    raw=subprocess.check_output([sys.executable,"-B",root/"install.py","config","--agent","hermes","--hermes-assets"])
    servers=yaml.safe_load(raw)["mcp_servers"]
    await probe(servers["chives"],None)
    params=StdioServerParameters(**servers["chivesassets"],
                                 env={"CHIVES_MCP_ASSIST":"workbuddy","CHIVES_MCP_DATA_PORT":"1"})
    async with stdio_client(params) as streams,ClientSession(*streams) as client:
        await client.initialize()
        tools=(await client.list_tools()).tools
        assert [t.name for t in tools]==["chives_task_tool"]
        assert "lease" not in tools[0].inputSchema["properties"]
        assert "id" in tools[0].inputSchema["required"]

asyncio.run(hermes_assets())

with tempfile.TemporaryDirectory(prefix="WorkBuddy 用户 # ") as tmp:
    home=Path(tmp).resolve()
    path=home/".workbuddy/mcp.json"
    def buddy(*flags,ok=True):
        result=subprocess.run([sys.executable,"-B",str(root/"install.py"),"register","--agent","workbuddy",*flags],
            capture_output=True,env=dict(os.environ,HOME=str(home),USERPROFILE=str(home),CHIVESMCP_HOME=str(home/"local")))
        assert (result.returncode==0)==ok,result.stderr
    def check_state(expected):
        probe_code="import install;print(install.workbuddy_registration())"
        before=path.read_bytes() if path.exists() else None
        proc=subprocess.run([sys.executable,"-B","-c",probe_code],cwd=root,capture_output=True,
            env=dict(os.environ,HOME=str(home),USERPROFILE=str(home),CHIVESMCP_HOME=str(home/"local")))
        assert proc.returncode==0 and proc.stdout.strip()==expected.encode() and not proc.stderr,proc.stdout
        assert before==(path.read_bytes() if path.exists() else None)
    check_state("missing")
    buddy("--assist","trae",ok=False)
    buddy("--update-owned",ok=False)
    assert not path.exists()
    buddy()
    initial=json.loads(path.read_bytes())
    initial["mcpServers"]["other"]={"command":"unrelated"}
    path.write_text(json.dumps(initial),encoding="utf8")
    for assist in ("","workbuddy",""):
        if assist:
            buddy("--assist",assist,ok=False)
            buddy("--update-owned","--assist",assist)
        else:
            buddy("--update-owned")
        entries=json.loads(path.read_bytes())["mcpServers"]
        check_state("assist" if assist else "query_owned")
        assert entries["other"]==initial["mcpServers"]["other"]
        asyncio.run(probe(entries["chivesmcp"],assist))
    assert json.loads(path.read_bytes())==initial
    initial["mcpServers"]["chivesmcp"]["env"]={"TOKEN":"not-for-output"}
    path.write_text(json.dumps(initial),encoding="utf8")
    check_state("different")
    path.write_bytes(b'{"mcpServers":{},"mcpServers":{}}')
    check_state("unreadable")
    if os.name!="nt":
        path.rename(home/"original")
        path.symlink_to(home/"original")
        check_state("redirected")
    print("WorkBuddy user registration verified")
with tempfile.TemporaryDirectory(prefix="接入 test ") as tmp:
    path=Path(tmp)/"mcp.json"
    def register(assist="",ok=True):
        result=subprocess.run([sys.executable,"-B",str(root/"install.py"),"register","--mcp-json",str(path),
                               *(["--assist",assist] if assist else [])],capture_output=True,env=dict(os.environ,CHIVESMCP_HOME=tmp))
        assert (result.returncode==0)==ok,result.stderr
    for invalid in [b'{',b'[]',b'{"other":1}',b'{"mcpServers":[]}',b'{"a":1,"a":2,"mcpServers":{}}']:
        path.write_bytes(invalid)
        register(ok=False)
        assert path.read_bytes()==invalid
    path.unlink()
    for mode in ["","workbuddy","doubao","trae","mcp"]:
        if mode:
            old={"mcpServers":{"other":{"command":"test"}},"setting":True}
            raw=json.dumps(old).encode()
            path.write_bytes(raw)
        register(mode)
        after=path.read_bytes()
        data=json.loads(after)
        entry=data["mcpServers"].pop("chivesmcp")
        if mode:
            assert data==old
        register(mode)
        register("" if mode else "mcp",False)
        assert path.read_bytes()==after
        asyncio.run(probe(entry,mode))
    backups=list(path.parent.glob("*.bak"))
    assert len(backups)==4 and all(p.read_bytes()==raw for p in backups)

    for native in (False,True):
        path=Path(tmp)/("opencode.json" if native else "切换权限.json")
        field="mcp" if native else "mcpServers"
        mode="opencode" if native else "workbuddy"
        def switch(assist="",update=True,ok=True,home=tmp):
            args=[sys.executable,"-B",str(root/"install.py"),"register","--mcp-json",str(path)]
            if update:
                args.append("--update-owned")
            if native:
                args.extend(["--format","opencode"])
            if assist:
                args.extend(["--assist",assist])
            result=subprocess.run(args,capture_output=True,env=dict(os.environ,CHIVESMCP_HOME=home))
            assert (result.returncode==0)==ok,result.stderr
        switch(ok=False)
        assert not path.exists()
        switch(update=False)
        initial=json.loads(path.read_bytes())
        initial[field]["other"]={"command":"fixture"}
        path.write_text(json.dumps(initial),encoding="utf8")
        before=path.read_bytes()
        switch(mode,home=str(Path(tmp)/"unrelated"),ok=False)
        assert path.read_bytes()==before
        switch(mode)
        active=json.loads(path.read_bytes())
        assert active[field]["other"]==initial[field]["other"]
        item=active[field]["chivesmcp"]
        def stdio(row):
            return dict(command=row["command"][0],args=row["command"][1:]) if native else row
        asyncio.run(probe(stdio(item),mode))
        edited=json.loads(path.read_bytes())
        edited[field]["chivesmcp"]["env"]={"MY_SETTING":"custom"}
        path.write_text(json.dumps(edited),encoding="utf8")
        switch(ok=False)
        assert json.loads(path.read_bytes())==edited
        path.write_text(json.dumps(active),encoding="utf8")
        switch()
        assert json.loads(path.read_bytes())==initial
        asyncio.run(probe(stdio(initial[field]["chivesmcp"]),""))
        assert any(p.read_bytes()==before for p in path.parent.glob("*.bak"))
        print("permission switch verified",field)
