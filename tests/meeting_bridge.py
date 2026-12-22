"""Run against a disposable local-hub instance with a breakout_fund fixture."""
import asyncio,json,os,sys,urllib.request as u
from pathlib import Path
base=Path(sys.argv[1]).resolve()
if base==Path(__file__).resolve().parents[1] or not (base/'market.sqlite').is_file():
 raise SystemExit("需要带独立市场库的测试目录")
port=int(json.loads((base/'runtime/instance.json').read_text())['port'])
url=f'http://127.0.0.1:{port}/api/'
local=u.build_opener(u.ProxyHandler({}))
with local.open(url+'chivesmcp/market/status',timeout=5) as r:
 if not json.load(r)['endpoint'].startswith('http://127.0.0.1:'):
  raise SystemExit("请使用隔离市场")
def meeting(path,obj=None):
 req=u.Request(url+'meetings'+path,data=json.dumps(obj).encode() if obj is not None else None,headers={'Content-Type':'application/json','X-Chives-Meeting':'1','X-Chives-Kernel-Manager':'local'})
 with local.open(req,timeout=8) as r:return json.load(r)
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client
def verify_archive(room):
 import sqlite3,re
 from contextlib import closing
 data=base/'user-data'
 for _ in range(2):
  m=meeting(room)['meeting']
  assert m['phase']=='closed'
 rid=m['rounds'][-1]['id']
 tid='meeting-minutes:'+m['id']+':'+rid
 with closing(sqlite3.connect((data/'chives.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
  assert db.execute('select status from tasks where id=?',(tid,)).fetchall()==[('done',)]
  assert db.execute('select message_id from notifications where task_id=?',(tid,)).fetchall()==[(tid+':message',)]
  (content,),=db.execute('select content from messages where task_id=?',(tid,)).fetchall()
  assert '<!-- chives-meeting-v1' not in content and m['conclusion'] in content
  for speech in m['rounds'][-1]['speeches']:
   assert speech['text'] in content
  archive,=[f.read_text(encoding='utf8') for f in (data/'user/meetings').glob('*.md') if m['id'] in f.read_text(encoding='utf8')]
  assert content==re.sub(r'\n\n<!-- chives-meeting-v1 [A-Za-z0-9+/=]+ -->\n$','\n',archive)
 with closing(sqlite3.connect((base/'market.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
  rows=db.execute('select payload from events').fetchall()
  assert rows and all(s not in str(rows) for s in [m['id'],m['rounds'][-1]['question'],m['conclusion']])
 print('archive matches one delivered message, one notification, no meeting marker in public events')

async def concurrent(params):
 from contextlib import AsyncExitStack
 import uuid
 votes={'breakout_fund':'赞同','volume_fund':'反对','value_fund':'弃权'}
 async with AsyncExitStack() as stack:
  clients=[]
  for _ in votes:
   streams=await stack.enter_async_context(stdio_client(params))
   c=await stack.enter_async_context(ClientSession(*streams))
   await c.initialize()
   clients.append(c)
  async def take(client,stage):
   result=await client.call_tool('chives_next_task',dict(wait_seconds=5))
   assert not result.isError
   row=json.loads(result.content[0].text)
   assert f'会议阶段 {stage}' in row.get('prompt',''),(stage,row.get('bot'))
   return row
  async def answer(client,row,text,reject=False):
   out=await client.call_tool('chives_answer',dict(id=row['id'],lease=row['lease'],text=text))
   if reject:
    assert out.isError
   else:
    assert not out.isError and json.loads(out.content[0].text)['accepted']
  chair=clients[0]
  assert json.loads((await chair.call_tool('chives_next_task',{})).content[0].text)['empty']
  i='/'+meeting('',{})['meeting']['id']
  for bot in votes:
   meeting(i+'/invite',dict(bot=bot))
  item=dict(text='隔离并发投票 是否需要进一步核对？',key=str(uuid.uuid4()))
  meeting(i+'/vote',item)
  assert len(meeting(i+'/vote',item)['meeting']['rounds'])==1
  plan=await take(chair,'plan')
  await answer(chair,plan,json.dumps(dict(topic='隔离并发投票',question='核对',assignments=[])))
  rows=await asyncio.gather(*(take(c,'vote') for c in clients))
  assert {r['bot'] for r in rows}==set(votes)
  assert len({r['id'] for r in rows})==len({r['lease'] for r in rows})==3
  assert all('独立回执-' not in r['prompt'] for r in rows)
  await answer(chair,{**rows[0],'lease':rows[1]['lease']},'错配',True)
  async def vote(c,r):
   text=json.dumps(dict(vote=votes[r['bot']],reason='独立回执-'+r['bot']),ensure_ascii=False)
   await answer(c,r,text)
   await answer(c,r,text,True)
  await asyncio.gather(*(vote(c,r) for c,r in reversed(list(zip(clients,rows)))))
  seen=set()
  for _ in rows:
   row=await take(chair,'receipt')
   bot,=[b for b in votes if '独立回执-'+b in row['prompt']]
   seen.add(bot)
   await answer(chair,row,'归属-'+bot)
  assert seen==set(votes)
  summary=await take(chair,'summary')
  assert all('独立回执-'+bot in summary['prompt'] for bot in votes)
  await answer(chair,summary,'赞同、反对、弃权各一票。')
  for _ in range(50):
   data=meeting(i)['meeting']['rounds'][0]
   if data['state']=='done':break
   await asyncio.sleep(.1)
  assert data['state']=='done'
  assert len(data['speeches'])==3
  for s in data['speeches']:
   assert (s['vote'],s['note'],s['text'])==(votes[s['bot']],'归属-'+s['bot'],'独立回执-'+s['bot'])
  meeting(i+'/close',{})
  await answer(chair,await take(chair,'close'),'三票各有归属。')
  for _ in range(50):
   if meeting(i)['meeting']['phase']=='closed':break
   await asyncio.sleep(.1)
  else:raise AssertionError('close timeout')
  verify_archive(i)
  print('three simultaneous leases, cross-lease rejection, duplicate rejection, attributed votes and minutes passed')

async def main():
 params=StdioServerParameters(command=sys.executable,args=[str(Path(__file__).resolve().parents[1]/'scripts/chives_mcp.py'),'--assist','mcp'],env={'CHIVESMCP_HOME':str(base)})
 if sys.argv[2:]==['--concurrent']:
  return await concurrent(params)
 async with stdio_client(params) as streams,ClientSession(*streams) as c:
  await c.initialize()
  async def call(name,**kw):
   r=await c.call_tool(name,kw)
   assert not r.isError,str(r)[:220]
   return json.loads(r.content[0].text)
  assert (await call('chives_next_task'))['empty']
  import uuid,re
  i='/'+meeting('',{})['meeting']['id']
  meeting(i+'/invite',dict(bot='breakout_fund'))
  for action in ('question','vote','close'):
   meeting(i+'/'+action,dict(text='隔离会议24 是否需要补充成交量依据？',key=str(uuid.uuid4())))
   for _ in range(6):
    row=await call('chives_next_task',wait_seconds=4)
    if not row.get('prompt'):
     print(str(meeting(i)['meeting']['rounds'])[-340:]);raise RuntimeError
    stage=re.search(r'会议阶段 (\w+)',row['prompt'])[1]
    print(stage,row['bot'],row.get('tools'),flush=True)
    if stage in ('research','vote'):
     assert row['bot']=='breakout_fund' and '当前职责' in row['prompt']
     assert row['tools']==['read_skill']
     s=await call('chives_task_tool',id=row['id'],lease=row['lease'],tool='read_skill',arguments={})

     assert 'technical-signals' in str(s) and 'company-profile' not in str(s)
     grant=dict(id=row['id'],lease=row['lease'],tool='read_skill')
     content=await call('chives_task_tool',**grant,arguments={'name':'technical-signals'})
     assert 'name: technical-signals' in str(content)
     denied=await c.call_tool('chives_task_tool',{**grant,'arguments':{'name':'company-profile'}})
     assert denied.isError or '未获分配' in str(denied)
     if sys.argv[2:]==['--interrupt'] and stage=='research':
      meeting(i+'/close',{})
      late='已散会的迟到回执-'+uuid.uuid4().hex
      denied=await c.call_tool('chives_task_tool',{**grant,'arguments':{'name':'technical-signals'}})
      assert denied.isError and 'name: technical-signals' not in str(denied)
      refused=await c.call_tool('chives_answer',dict(id=row['id'],lease=row['lease'],text=late))
      assert refused.isError
      chair=await call('chives_next_task',wait_seconds=5)
      assert chair['bot']=='advisor' and '会议阶段 close' in chair['prompt'] and late not in chair['prompt']
      assert (await call('chives_answer',id=chair['id'],lease=chair['lease'],text='研究已中止，尚无实际结论。'))['accepted']
      for _ in range(60):
       result=meeting(i)['meeting']
       if result['phase']=='closed':break
       await asyncio.sleep(.1)
      assert result['phase']=='closed' and late not in str(result)
      assert result['rounds'][-1]['state']=='interrupted'
      assert result['rounds'][-1]['speeches'][0]['state']=='cancelled'
      verify_archive(i)
      assert all(late not in f.read_text(encoding='utf8') for f in (base/'user-data/user/meetings').glob('*.md'))
      assert (await call('chives_next_task'))['empty']
      print('interrupted research lost tool and answer access; minutes exclude late answer')
      return
    else:assert not row.get('tools')
    ans={'plan':json.dumps(dict(topic='隔离会议24',question='补充依据',assignments=[])),'research':'样例研究缺少成交量','vote':json.dumps(dict(vote='赞同',reason='样例需要更多依据')),'receipt':'寻势者要求补充依据','summary':'本轮寻势者要求补充依据','close':'已归档，待补充成交量。'}[stage]
    assert (await call('chives_answer',id=row['id'],lease=row['lease'],text=ans))['accepted']
    if stage in ('summary','close'):break
   await asyncio.sleep(.45)
   data=meeting(i)['meeting']
   assert data['rounds'][-1]['state']=='done',str(data)[-360:]
  assert data['phase']=='closed' and data['rounds'][1]['speeches'][0]['vote']=='赞同'
  verify_archive(i)
  print(i,'closed',len(data['rounds']))
import logging;logging.disable(logging.INFO)
asyncio.run(main())
