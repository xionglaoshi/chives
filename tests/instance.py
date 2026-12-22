import asyncio,sys,json,os,urllib.request,urllib.error
from pathlib import Path
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client

base=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(base))
from install import pending_services,load_address,HOME

async def ready(timeout=60):
    loop=asyncio.get_running_loop()
    deadline=loop.time()+timeout
    pending=['工作台']
    while loop.time()<deadline:
        state=await asyncio.to_thread(load_address)
        if state:
            pending=await asyncio.to_thread(pending_services,state)
            if not pending:
                return state
        else:
            pending=['工作台']
        await asyncio.sleep(.5)
    raise TimeoutError('未就绪的服务 '+', '.join(pending))

async def check():
    catalog=json.loads((base/"config/market-public.json").read_text(encoding="utf8"))
    assert len(catalog["providers"])==32
    assert len(json.loads((base/"config/opportunity-boards.json").read_text(encoding="utf8")))==8
    assert len(json.loads((base/"scripts/hotspots/brokers.json").read_text(encoding="utf8"))["names"])>0
    assert (base/"skills/chivesmcp/SKILL.md").is_file()
    state=await ready()
    local=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for k,port in {**state["engines"],"gateway":state["gateway"]}.items():
        with local.open(f"http://127.0.0.1:{port}/health",timeout=5) as reply:
            print(k,reply.status)
            assert reply.status==200
    with local.open(state["url"]+"/api/health") as reply:
        assert json.load(reply)["version"]==(base/"VERSION").read_text().strip()
    for route in ("fund-market","fund-hub","fund-publish","fund-publications","hub-devices","hub-profile","hub-closure","hub-upgrade"):
        for method in ("GET","POST"):
            req=urllib.request.Request(state["url"]+"/api/settings/desk/"+route,
                data=b"{}" if method=="POST" else None,method=method,
                headers={"Content-Type":"application/json","Origin":state["url"],"X-Chives-Kernel-Manager":"local"})
            try:
                with local.open(req,timeout=4):
                    raise AssertionError(route)
            except urllib.error.HTTPError as exc:
                with exc:
                    assert exc.code==410 and json.load(exc)["error"]["code"]=="retired_market",(route,method,exc.code)
    print("retired market: 16 requests stopped locally")
    with local.open(state["url"]+"/api/chivesmcp/market/bots") as reply:
        result=json.load(reply)
        assert not result.get('offline') and result['cursor']>=0
        print('online',len(result['bots']))
    params=StdioServerParameters(command=sys.executable,args=[str(base/"scripts/chives_mcp.py")],env={"CHIVESMCP_HOME":str(HOME)})
    async with stdio_client(params) as (reader,writer),ClientSession(reader,writer) as client:
        await client.initialize()
        names=[tool.name for tool in (await client.list_tools()).tools]
        assert 'market_bars' in names
        print(len(names),'market_bars')
        result=await client.call_tool('market_bars',dict(code='600519.SH',interval='1d',adjust='none',start='2025-04-01',end='2025-04-03',limit=3))
        assert not result.isError
        data=json.loads(result.content[0].text)
        payload=data.get('data')
        bars=payload.get('bars') if isinstance(payload,dict) else None
        if not isinstance(bars,list):
            fields=sorted(payload) if isinstance(payload,dict) else type(payload).__name__
            reason=str(data.get("message",""))[:120]
            raise AssertionError(f"market_bars returned no series: status={data.get('status')}, fields={fields}, reason={reason}")
        closes=[x['close'] for x in bars]
        print('quote',data['status'],closes)
        assert data['status']=='ok' and closes==[1556.02,1549.02,1568.88]
asyncio.run(check())
