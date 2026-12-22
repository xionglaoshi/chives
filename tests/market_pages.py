"""Seed a new isolated hub and check all pages through a real stdio session."""
import asyncio,json,os,sys
from pathlib import Path
from mcp import ClientSession,StdioServerParameters

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/"hub"))
from test_hub import sample,Market,digest


def growing_ledger():
    from runpy import run_path
    window=run_path(str(root/"packages/chives-data/src/chives_data/workbench_tools.py"))["window"]
    ledger=list(range(1,30000))
    before=None
    seen=[]
    for i in range(600):
        if i==1:
            ledger.append(30000)
        state=dict(trades=ledger)
        page=window(state,before)
        assert len(state["trades"])<=50
        seen.extend(reversed(state["trades"]))
        before=page["next"]
        if before is None:
            break
    assert seen==list(range(29999,0,-1))
    state=dict(trades=ledger)
    assert window(state,None)["last"]==30000 and state["trades"][-1]==30000
    assert window(dict(trades=[]),None)==dict(total=0,first=None,last=None,next=None)
    print("600 pages with concurrent append verified")


def seed(path):
    if path.exists():
        raise FileExistsError(path)
    hub=Market(path)
    for n in range(1,206):
        key,recovery,event=sample(n)
        auth="Bearer "+key
        hub.write("/v1/devices",auth,dict(uid=event["uid"],recoveryHash=digest(recovery)))
        for seq in range(1,24 if n==1 else 2):
            event["seq"]=seq
            if n==1 and seq in (1,23):
                event["state"]["trades"]=[dict(event["state"]["trades"][0],shares=i+1,
                                               code="600519.SH" if i%2==0 else "000001.SZ",
                                               side="买入" if i%3 else "卖出",
                                               date="2025-03-31" if i<220 else "2025-04-01")
                                          for i in range(127 if seq==1 else 243)]
            if n==2:
                event["state"]["positions"]=[]
            if n==1:
                event["state"]["valuation"]=dict(day="2025-04-09",phase="live" if seq<23 else "settled",
                    generated="2025-04-09T03:30:00.000Z" if seq<23 else "2025-04-09T07:00:00.000Z")
                event["state"]["positions"]=[dict(code=f"TEST{i}",name="样本",shares=100,cost=10,close=15) for i in range(103)]
                event["state"].update(status="paused" if seq%2==0 else "running",modelTokens=seq*11,research=[dict(code="TEST",name=f"调研{seq}")],
                    modelUsage=[dict(model="mock",calls=seq,measured=seq,tokens=seq*11)])
            if seq==12:
                event["state"]["version"]=digest("updated")
                event["package"]["guide"]="second"
            hub.write("/v1/events",auth,event)
        if n in (1,2):
            hub.write("/v1/discussion",auth,dict(uid=event["uid"],author=sample(1)[2]["uid"],
                bot=event["bot"],version=digest("1"),topic="risk",choice="planned" if n==1 else "ask"))


async def pages(home,http=False):
    from agent_bridge import connection
    assert home!=root and os.environ["CHIVESMCP_HUB"].startswith("http://127.0.0.1:")
    params=StdioServerParameters(command=sys.executable,args=[str(root/"scripts/chives_mcp.py")],
        env={"CHIVESMCP_HOME":str(home)})
    async with connection(params,["--assist","mcp"],http=http,read_only=True) as pipes,ClientSession(*pipes) as client:
        await client.initialize()
        async def call(tool,**args):
            result=await client.call_tool(tool,args)
            assert not result.isError,tool
            return json.loads(result.content[0].text)
        async def collect(tool,field,**args):
            rows=[]
            for _ in range(4):
                page=await call(tool,**args)
                rows.extend(page[field])
                if page["next"] is None:
                    return rows
                if tool=="chives_market":
                    assert args.setdefault("snapshot",page["cursor"])==page["cursor"]
                args["before"]=page["next"]
            raise AssertionError("pagination did not end")
        rows=await collect("chives_market","bots")
        assert [int(r["uid"][2:],16) for r in rows]==list(range(205,0,-1))
        identity=dict(uid=rows[-1]["uid"],bot=rows[-1]["bot"])
        spec=next(t.inputSchema for t in (await client.list_tools()).tools if t.name=="chives_bot")
        assert spec["properties"]["discussion"]=={"type":"boolean"}
        assert spec["properties"]["holdings"]=={"type":"boolean"}
        seen_positions=[]
        request=dict(identity,holdings=True)
        for first in [1,51,101]:
            compact=await call("chives_bot",**request)
            assert set(compact["state"])=={"positions","valuation"} and "package" not in compact
            assert compact["state"]["valuation"]==dict(day="2025-04-09",phase="settled",generated="2025-04-09T07:00:00.000Z")
            assert compact["summary"]["seq"]==23 and compact["summary"]["holdings"]==103
            page=compact["positionPage"]
            assert page["first"]==first and page["last"]==min(103,first+49) and page["total"]==103
            seen_positions.extend(row["code"] for row in compact["state"]["positions"])
            request.update(position_after=page["next"],position_seq=23)
        assert page["next"] is None and seen_positions==[f"TEST{i}" for i in range(103)]
        empty=await call("chives_bot",uid=rows[-2]["uid"],bot=identity["bot"],holdings=True)
        assert empty["state"]==dict(positions=[],valuation=None) and empty["positionPage"]["total"]==0
        for bad in [dict(position_seq=22,position_after=50),dict(position_seq=23,position_after=51),
                    dict(position_after=50),dict(position_seq=23),dict(history=True),dict(trade_code="TEST1")]:
            rejected=await client.call_tool("chives_bot",dict(identity,holdings=True,**bad))
            assert rejected.isError
            if bad.get("position_seq")==22:
                assert "丢弃旧页" in rejected.content[0].text,rejected.content[0].text
        print("HTTP" if http else "stdio","103 positions, empty legacy account and six invalid pages verified")
        target=dict(**identity,discussion=True,version=digest("1"))
        earlier=await call("chives_bot",**target)
        assert set(earlier)=={"uid","bot","version","questions"} and earlier["version"]==target["version"]
        assert len(earlier["questions"])==5 and earlier["questions"][0]==dict(
            topic="risk",question="怎样控制回撤？",requests=1,reply="计划补充说明")
        latest=await call("chives_bot",**dict(target,version=digest("updated")))
        assert all(row["requests"]==0 and row["reply"] is None for row in latest["questions"])
        for change in (dict(history=True),dict(trade_before=1),dict(choice="remove"),dict(version=digest("absent"))):
            assert (await client.call_tool("chives_bot",dict(target,**change))).isError
        assert (await client.call_tool("chives_bot",dict(identity,discussion=True))).isError
        assert await call("chives_bot",**target)==earlier
        print("HTTP" if http else "stdio","read-only historical discussion and five rejections verified")
        updates=await collect("chives_bot","items",history=True,**identity)
        assert all(r["status"]==("paused" if r["seq"]%2==0 else "running") for r in updates)
        assert updates[0]["valuation"]["phase"]=="settled" and updates[1]["valuation"]["phase"]=="live"
        assert [r["seq"] for r in updates]==list(range(23,0,-1))
        assert (await call("chives_bot",**identity))["package"]["guide"]=="second"
        assert (await call("chives_bot",version=digest("1"),**identity))["package"]["guide"]=="guide"
        for seq,total,start in [(None,243,1),(23,116,128),(1,127,1)]:
            args=identity.copy()
            if seq:
                args.update(history=True,before=seq+1)
            values=[]
            for _ in range(6):
                data=await call("chives_bot",**args)
                record=data["items"][0] if seq else data
                page=record["tradePage"]
                trades=record["trades"] if seq else record["state"]["trades"]
                assert page["total"]==total and 0<len(trades)<=50
                values=[t["shares"] for t in trades]+values
                if page["next"] is None:
                    break
                args["trade_before"]=page["next"]
            assert values==list(range(start,start+total))
        for update in updates:
            assert update["research"][0]["name"]==f"调研{update['seq']}"
            assert update["modelUsage"][0]["tokens"]==update["modelTokens"]==update["seq"]*11
        filters=dict(trade_code="600519.sh",trade_side="买入",trade_date="2025-03-31")
        args=dict(**identity,**filters)
        seen=[]
        for _ in range(3):
            data=await call("chives_bot",**args)
            assert "package" not in data and data["ledgerTotal"]==243 and "positions" not in data["state"]
            assert data["tradePage"]["total"]==73
            seen=[t["shares"] for t in data["state"]["trades"]]+seen
            if data["tradePage"]["next"] is None:break
            args["trade_before"]=data["tradePage"]["next"]
        assert seen==[i+1 for i in range(220) if i%2==0 and i%3]
        empty=await call("chives_bot",**identity,trade_code="NONE")
        assert empty["tradePage"]["total"]==0 and empty["state"]["trades"]==[]
        for invalid in [dict(history=True,trade_code="TEST"),dict(trade_date="2025-02-30"),
                        dict(trade_side="other"),dict(trade_code="TEST&bad"),dict(trade_before=999),dict(history=True,trade_before=8),dict(before=1),dict(history=True,before=-1),dict(history=True,version=digest("1"))]:
            assert (await client.call_tool("chives_bot",dict(**identity,**invalid))).isError
        print("HTTP" if http else "stdio","205 bots, 23 reports, 2 strategy versions, 243 trades, 73 filtered fills, 9 invalid requests checked")


def isolated():
    import subprocess,tempfile,threading,time
    from server import Server
    with tempfile.TemporaryDirectory(prefix="市场分页 ") as temp:
        base=Path(temp).resolve()
        seed(base/"market.sqlite")
        with Server(0,base/"market.sqlite") as hub:
            thread=threading.Thread(target=hub.serve_forever,daemon=True)
            thread.start()
            env=dict(os.environ,CHIVESMCP_HOME=str(base),CHIVESMCP_AGENT="mcp",CHIVESMCP_SCHEDULER="0",
                     CHIVESMCP_HUB=f"http://127.0.0.1:{hub.server_port}")
            app=subprocess.Popen([sys.executable,"-B",root/"start.py","--port","0","--data-port","0"],env=env,cwd=root)
            try:
                address=base/"runtime/instance.json"
                for _ in range(300):
                    if address.exists() or app.poll() is not None:break
                    time.sleep(.2)
                assert json.loads(address.read_bytes())["pid"]==app.pid
                if binary:=os.environ.get("CHIVES_TEST_CODEX"):
                    from platform_instance import native_http
                    native_http(Path(binary),json.loads(address.read_bytes())["url"],
                                discussion=dict(uid=sample(1)[2]["uid"],bot="sample_fund",version=digest("1")))
                subprocess.run([sys.executable,"-B",__file__,"--both"],env=env,cwd=root,check=True,timeout=160)
            finally:
                if app.poll() is None:
                    (base/"runtime"/"stop.request").touch()
                    app.wait(timeout=40)
                hub.shutdown()
                thread.join()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:]==["--isolated"]:
        isolated()
        raise SystemExit()
    profile=Path(os.environ["CHIVESMCP_HOME"]).resolve()
    if sys.argv[1:]==["seed"]:
        if profile==root or not profile.is_dir():
            raise ValueError("isolated directory required")
        seed(profile/"market.sqlite")
    else:
        growing_ledger()
        asyncio.run(pages(profile))
        if sys.argv[1:]==["--both"]:
            asyncio.run(pages(profile,True))
