"""Protocol fixture for a disposable host. Never attach to a live user profile."""
from pathlib import Path
import asyncio,sys,json,secrets,os,urllib.request,urllib.error
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client

root=Path(__file__).resolve().parents[1]
profile=Path(os.environ['CHIVESMCP_HOME']).resolve()
assert root!=profile
addr=json.loads((profile/'runtime/instance.json').read_text())['url']
assert addr.startswith('http://127.0.0.1:')
def api(path,method='GET',body=None):
    req=urllib.request.Request(addr+'/api/'+path,method=method,data=json.dumps(body).encode() if body else None,
        headers={'Content-Type':'application/json'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=5) as reply:
        return json.load(reply)


from contextlib import asynccontextmanager
@asynccontextmanager
async def connection(params,selection,*,http=False,read_only=False):
    if not http and '--http' not in sys.argv:
        async with stdio_client(params) as pipes:
            yield pipes
        return
    import httpx
    from mcp.client.streamable_http import streamable_http_client
    async with httpx.AsyncClient(trust_env=False,timeout=45) as local:
        route=addr+'/api/chivesmcp/connector'
        async def change(enabled,restricted=False):
            r=await local.put(route,headers={'X-Chives-Connector':'local'},json={'agent':selection[-1],'enable':enabled,'readOnly':restricted})
            r.raise_for_status()
            return r.json()
        url=addr+'/mcp'
        assert (await local.post(url)).status_code==401
        assert (await local.put(route,json={})).status_code==403
        choices=api('chivesmcp/availability').get('alternatives',[])
        old=(await change(True))['token']
        assert not api('chivesmcp/availability')['alternatives']
        if choices:
            blocked=await local.put(addr+'/api/chivesmcp/agents',
                                    json={'agent':choices[0]['id'],'switchFrom':selection[-1]})
            assert blocked.status_code==409
            info=api('chivesmcp/agents')
            assert info['httpEnabled'] and info['selected']==selection[-1]
        token=(await change(True,read_only))['token']
        assert api('chivesmcp/agents')['httpReadOnly']==read_only
        assert old!=token and token not in str(api('chivesmcp/agents'))
        assert (await local.post(url,headers={'Authorization':'Bearer '+old})).status_code==401
        local.headers['Authorization']='Bearer '+token
        assert (await local.post(url,headers={'Origin':'https://example.org'})).status_code==403
        try:
            async with streamable_http_client(url,http_client=local) as (read,write,_):
                yield read,write
        finally:
            await change(False)
            assert (await local.post(url)).status_code==401

async def check():
    assert api('chivesmcp/market/status')['endpoint'].startswith('http://127.0.0.1:')
    original=api('chivesmcp/agents')['selected']
    try:
        api("chivesmcp/assistant","POST",dict(agent="mcp",action="chives_next_task"))
        raise AssertionError('missing auth accepted')
    except urllib.error.HTTPError as err:
        assert err.code==403
    api('chivesmcp/agents','PUT',dict(agent='mcp'))
    async def run(selection):
        codec={'mcp':'ascii','trae':'cp936','workbuddy':'cp1252','doubao':'cp936'}.get(
            selection[-1] if selection else '', 'ascii')
        params=StdioServerParameters(command=sys.executable,args=[str(root/'scripts/chives_mcp.py'),*selection],
            env={'CHIVESMCP_HOME':str(profile),'PYTHONUTF8':'0','PYTHONIOENCODING':codec})
        async with connection(params,selection) as (reader,writer),ClientSession(reader,writer) as client:
            await client.initialize()
            names={x.name for x in (await client.list_tools()).tools}
            assert {'market_bars','chives_market','chives_rankings','chives_bot'}<=names
            assert ('chives_answer' in names)==bool(selection)
            assert ('chives_task_tool' in names)==bool(selection)
            async def call(name,**args):
                result=await client.call_tool(name,args)
                if result.isError:return None
                return json.loads(result.content[0].text)
            assert 'bots' in await call('chives_market')
            assert 'bots' in await call('chives_rankings')
            print('tools',len(names))
            if not selection:return
            assert (await call('chives_next_task'))['empty']
            symbol={'mcp':'600519','trae':'000001','workbuddy':'600036','doubao':'601318'}[selection[-1]]
            marker=symbol+' 中文📈€-local-bridge-test-'+secrets.token_hex(6)
            assert not await call('chives_next_task',wait_seconds=26)
            before=asyncio.get_running_loop().time()
            assert (await call('chives_next_task',wait_seconds=1))['empty']
            assert asyncio.get_running_loop().time()-before>=.9
            waiting=asyncio.create_task(call('chives_next_task',wait_seconds=10))
            await asyncio.sleep(.35)
            assert not waiting.done()
            job=api('bots/advisor/messages','POST',{'text':'隔离测试，请读取公司技能并保存报告 '+marker})
            row=await asyncio.wait_for(waiting,6)
            assert marker in row['prompt'] and row['bot']=='advisor',dict(
                hidden_summary='请只输出一个 JSON 对象' in row['prompt'],bot=row['bot'])
            assert (await call('chives_next_task'))['empty']
            assert 'read_skill' in row['tools']
            scope=dict(id=row['id'],lease=row['lease'],tool='list',arguments={})
            assert not await call('chives_task_tool',**{**scope,'lease':row['id']})
            assert not await call('chives_task_tool',**{**scope,'tool':'shell'})
            listing=await call('chives_task_tool',**scope)
            assert listing and 'read_skill' in [t['name'] for t in listing['tools']]
            assert all(t['name'] in row['tools'] for t in listing['tools'])
            result=await call('chives_task_tool',**{**scope,'tool':'read_skill'})
            assert result and not result.get('isError') and 'company-profile' in str(result)
            skill=await call('chives_task_tool',**{**scope,'tool':'read_skill','arguments':{'name':'company-profile'}})
            assert skill and '第一次看这家公司' in str(skill)
            write={**scope,'tool':'save_report','arguments':dict(title='协议验收',markdown=marker)}
            saved=await call('chives_task_tool',**write)
            assert saved and not saved.get('isError'),saved
            relative=Path(saved['content'][0]['text'])
            assert relative.parent==Path('reports')
            files=list(profile.rglob(relative.name))
            assert len(files)==1 and files[0].read_text(encoding='utf8')==marker
            answer=dict(id=row['id'],lease=row['lease'],text='本机协议回执 '+marker)
            assert not await call('chives_answer',**{**answer,'lease':row['id']})
            if selection[-1]=='workbuddy':
                assert not await call('chives_answer',**answer,model='https://invalid.example')
                assert not await call('chives_answer',**answer,total_tokens=-1)
                answer.update(model='test-model',total_tokens=37)
            assert (await call('chives_answer',**answer))['accepted']
            assert not await call('chives_answer',**answer)
            assert not await call('chives_task_tool',**scope)
            assert not await call('chives_task_tool',**write)
            for _ in range(25):
                result=api('tasks/'+job['taskId'])
                if answer['text'] in json.dumps(result,ensure_ascii=False):break
                await asyncio.sleep(.25)
            assert answer['text'] in json.dumps(result,ensure_ascii=False)
            if selection[-1]=='workbuddy':
                receipts=[json.loads(line) for f in profile.glob('**/billing/receipts/*.jsonl')
                          for line in f.read_text(encoding='utf8').splitlines()]
                last=receipts[-1]
                assert (last['state'],last['model'],last['tokens'])==('known','test-model',37)
            await asyncio.sleep(.45)
            api('bots/advisor/messages','POST',{'text':'取消测试 '+marker})
            for _ in range(30):
                pending=await call('chives_next_task')
                if pending and pending.get('id'):break
                await asyncio.sleep(.2)
            assert pending['id']!=row['id']
            api('bots/advisor/cancel','POST')
            await asyncio.sleep(.55)
            assert not await call('chives_answer',id=pending['id'],lease=pending['lease'],text='expired')
            assert not await call('chives_task_tool',id=pending['id'],lease=pending['lease'],tool='list',arguments={})
            assert not list((profile/'user-data/host-runs/advisor').glob('*.json'))
            print('verified simulated',selection[-1],'lease, response, duplicate rejection, readback, cancellation')
    try:
        if '--http' not in sys.argv:await run([])
        for host in ['mcp','trae','workbuddy','doubao']:
            cfg=api('chivesmcp/agents','PUT',dict(agent=host))
            assert cfg['pull'] and cfg['mcp']['args'][-2:]==['--assist',host]
            await run(['--assist',host])
    finally:
        api('chivesmcp/agents','PUT',dict(agent=original))

if __name__=='__main__':
    asyncio.run(check())
