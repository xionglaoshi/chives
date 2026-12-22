"""Exercise a stopped upgrade after the hub committed a real Bot but lost its receipt."""
from contextlib import contextmanager
import hashlib,json,os,subprocess,sys,threading,time,uuid
from share_profiles import request
from platform_instance import Server,pending_services
from hub.server import check

@contextmanager
def live(root,env,version):
    with (root.parent/'trial.log').open('ab') as log:
        proc=subprocess.Popen([sys.executable,'-B','start.py','--port','0','--data-port','0'],
                              cwd=root,env=env,stdout=log,stderr=log)
        try:
            for _ in range(180):
                assert proc.poll() is None,'Supervisor stopped'
                path=root/'runtime/instance.json'
                if path.exists():
                    addr=json.loads(path.read_bytes())
                    assert addr['pid']==proc.pid and addr['version']==version
                    if not pending_services(addr):break
                time.sleep(.5)
            else:raise TimeoutError('Startup')
            url=addr['url']+'/api/'
            assert request(url+'chivesmcp/market/status')['endpoint']==env['CHIVESMCP_HUB']
            yield lambda path,data=None:request(url+path,data)
        except Exception:
            print((root.parent/'trial.log').read_text(errors='replace')[-500:])
            raise
        finally:
            if proc.poll() is None:
                (root/'runtime/stop.request').touch()
                try:assert proc.wait(timeout=50)==0
                except subprocess.TimeoutExpired:
                    proc.terminate()
                    proc.wait(timeout=20)
                    raise

def exercise(root,env,archive,digest,new,*,interrupt_build=False):
    with Server(0,root.parent/'market.sqlite') as server:
        worker=threading.Thread(target=server.serve_forever,daemon=True)
        worker.start()
        endpoint=f'http://127.0.0.1:{server.server_port}'
        env=dict(env,CHIVESMCP_AGENT='mcp',CHIVESMCP_SCHEDULER='0',CHIVESMCP_HUB=endpoint)
        write=server.market.write
        blocked=threading.Event()
        blocked.set()
        retries=[]
        def interrupt(route,auth,data):
            result=write(route,auth,data)
            if route=='/v1/events':
                if blocked.is_set():check(False,'unavailable',503)
                retries.append(result.get('duplicate'))
            return result
        server.market.write=interrupt
        holdings='settings/desk/holdings'
        sync='chivesmcp/market/sync'
        try:
            subprocess.run([sys.executable,'-B','install.py','build'],env=env,cwd=root,check=True,timeout=300)
            with live(root,env,'0.0.0') as api:
                preview=api(holdings,dict(action='preview_additions',rows=[
                    dict(code='600519',name='贵州茅台',qty=123,cost_price=1234.56)]))
                assert api(holdings,dict(action='confirm_additions',rows=preview['added']))['added']==1
                js="import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
                pkg=json.loads(subprocess.check_output(['node','--import','tsx','--input-type=module','-e',js],
                               cwd=root/'apps/server',env=env))
                pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
                bot=api('settings/desk/fund-bot-install',dict(requestId=str(uuid.uuid4()),package=pkg))['id']
                before=api(sync,{})
                assert before['pending'] and before['problem'] and not before['bots'][0]['ack']
                uid=before['uid']
                snapshot=request(endpoint+'/v1/bots')
                assert snapshot['cursor'] and len(snapshot['bots'])==1
                print('Before upgrade: confirmed hub commit, client pending',before['pending'])
            paths=[root/'user-data/secrets/market/device.json',root/'user-data/secrets/market/outbox.sqlite',
                   root/'bots'/bot/'fund/account.json',root/'user-data/chives.sqlite']
            def sums():return [hashlib.sha256(p.read_bytes()).digest() for p in paths]
            saved=sums()
            if interrupt_build:
                original=(root/"FILES.json").read_bytes()
                old=json.loads(original)["files"]
                code="""import os,sys,update
from pathlib import Path
build=update.build
def crash_after_swap(folder):
    if folder==update.ROOT and update.PENDING.exists():
        os._exit(77)
    build(folder)
update.build=crash_after_swap
update.upgrade(Path(sys.argv[1]),sys.argv[2])
"""
                trial=subprocess.run([sys.executable,"-B","-c",code,archive,digest],cwd=root,env=env,timeout=420)
                assert trial.returncode==77 and (root/"runtime/update-pending.json").exists()
                assert json.loads((root/"FILES.json").read_bytes())==new and sums()==saved
                subprocess.run([sys.executable,"-B","update.py","--recover"],cwd=root,env=env,timeout=420,check=True)
                assert (root/"FILES.json").read_bytes()==original and sums()==saved
                assert all(hashlib.sha256((root/name).read_bytes()).hexdigest()==sha for name,sha in old.items())
                assert all(not (root/name).exists() for name in new["files"].keys()-old.keys())
                assert not (root/"runtime/update-pending.json").exists()
                print("Interrupted after source replacement, recovered",len(old),"sources and four private files")
            subprocess.run([sys.executable,'-B','update.py',archive,digest],cwd=root,env=env,timeout=420,check=True)
            assert sums()==saved and not (root/'runtime/update-pending.json').exists()
            assert all(hashlib.sha256((root/name).read_bytes()).hexdigest()==sha for name,sha in new['files'].items())
            blocked.clear()
            with live(root,env,new['version']) as api:
                for _ in range(45):
                    state=api('chivesmcp/market/status')
                    if not state['pending']:break
                    time.sleep(1)
                assert state['uid']==uid and not state['pending'] and not state['problem']
                assert state['bots'][0]['bot']==bot and state['bots'][0]['ack']>0
                assert retries and all(retries)
                position,=api(holdings)['positions']
                assert position['qty']==123 and position['cost_price']==1234.56
                assert request(endpoint+'/v1/bots')['cursor']==snapshot['cursor']
                public=request(endpoint+'/v1/bots/'+uid+'/'+bot)
                assert '1234.56' not in json.dumps(public)
                assert public['summary']['seq']==state['bots'][0]['ack']
                print('Automatic retry matched original receipt, cursor unchanged, private holding retained and absent from public detail')
        finally:
            server.shutdown()
            worker.join()
