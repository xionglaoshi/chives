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
    api('settings/proactive','PUT',dict(autoAnalysis=True,systemNotify=False,browserNotify=False))
    try:
        api("chivesmcp/assistant","POST",dict(agent="mcp",action="chives_next_task"))
        raise AssertionError('missing auth accepted')
    except urllib.error.HTTPError as err:
        assert err.code==403
    api('chivesmcp/agents','PUT',dict(agent='mcp'))
    async def run(selection):
        params=StdioServerParameters(command=sys.executable,args=[str(root/'scripts/chives_mcp.py'),*selection],
            env={'CHIVESMCP_HOME':str(profile)})
        async with stdio_client(params) as (reader,writer),ClientSession(reader,writer) as client:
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
            marker='local-bridge-test-'+secrets.token_hex(6)
            assert not await call('chives_next_task',wait_seconds=26)
            before=asyncio.get_running_loop().time()
            assert (await call('chives_next_task',wait_seconds=1))['empty']
            assert asyncio.get_running_loop().time()-before>=.9
            waiting=asyncio.create_task(call('chives_next_task',wait_seconds=10))
            await asyncio.sleep(.35)
            assert not waiting.done()
            job=api('bots/advisor/messages','POST',{'text':'隔离测试，创建一次性定时提醒，另建每五分钟的测试任务后删除。请记住我偏好先阅读简短摘要。 '+marker})
            row=await asyncio.wait_for(waiting,6)
            assert marker in row['prompt'] and row['bot']=='advisor'
            assert (await call('chives_next_task'))['empty']
            async def tool(name,**args):
                result=await call('chives_task_tool',id=row['id'],lease=row['lease'],tool=name,arguments=args)
                assert result and not result.get('isError'),(name,str(result)[:350])
                data=json.loads(result['content'][0]['text'])
                assert 'error' not in data,data
                return data
            import datetime,re
            original=(root/'packages/chives-mcp/src/tools.ts').read_text(encoding='utf8').split('export const CHIVES_TOOL_NAMES = [')[1].split('] as const')[0]
            expected=set(re.findall("'([a-z_]+)'",original))
            listing=await call('chives_task_tool',id=row['id'],lease=row['lease'],tool='list',arguments={})
            names={t['name'] for t in listing['tools']}
            assert len(expected)==14 and expected<=names,expected-names
            print('original tools visible',len(expected))
            assert marker in str(await tool('timeline_search',query=marker,task_id=job['taskId']))
            evidence='我偏好先阅读简短摘要'
            assert (await tool('memory_write',title='摘要偏好',body=evidence,kind='preference',evidence=evidence))['ok']
            assert evidence in str(await tool('memory_read',topic='摘要偏好'))
            print('timeline and memory write/read passed')
            draft=await tool('routine_create',title='隔离循环测试',schedule={'every_minutes':5},prompt=marker)
            assert draft['ok'] and not draft['routine']['enabled']
            rid=draft['routine']['id']
            assert rid in str(await tool('routine_list'))
            assert (await tool('routine_delete',id=rid))['ok']
            assert rid not in str(await tool('routine_list'))
            print('create, list, delete passed')
            now=datetime.datetime.now(datetime.timezone.utc)
            manual='--browser' in sys.argv
            due=(now+datetime.timedelta(seconds=35 if manual else 6)).isoformat()
            result=await tool('routine_create',title='隔离单次提醒',schedule={'once_at':due},prompt='只回复隔离测试已执行 '+marker)
            rid=result['routine']['id']
            assert not result['routine']['enabled']
            assert (await call('chives_answer',id=row['id'],lease=row['lease'],text='已创建，请在卡片启用。'))['accepted']
            await asyncio.sleep(.7)
            print('awaiting approval',due,flush=True)
            if not manual:api('routines/'+rid,'PATCH',{'enabled':True})
            for _ in range(4):
                task=await call('chives_next_task',wait_seconds=20)
                if not task or not task.get('id'):continue
                if '[Chives 任务小结]' in task['prompt'] and '主动消息 ·' not in task['prompt'].split('[用户的新消息]')[-1]:
                    summary=dict(title='定时提醒',conclusion='已创建',key_numbers=[],deliverables=[],open_questions=[],symbols=[],memories=[])
                    assert (await call('chives_answer',id=task['id'],lease=task['lease'],text=json.dumps(summary)))['accepted']
                    continue
                assert '主动消息 ·' in task['prompt'] and '隔离单次提醒' in task['prompt']
                break
            assert task and marker in task.get('prompt','') and task['id']!=row['id']
            assert datetime.datetime.now(datetime.timezone.utc)>=datetime.datetime.fromisoformat(due)
            assert (await call('chives_answer',id=task['id'],lease=task['lease'],text='隔离测试已执行 '+marker))['accepted']
            await asyncio.sleep(1)
            import sqlite3
            from contextlib import closing
            with closing(sqlite3.connect((profile/'user-data/chives.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
                rows=db.execute("select t.id,t.status from tasks t join messages m on m.task_id=t.id where t.origin='routine' and m.role='bot' and m.content=?",('隔离测试已执行 '+marker,)).fetchall()
                assert len(rows)==1 and rows[0][1]=='done',rows
                assert db.execute('select count(*) from notifications where task_id=?',(rows[0][0],)).fetchone()[0]==1
                assert db.execute('select next_run_at from routines where id=?',(rid,)).fetchone()==(None,)
            print('scheduled task answered, no next run, one notification',marker)
    await run(['--assist','mcp'])

asyncio.run(check())
