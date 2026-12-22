"""Two real Codex calls in a temporary profile, during the A-share session."""
from contextlib import closing
from datetime import datetime, timezone, timedelta
from pathlib import Path
import json, re, sqlite3, sys, tempfile, threading, time
from urllib.request import Request
from share_profiles import profile,request,local
from platform_instance import Server

def quote_rows(value):
    if isinstance(value,dict):
        if value.get('code')=='600519.SH' and 'quote_time' in value and 'price' in value:
            yield value
        for item in value.values():
            yield from quote_rows(item)
    elif isinstance(value,list):
        for item in value:
            yield from quote_rows(item)
    elif isinstance(value,str) and value.lstrip().startswith(('{','[')):
        try:
            yield from quote_rows(json.loads(value))
        except ValueError:
            pass

def run():
    now=datetime.now(timezone(timedelta(hours=8))).strftime('%H:%M')
    assert '09:30'<=now<'11:23' or '13:00'<=now<'14:50'
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'market.sqlite') as server:
        worker=threading.Thread(target=server.serve_forever,daemon=True)
        worker.start()
        endpoint=f'http://127.0.0.1:{server.server_port}'
        base=Path(tmp)/'trial'
        uri=(base/'user-data/chives.sqlite').as_uri()+'?mode=ro'
        def query(sql,*args):
            with closing(sqlite3.connect(uri,uri=True)) as db:
                return db.execute(sql,args).fetchall()
        def watch():
            return query('select id,status,created_task_id,trigger_task_id from watches where code=?','600519.SH')
        try:
            with profile(base,endpoint,agent='codex') as url:
                api=url+'/api/'
                assert request(api+'chivesmcp/availability')['selected']=='codex'
                settings=api+'settings/proactive'
                flags=dict(autoAnalysis=True,systemNotify=False,browserNotify=False,channelAdvice=False)
                with local.open(Request(settings,method='PUT',data=json.dumps(flags).encode(),
                                        headers={'Content-Type':'application/json'}),timeout=8) as reply:
                    assert reply.status==200
                assert flags.items()<=request(settings).items()
                request(api+'settings/desk/watchlist',dict(action='add',code='600519.SH'))
                task=request(api+'bots/advisor/messages',dict(text=(
                    '隔离验收。请现在调用 watch_plan_create，为自选股贵州茅台 600519.SH 建立一条一次性盯盘。'
                    '条件 price_cross，direction up，level 1000，已知当前可能满足，目的就是立即验收。'
                    '备注写明触发后仅调用 market_quote 核对并在本会话写出价格和行情时间，不修改盯盘、不交易、不外发。'
                    '本次创建后只回答创建结果，不再新建任何任务。')))['taskId']
                previous=None
                for _ in range(240):
                    tasks=query('select id,status from tasks where bot_id=? order by started_at','advisor')
                    records=watch()
                    if previous!=(tasks,records):
                        print('tasks',tasks,'watch',records)
                        previous=tasks,records
                    if any(s not in ('running','done') for _,s in tasks):break
                    if records and records[0][3] and dict(tasks).get(records[0][3])=='done':break
                    if not records and dict(tasks).get(task)=='done':break
                    time.sleep(1)
                for tid,status in tasks:
                    print('tools',query('select title,status from tool_events where task_id=?',tid))
                    print('reply',str(query("select content from messages where role='bot' and task_id=?",tid))[:320])
                assert len(records)==1
                key,status,source,trigger=records[0]
                assert status=='triggered' and source==task and trigger and trigger!=task
                assert dict(tasks)=={task:'done',trigger:'done'}
                replies=query("select content from messages where role='bot' and task_id=?",trigger)
                assert replies and '贵州茅台' in str(replies)
                alerts=[json.loads(line) for line in (base/'runtime/watch/alerts.jsonl').read_bytes().splitlines()]
                events=[a for a in alerts if a['rule_id']=='plan:chives-'+key and a['detail']['to']=='execute']
                assert len(events)==1 and events[0]['price']>=1000
                print('alert',events[0]['ts'],events[0]['price'])
                assert query("select 1 from tool_events where task_id=? and title='watch_plan_create' and status='completed'",task)
                outputs=query("select output from tool_events where task_id=? and title='market_quote' and status='completed'",trigger)
                quotes=[q for (output,) in outputs for q in quote_rows(output)]
                assert quotes, str(outputs)[:390]
                latest=max(quotes,key=lambda q:datetime.fromisoformat(q['quote_time']))
                when=datetime.fromisoformat(latest['quote_time'])
                print('verified tool observation',when.isoformat(),latest['price'])
                assert when>datetime.fromisoformat(events[0]['ts'])
                answer=' '.join(r[0] for r in replies).replace(',','')
                assert when.strftime('%H:%M:%S') in answer
                assert float(latest['price']) in [float(token) for token in re.findall(r'[0-9]+(?:[.][0-9]+)?',answer)]
                assert not query("select 1 from tool_events where task_id=? and title='notify_user'",trigger)
            with profile(base,endpoint,agent='codex',resume_bots=set()):
                time.sleep(12)
                assert watch()==records
                assert query("select id,status from tasks where bot_id='advisor' order by started_at")==tasks
                assert request(endpoint+'/v1/bots')['cursor']==0
                print('Restart verified, no duplicate task or public event')
        finally:
            server.shutdown()
            worker.join()

if __name__=='__main__':
    if not __debug__ or sys.argv[1:]!=['--live']:raise SystemExit('Use --live for real Codex calls')
    run()
