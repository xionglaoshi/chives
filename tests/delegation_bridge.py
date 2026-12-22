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
        headers={'Content-Type':'application/json',**({'X-Chives-Kernel-Manager':'local'} if path.startswith('settings/desk/') else {})})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=5) as reply:
        return json.load(reply)


async def check():
    if not api('chivesmcp/market/status')['endpoint'].startswith('http://127.0.0.1:'):
        raise RuntimeError('仅允许本机测试市场')
    if not (profile/'market.sqlite').is_file() or api('chivesmcp/agents')['selected']!='mcp':
        raise RuntimeError('仅使用独立测试市场和通用 MCP 测试宿主')
    assert {'breakout_fund','volume_fund'}<=set(next(b for b in api('bots') if b['id']=='advisor')['canDelegateTo'])
    params=StdioServerParameters(command=sys.executable,args=[str(root/'scripts/chives_mcp.py'),'--assist','mcp'],env={'CHIVESMCP_HOME':str(profile)})
    async with stdio_client(params) as (ra,wa),ClientSession(ra,wa) as a,stdio_client(params) as (rb,wb),ClientSession(rb,wb) as b:
        await asyncio.gather(a.initialize(),b.initialize())
        async def invoke(client,name,**kw):
            result=await client.call_tool(name,kw)
            assert not result.isError,(name,str(result)[:160])
            return json.loads(result.content[0].text)
        async def tool(client,row,name,**args):
            result=await invoke(client,'chives_task_tool',id=row['id'],lease=row['lease'],tool=name,arguments=args)
            assert not result.get('isError'),(name,str(result)[:240])
            if name=='delegate_wait':
                return result['structuredContent']['result']
            return result.get('structuredContent') or json.loads(result['content'][0]['text'])
        async def answer(client,row,text):
            assert (await invoke(client,'chives_answer',id=row['id'],lease=row['lease'],text=text))['accepted']
        assert (await invoke(a,'chives_next_task'))['empty']
        private='PRIVATE-'+secrets.token_hex(8)
        tag='research-'+secrets.token_hex(6)
        job=api('bots/advisor/messages','POST',{'text':'请向寻势者、量能者分别委派只读研究，核对量能。以下私人备注不交给协助岗 '+private})
        parent=await invoke(a,'chives_next_task',wait_seconds=6)
        assert private in parent['prompt']
        result=await tool(a,parent,'delegate',bot='breakout_fund',brief='仅检查量能证据 '+tag,report_back=False,wait_seconds=0)
        second=await tool(a,parent,'delegate',bot='volume_fund',brief='核对成交量来源 '+tag,report_back=False,wait_seconds=0)
        assert second['status']=='running' and second['id']!=result['id']
        assert result['status']=='running'
        child=await invoke(b,'chives_next_task',wait_seconds=6)
        other=await invoke(b,'chives_next_task',wait_seconds=6)
        child,other=sorted([child,other],key=lambda r:r['bot'])
        assert child['bot']=='breakout_fund' and tag in child['prompt']
        assert other['bot']=='volume_fund' and tag in other['prompt'] and private not in other['prompt']
        assert other['tools']==['read_skill']
        assert private not in child['prompt'] and '本次只读协助' in child['prompt']
        print('child tools',child['tools'])
        assert set(child['tools'])=={'read_skill'}
        denied=await b.call_tool('chives_task_tool',dict(id=child['id'],lease=child['lease'],tool='portfolio_snapshot',arguments={}))
        assert denied.isError
        assert 'technical-signals' in str(await tool(b,child,'read_skill'))
        text='未给出成交量，无法核对量能。'+tag
        other_text='缺少可核对的来源。'+tag
        waiting=asyncio.create_task(tool(a,parent,'delegate_wait',ids=[result['id'],second['id']],wait_seconds=5))
        await asyncio.sleep(.2)
        await answer(b,other,other_text)
        await asyncio.sleep(.25)
        assert not waiting.done()
        await answer(b,child,text)
        wait=await waiting
        assert [r['result'] for r in wait]==[text,other_text]
        print('two results returned in requested order after reverse completion')
        output=await tool(a,parent,'collaboration_review',id=result['id'],action='read')
        assert output['reply']==text
        review=dict(id=result['id'],action='accept',version=output['version'],nonce=output['nonce'],quote='未给出成交量，无法核对量能。',reason='逐字核对题设缺少成交量。')
        assert (await tool(a,parent,'collaboration_review',**review))['decision']=='accept'
        repeat=await invoke(a,'chives_task_tool',id=parent['id'],lease=parent['lease'],tool='collaboration_review',arguments=review)
        assert repeat.get('isError') or 'error' in str(repeat)
        await answer(a,parent,'寻势者回报 '+text+' 量能者回报 '+other_text)
        await asyncio.sleep(.6)
        assert other_text in str(api('tasks/'+job['taskId']))
        follow='async-'+secrets.token_hex(6)
        step=api('bots/advisor/messages','POST',{'text':'请让寻势者异步复核 '+follow})
        root_task=await invoke(a,'chives_next_task',wait_seconds=5)
        assert follow in root_task['prompt']
        started=await tool(a,root_task,'delegate',bot='breakout_fund',brief='复核 '+follow)
        assert started['report_back']
        subtask=await invoke(b,'chives_next_task',wait_seconds=5)
        assert subtask['bot']=='breakout_fund' and follow in subtask['prompt']
        await answer(a,root_task,'已委派核对。')
        await answer(b,subtask,'异步核对完成 '+follow)
        followup=await invoke(a,'chives_next_task',wait_seconds=7)
        assert followup['bot']=='advisor' and '异步核对完成 '+follow in followup['prompt']
        await answer(a,followup,'核对回执 '+follow)
        await asyncio.sleep(.6)
        assert '核对回执 '+follow in str(api('tasks/'+step['taskId']))
        assert (await invoke(a,'chives_next_task'))['empty']
        print('same-task asynchronous follow-up passed')
        print('review, duplicate rejection, final answer passed')

asyncio.run(check())
