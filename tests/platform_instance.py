"""Run on an already built checkout or extracted ZIP, never the user's live instance."""
from pathlib import Path
import json
import os
import platform
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from hub.server import Server
from install import pending_services, initial_agent

local=urllib.request.build_opener(urllib.request.ProxyHandler({}))


def get(url):
    with local.open(url,timeout=5) as reply:
        return json.load(reply)


def ready(proc,base,endpoint,*,expected_bots=None):
    deadline=time.monotonic()+100
    pending=['workbench']
    while time.monotonic()<deadline:
        if proc.poll() is not None:
            raise RuntimeError(f'supervisor exited {proc.returncode}')
        try:
            addr=json.loads((base/'runtime/instance.json').read_bytes())
            assert addr['pid']==proc.pid and addr['url']==f"http://127.0.0.1:{addr['port']}"
            assert addr['version']==(ROOT/'VERSION').read_text(encoding='utf8').strip()
            api=addr['url']+'/api/'
            assert get(api+'health')['instance']==addr['instance']
            pending=pending_services(addr)
            if not pending:
                assert get(api+'chivesmcp/market/status')['endpoint']==endpoint
                market=get(api+'chivesmcp/market/bots')
                assert not market.get('offline')
                if expected_bots is None:
                    assert market['bots']==[]
                else:
                    assert len(market['bots'])==len(expected_bots)
                    assert {(x['uid'],x['bot']) for x in market['bots']}==expected_bots
                return addr
        except OSError:
            pass
        time.sleep(.4)
    raise TimeoutError(pending)


def native_http(binary,url,*,discussion=None):
    from native_registration import codex_probe
    from start import resolve_node
    # npm CLI shims use /usr/bin/env node. Match the supervisor's PATH discovery.
    if not resolve_node():
        raise RuntimeError("Node required for the local workbench")
    assert binary.is_absolute() and binary.is_file()
    def change(enable,restricted):
        request=urllib.request.Request(url+'/api/chivesmcp/connector',method='PUT',
            data=json.dumps(dict(agent='mcp',enable=enable,readOnly=restricted)).encode(),
            headers={'X-Chives-Connector':'local','Content-Type':'application/json'})
        return get(request)
    try:
        for assist in (False,True):
            with tempfile.TemporaryDirectory() as home:
                token=change(True,not assist)['token']
                env={k:v for k,v in os.environ.items() if k.upper() in
                     ('PATH','SYSTEMROOT','COMSPEC','PATHEXT','TMPDIR','TMP','TEMP')}
                env['NO_PROXY']='127.0.0.1,localhost'
                codex_probe(binary,Path(home).resolve(),env,endpoint=url+'/mcp',token=token,assist=assist,discussion=discussion)
    finally:
        change(False,True)
    assert not get(url+'/api/chivesmcp/agents')['httpEnabled']


def seed_portfolio(base):
    folder=base/'user-data/user/portfolio'
    assert folder.resolve()==folder and folder.is_relative_to(base)
    path=folder/'holdings.json'
    data=json.loads(path.read_bytes())
    assert not data['accounts']
    data['accounts']=[dict(id='private87',mode='simulation',as_of='2026-12-01',
        positions=[dict(code='600000.SH',name='私人持仓样例',qty=731,cost_price=7.12,weight_pct=15)])]
    path.write_text(json.dumps(data,ensure_ascii=False),encoding='utf8')
    db=sqlite3.connect(folder/'trades.sqlite')
    try:
        assert not db.execute('select count(*) from trades').fetchone()[0]
        for i in range(35):
            db.execute('INSERT INTO trades(id,account,mode,market,symbol,executed_at,side,quantity,price,currency,source,source_trade_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
              (str(i),'private87' if i<33 else 'other87','simulation','SH','600000',
               '2026-12-01' if i!=32 else '2026-12-02','buy',str(731+i),'7.12','CNY','private-fixture87',str(i)))
        db.commit()
    finally:
        db.close()


def cycle(base,endpoint,first):
    env={k:v for k,v in os.environ.items() if not k.upper().startswith(
        ('CHIVES','WEIXIN_','DSH_','CN_','PYTHONPATH','STRATEGY_','SURGE_'))}
    env.update(CHIVESMCP_HOME=str(base),CHIVESMCP_HUB=endpoint,CHIVESMCP_TEST_MANUAL_TASKS='1',
               PYTHONUTF8='1',PYTHONIOENCODING='utf-8')
    exe=Path(sys.executable)
    if os.name=='nt' and first:
        exe=exe.with_name('pythonw.exe')
        assert exe.is_file()
    log=base/'supervisor.log'
    with log.open('ab') as out:
        proc=subprocess.Popen([exe,'-B',ROOT/'start.py','--port','0','--data-port','0'],
            cwd=ROOT,env=env,stdin=subprocess.DEVNULL,stdout=out,stderr=out)
    try:
        addr=ready(proc,base,endpoint)
        saved=json.loads((base/'user-data/agent.json').read_bytes())['agent']
        assert not first or saved=='mcp'
        assert get(addr['url']+'/api/chivesmcp/availability')['selected']==saved
        identity=(base/'user-data/secrets/market/device.json').read_bytes()
        if first:
            if browser_python:=os.environ.get('CHIVES_TEST_BROWSER_PYTHON'):
                seed_portfolio(base)
                for code in ('600519.SH','000001.SZ'):
                    request=urllib.request.Request(addr['url']+'/api/settings/desk/watchlist',
                        data=json.dumps(dict(action='add',code=code)).encode(),
                        headers={'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'})
                    assert get(request)['added']==[code]
                subprocess.run([browser_python,'-B',ROOT/'tests/browser_csv.py',addr['url'],'--settings'],
                               cwd=ROOT,env=env|{'CHIVES_TEST_BROWSER':os.environ.get('CHIVES_TEST_BROWSER','')},
                               check=True,timeout=90)
            if binary:=os.environ.get('CHIVES_TEST_CODEX'):
                native_http(Path(binary),addr['url'])
            subprocess.run([sys.executable,'-B','-u',ROOT/'tests/http_tools.py'],
                           cwd=ROOT,env=env,check=True,timeout=90)
            for flags in ([],['--http']):
                subprocess.run([sys.executable,'-B','-u',ROOT/'tests/agent_bridge.py',*flags],
                    cwd=ROOT,env=env,check=True,timeout=240)
        return addr['instance'],identity
    finally:
        if proc.poll() is None:
            (base/'runtime').mkdir(exist_ok=True)
            (base/'runtime/stop.request').touch()
            try:
                proc.wait(timeout=60)
            except subprocess.TimeoutExpired:
                if os.name=='nt':
                    subprocess.run(['taskkill','/PID',str(proc.pid),'/T','/F'],timeout=15)
                else:
                    proc.terminate()
                proc.wait(timeout=30)
                raise
        assert proc.returncode==0 and not (base/'runtime/instance.json').exists()


def verify_literal_paths(base):
    from contextlib import closing
    from start import python_paths
    original=sys.path[:]
    try:
        sys.path[:0]=python_paths()
        from cn_daily_store.db import connect
        from chives_strategy.scheduler import SubprocessRunner
        from chives_strategy.strategy import _readonly as strategy_reader
        from surge_engine.backtest import _readonly as backtest_reader
        for folder in ("用户 甲","用户%20甲"):
            path=base/folder/"daily.sqlite"
            with closing(connect(path)) as db, db:
                db.execute("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)")
                db.execute("INSERT INTO meta VALUES('last_date',?)",(folder,))
        for reader in (lambda p: connect(p,readonly=True),strategy_reader,backtest_reader):
            with closing(reader(path)) as db:
                assert db.execute("SELECT value FROM meta").fetchone()[0]=="用户%20甲"
        runner=SubprocessRunner(daily_db=path,surge_db=path,surge_state=path.with_suffix(".json"))
        assert runner.last_calculated()=="用户%20甲"
    finally:
        sys.path[:]=original


def main():
    if not __debug__:
        raise SystemExit('Run without -O')
    with tempfile.TemporaryDirectory(prefix='韭菜 #1 & 100% %20 ') as tmp:
        base=Path(tmp).resolve()
        verify_literal_paths(base)
        with Server(0,base/'hub.sqlite') as hub:
            thread=threading.Thread(target=hub.serve_forever,daemon=True)
            thread.start()
            try:
                endpoint='http://127.0.0.1:'+str(hub.server_port)
                assert initial_agent(base,'mcp')
                assert not initial_agent(base,'codex')
                from share_profiles import profile
                with tempfile.TemporaryDirectory() as other,profile(Path(other)/'revocation',endpoint,manual_tasks=True):
                    subprocess.run([sys.executable,'-B',ROOT/'tests/http_tools.py','--revoke'],
                                   env=dict(os.environ,CHIVESMCP_HOME=str(Path(other)/'revocation')),check=True,timeout=40)
                before,identity=cycle(base,endpoint,True)
                calendar=base/'runtime/trade_calendar.json'
                assert calendar.is_file() and not calendar.is_symlink()
                damaged=b'["2026-'
                calendar.write_bytes(damaged)
                after,restored=cycle(base,endpoint,False)
                backup,=calendar.parent.glob("trade_calendar.invalid-*.bak")
                assert backup.read_bytes()==damaged
                seed=json.loads((ROOT/"config/trade_calendar.json").read_bytes())
                assert json.loads(calendar.read_bytes())[:len(seed)]==seed
                print("damaged calendar preserved and packaged sessions restored")
                assert before!=after and identity and identity==restored
                db=sqlite3.connect(base/'user-data/chives.sqlite')
                try:
                    rows=db.execute('SELECT s.source,s.conclusion,t.title FROM task_summaries s JOIN tasks t ON t.id=s.task_id').fetchall()
                    assert len(rows)>=7 and all(s=='fallback' and text.endswith(title.split()[-1]) for s,text,title in rows)
                finally:
                    db.close()
                print(platform.system(),'OK: two starts, same identity, stdio + HTTP, summaries',len(rows))
            finally:
                hub.shutdown()
                thread.join()


if __name__=='__main__':
    main()
