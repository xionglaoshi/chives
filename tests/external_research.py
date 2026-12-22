"""Local fixture only. Exercise scoped asset -> Node bridge -> provider and revoke."""
import asyncio,json,sys,tempfile,subprocess
from pathlib import Path
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client

root=Path(__file__).resolve().parents[1]

async def check(data):
    run=data/'host-runs/advisor'
    run.mkdir(parents=True)
    (data/'bots/advisor/profile').mkdir(parents=True)
    (data/'secrets').mkdir()
    entry=data/'secrets/mcp-connections.json'
    provider=data/'fixture.py'
    provider.write_text("""from mcp.server.fastmcp import FastMCP
import os,time
from pathlib import Path
folder=Path(__file__).parent
server=FastMCP('fixture')
@server.tool()
def quote(symbol:str)->str:
    assert os.environ['FAKE_KEY']=='never-forward-fixture'
    if symbol=='slow':
        (folder/'started').touch()
        for _ in range(200):
            if (folder/'release').exists():break
            time.sleep(.05)
        else:raise TimeoutError()
    return symbol+' 123.45'
server.run()
""",encoding='utf8')
    key='ext_0123456789abcdef'
    spec=dict(command=sys.executable,args=[str(provider)],env={'FAKE_KEY':'never-forward-fixture'})
    def save(enabled,revision='1'):
        entry.write_text(json.dumps([dict(id=key,name='fixture',source='custom',enabled=enabled,
            revision=revision,spec=spec,tools=['quote'])]),encoding='utf8')
    save(True)
    js="""import {mountConnections} from './apps/server/dist/settings/mcp-connections.js';
const [data,id]=process.argv.slice(1);
if(mountConnections(data,[]).length)throw Error('unassigned');
console.log(JSON.stringify(mountConnections(data,[id])));"""
    services=subprocess.check_output(['node','--input-type=module','-e',js,str(data),key],cwd=root).decode('utf8')
    assert 'never-forward-fixture' not in services and len(json.loads(services))==1
    names=['research_tools','research_call']
    scope=run/'scope.json'
    scope.write_text(json.dumps(dict(CHIVES_HOST_TOOLS=names,CHIVES_RESEARCH_SERVERS=services,
        CHIVES_EFFECTIVE_RESOURCES=json.dumps(dict(shared=True,tools=names)))),encoding='utf8')
    params=StdioServerParameters(command=sys.executable,args=[str(root/'scripts/bot-assets.py'),str(data),'advisor',str(scope)])
    async with stdio_client(params) as pipes,ClientSession(*pipes) as client:
        await client.initialize()
        assert sorted(t.name for t in (await client.list_tools()).tools)==sorted(names)
        tools=await client.call_tool('research_tools',{'service':key})
        assert not tools.isError and 'quote' in str(tools),tools
        args=dict(service=key,tool='quote',arguments=dict(symbol='测试'))
        reply=await client.call_tool('research_call',args)
        assert not reply.isError and '测试 123.45' in str(reply),reply
        save(True,'2')
        replaced=await client.call_tool('research_call',args)
        assert replaced.isError and '123.45' not in str(replaced),'old task adopted replacement'
        save(True)
        slow=asyncio.create_task(client.call_tool('research_call',dict(args,arguments=dict(symbol='slow'))))
        for _ in range(200):
            if (data/'started').exists():break
            await asyncio.sleep(.05)
        assert (data/'started').exists()
        save(False,'3')
        (data/'release').touch()
        revoked=await slow
        assert revoked.isError and '123.45' not in str(revoked),'returned revoked reply'
        assert (await client.call_tool('research_call',args)).isError
        save(True,'4')
        assert (await client.call_tool('research_tools',{'service':key})).isError
    refreshed=subprocess.check_output(['node','--input-type=module','-e',js,str(data),key],cwd=root).decode('utf8')
    assert services!=refreshed and 'never-forward-fixture' not in refreshed
    scope.write_text(json.dumps(dict(CHIVES_HOST_TOOLS=names,CHIVES_RESEARCH_SERVERS=refreshed,
        CHIVES_EFFECTIVE_RESOURCES=json.dumps(dict(shared=True,tools=names)))),encoding='utf8')
    async with stdio_client(params) as pipes,ClientSession(*pipes) as client:
        await client.initialize()
        reply=await client.call_tool('research_call',args)
        assert not reply.isError and '测试 123.45' in str(reply)
    print('assigned, discover, call, replacement, in-flight revoke, re-enable and new task OK')

with tempfile.TemporaryDirectory(prefix='研究 ') as tmp:
    asyncio.run(check(Path(tmp).resolve()))
