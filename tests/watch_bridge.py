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
    api('settings/proactive','PUT',dict(autoAnalysis=False,systemNotify=False,browserNotify=False))
    if not any(r['code']=='600519.SH' for r in api('settings/desk/watchlist')):
        api('settings/desk/watchlist','POST',dict(action='add',code='600519.SH'))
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
            job=api('bots/advisor/messages','POST',{'text':'隔离测试，请为600519.SH设置跌破1122.22元的条件盯盘，暂停、恢复、改成1133.33元并取消，完成后通知我 '+marker})
            row=await asyncio.wait_for(waiting,6)
            assert marker in row['prompt'] and row['bot']=='advisor'
            assert (await call('chives_next_task'))['empty']
            async def tool(name,**args):
                result=await call('chives_task_tool',id=row['id'],lease=row['lease'],tool=name,arguments=args)
                assert result and not result.get('isError'),(name,str(result)[:350])
                data=json.loads(result['content'][0]['text'])
                assert 'error' not in data,data
                return data
            assert {'watch_plan_create','watch_plan_update','watch_plan_list','watch_plan_delete','notify_user'}<=set(row['tools']),row['tools']
            import sqlite3
            from contextlib import closing
            with closing(sqlite3.connect((profile/'user-data/chives.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
                previous=db.execute("SELECT count(*) FROM notifications WHERE task_id=? AND title=?",(job['taskId'],'隔离盯盘验收')).fetchone()[0]
            item=await tool('watch_plan_create',code='600519.SH',label=marker,when=[dict(type='price_cross',direction='down',level=1122.22)])
            print('created',item.get('status'))
            assert item['ok'] and not item.get('sync_error')
            key=item['id']
            assert key in str(await tool('watch_plan_list'))
            for enabled in (False,True):
                assert (await tool('watch_plan_update',id=key,enabled=enabled))['enabled']==enabled
            assert (await tool('watch_plan_update',id=key,when=[dict(type='price_cross',direction='down',level=1133.33)]))['ok']
            assert '1133.33' in str(await tool('watch_plan_list'))
            if '--cross' in sys.argv:
                port=json.loads((profile/'runtime/instance.json').read_bytes())['engines']['radar']
                def radar(route):
                    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                            f'http://127.0.0.1:{int(port)}/'+route,timeout=4) as resp:
                        return json.load(resp)
                async def fresh(after=''):
                    for _ in range(80):
                        state=radar('state')
                        tick=state['last_rule_eval_ts']
                        if (tick and tick>after and state['session']=='open' and not state['stale']
                                and state['health']=='ok' and state['trading_day']
                                and '600519.SH' in state['quotes'] and state['last_poll_ts']==tick):
                            return tick,state['quotes']['600519.SH']
                        await asyncio.sleep(.25)
                    raise AssertionError('No fresh evaluation')
                tick,quote=await fresh()
                lo,hi=round(quote['price']-.60,2),round(quote['price']+.60,2)
                assert 0<lo<hi
                print('range',lo,hi)

            assert (await tool('watch_plan_delete',id=key))['ok']
            assert key not in str(await tool('watch_plan_list'))
            assert key in str(await tool('watch_plan_list',status='all'))
            if '--cross' in sys.argv:
                kept=await tool('watch_plan_create',code='600519.SH',label=marker+'-cross',match='any',
                    when=[dict(type='price_cross',direction='up',level=hi),dict(type='price_cross',direction='down',level=lo)])
                assert kept['ok'] and not kept.get('sync_error')
                created=radar('plans')['as_of']
                stamp,q=await fresh(created)
                plan=next((p for p in radar('plans')['plans'] if p['id']=='chives-'+kept['id']),None)
                assert plan,'Plan ended before a non-triggering observation was confirmed'
                assert plan['state']=='await_confirm' and plan['conds']['stock']==[False,False] and plan['last_price']==q['price'] and lo<q['price']<hi,(plan,q)
                sample=dict(id=plan['id'],lo=lo,hi=hi,ts=stamp,price=q['price'],exchange=q['exch_time'])
                (profile/'before.json').write_text(json.dumps(sample),encoding='utf8')
                print('observed',sample)
            if '--keep-trigger' in sys.argv or '--live-level' in sys.argv:
                kept=await tool('watch_plan_create',code='600519.SH',label=marker+'-2',when=[dict(type='price_cross',direction='up',level=1000) if '--live-level' in sys.argv else dict(type='price_cross',direction='down',level=1122.22)])
                assert kept['ok'] and not kept.get('sync_error')
                print('trigger',kept['id'])
            note=await tool('notify_user',title='隔离盯盘验收',body=marker,one_time_task=True)
            print(note)
            assert note['ok']
            assert (await call('chives_answer',id=row['id'],lease=row['lease'],text='盯盘流程完成 '+marker))['accepted']
            await asyncio.sleep(.75)
            with closing(sqlite3.connect((profile/'user-data/chives.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
                hits=db.execute("SELECT count(*) FROM notifications WHERE task_id=? AND title=?",(job['taskId'],'隔离盯盘验收')).fetchone()[0]
                assert hits==previous+1
            assert not await call('chives_task_tool',id=row['id'],lease=row['lease'],tool='watch_plan_list',arguments={})
            print('watch actions, completion notification and expired lease passed')
    await run(['--assist','mcp'])

asyncio.run(check())
