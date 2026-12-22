"""Opt in during the A-share session. Use --observe for a satisfied level or --cross for an observed move."""
from contextlib import closing
from datetime import datetime,timedelta,timezone
from pathlib import Path
import json,os,sqlite3,subprocess,sys,tempfile,threading,time
from platform_instance import Server
from share_profiles import profile,request

def notifications(base):
    uri=(base/'user-data/chives.sqlite').as_uri()+'?mode=ro'
    with closing(sqlite3.connect(uri,uri=True)) as db:
        return db.execute("SELECT id,title,body FROM notifications WHERE title LIKE '盯盘已触发%'").fetchall()

def check(cross):
    tz=timezone(timedelta(hours=8))
    start=datetime.now(tz)
    clock=start.strftime('%H:%M')
    assert '09:30'<=clock<'11:28' or '13:00'<=clock<'14:55'
    with tempfile.TemporaryDirectory() as tmp, Server(0,Path(tmp)/'market.sqlite') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        base=Path(tmp).resolve()/'trial'
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        try:
            with profile(base,endpoint) as url:
                os.link(Path(tmp)/'market.sqlite',base/'market.sqlite')
                subprocess.run([sys.executable,'-Bu',Path(__file__).with_name('watch_bridge.py'),'--cross' if cross else '--live-level'],
                    env=dict(os.environ,CHIVESMCP_HOME=str(base)),timeout=75,check=True)
                for _ in range(180 if cross else 60):
                    rows=notifications(base)
                    if rows:break
                    time.sleep(1)
                assert len(rows)==1,rows
                def read(name):
                    return [json.loads(line) for line in (base/'runtime/watch'/(name+'.jsonl')).read_bytes().splitlines()]
                events=[r for r in read('alerts') if r['code']=='600519.SH' and r['rule_type']=='plan' and r['detail']['to']=='execute']
                assert len(events)==1
                event=events[0]
                at=datetime.fromisoformat(event['ts'])
                assert start<=at<=datetime.now(tz)
                if cross:
                    sample=json.loads((base/'before.json').read_bytes())
                    assert event['detail']['plan_id']==sample['id']
                    assert event['detail']['from']=='await_confirm' and event['detail']['to']=='execute'
                    assert datetime.fromisoformat(sample['ts'])<at
                    assert event['price']>=sample['hi'] or event['price']<=sample['lo']
                else:
                    assert event['price']>=1000
                poll=next(r for r in read('polls') if r['last_rule_eval_ts']==event['ts'] and r['lag_seconds'] is not None)
                assert poll['ok'] and poll['trading_day'] and poll['session']=='open' and not poll['stale']
                assert 0<=poll['lag_seconds']<=poll['max_lag_seconds']
                if cross:
                    exchange=at-timedelta(seconds=poll['lag_seconds'])
                    assert exchange>datetime.fromisoformat(sample['exchange'])
                    print('trigger exchange',exchange.isoformat(),event['price'])
                _,title,body=rows[0]
                assert event['detail']['label'] in title and body.count('贵州茅台')==1
                assert f"{event['price']:.2f} 元" in body and at.astimezone(tz).strftime('%Y-%m-%d %H:%M:%S') in body
                if cross:
                    up=event['price']>=sample['hi']
                    expected='站上' if up else '跌破'
                    assert expected in body and ('跌破' if up else '站上') not in body,body
                    assert event['detail']['matched']==[dict(type='price_cross',direction='up' if up else 'down',
                                                         level=sample['hi'] if up else sample['lo'])]
                print(body,'lag',poll['lag_seconds'])
            with profile(base,endpoint,resume_bots=set()):
                time.sleep(12)
                assert notifications(base)==rows
                assert request(endpoint+'/v1/bots')['cursor']==0
                print('One notification across restart, no public events')
        finally:
            hub.shutdown()
            thread.join()

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in (['--observe'],['--cross']):raise SystemExit('Use --observe in trading hours')
    check('--cross' in sys.argv)
