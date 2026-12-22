"""Full local migration over an isolated loopback hub. Does not use user profiles."""
from pathlib import Path
import contextlib,json,os,socket,subprocess as sp,sys,tempfile,time,urllib.request,uuid,zipfile,sqlite3
root=Path(__file__).resolve().parents[1]
python=[sys.executable,"-B"]
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))

def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        return str(sock.getsockname()[1])

@contextlib.contextmanager
def service(args,env):
    proc=sp.Popen(python+args,env=env,cwd=root,stdout=sp.DEVNULL)
    try:
        yield proc
    finally:
        if args[0]=="start.py" and proc.poll() is None:
            runtime=Path(env["CHIVESMCP_HOME"])/"runtime"
            runtime.mkdir(exist_ok=True)
            (runtime/"stop.request").touch()
            try:
                assert proc.wait(timeout=60)==0
            except subprocess.TimeoutExpired:
                if os.name=="nt":
                    sp.run(["taskkill","/PID",str(proc.pid),"/T","/F"],timeout=10)
                else:
                    proc.terminate()
                proc.wait(timeout=25)
                raise
            assert not (runtime/"instance.json").exists()
        else:
            proc.terminate()
            proc.wait(timeout=25)

def run(folder):
    a,b,c=[folder/name for name in ("原用户","迁移 用户","其他用户")]
    for home in (a,b,c):
        home.mkdir()
    hp=port()
    endpoint="http://127.0.0.1:"+hp
    def env(home):
        return dict(os.environ,PYTHONIOENCODING='utf-8',CHIVESMCP_HOME=str(home),CHIVESMCP_HUB=endpoint,CHIVESMCP_AGENT="mcp",
                    CHIVES_WORKSPACE_DIR=str(home/"workspace"))
    def task(home,*args,ok=True):
        p=sp.run([*python,*args],env=env(home),cwd=root,encoding='utf-8',capture_output=True,timeout=45)
        assert (p.returncode==0)==ok,p.stderr[-300:]
        return p.stdout if ok else p.stderr
    def backup(home,action,ok=True):
        return task(home,"scripts/workbench-backup.py",root,home/"user-data",action,"user",archive,ok=ok)
    @contextlib.contextmanager
    def live(home):
        addr=home/"runtime/instance.json"
        with service(["start.py","--port",port(),"--data-port",port()],env(home)) as proc:
            for _ in range(180):
                assert proc.poll() is None
                if addr.exists():break
                time.sleep(.25)
            url=json.loads(addr.read_text())["url"]
            def api(route,body=None):
                req=urllib.request.Request(url+"/api/"+route,data=json.dumps(body).encode() if body is not None else None,
                    headers={"Content-Type":"application/json","X-Chives-Kernel-Manager":"local"})
                with opener.open(req,timeout=25) as reply:return json.load(reply)
            assert api("chivesmcp/market/status")["endpoint"]==endpoint
            yield api
    archive=folder/"user.zip"
    recovery=folder/"restore.json"
    sync="chivesmcp/market/sync"
    with service(["hub/server.py","--db",str(folder/"db"),"--port",hp],env(a)):
        with live(a) as api:
            api(sync,{})
            stale=folder/"before-bot.zip"
            task(a,"scripts/workbench-backup.py",root,a/"user-data","portable","user",stale)
            js="import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
            pkg=json.loads(sp.check_output(["node","--import","tsx","--input-type=module","-e",js],cwd=root/"apps/server"))
            pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
            bot=api("settings/desk/fund-bot-install",dict(requestId=str(uuid.uuid4()),package=pkg))["id"]
            state=api(sync,{})
            assert state["bots"][0]["ack"]>0 and not state["pending"]
        task(a,"identity.py","export",recovery)
        (a/"user-data/agent.json").write_text('{"agent":"trae"}',encoding="utf8")
        (a/"user-data/secrets/mcp-connections.json").write_text(json.dumps([
            dict(id="ext_0123456789abcdef",name="old-host-marker",enabled=False,source="custom",
                 spec=dict(type="http",url="http://127.0.0.1:1"),tools=[],revision="1")
        ]),encoding="utf8")
        backup(a,"portable")
        with zipfile.ZipFile(archive) as z:
            assert "user-data/secrets/market/outbox.sqlite" in z.namelist()
            assert "user-data/agent.json" not in z.namelist()
            assert not any(b"old-host-marker" in z.read(name) for name in z.namelist())
            assert "fund-bots/"+bot+"/identity.json" in z.namelist()
            assert not any(x.endswith("/device.json") for x in z.namelist())
        with live(c):pass
        assert "身份不一致" in backup(c,"prepare",False)
        broken=folder/"broken.zip"
        broken.write_bytes(b"not a backup")
        task(b,"identity.py","restore",recovery,"--backup",broken,ok=False)
        wrong=folder/"wrong.json"
        task(c,"identity.py","export",wrong)
        assert "身份不一致" in task(b,"identity.py","restore",wrong,"--backup",archive,ok=False)
        assert not (b/"user-data/secrets/market/device.json").exists()
        assert not (b/".chives-backup-user-data/pending").exists()
        assert "服务器 Bot 记录不一致" in task(b,"identity.py","restore",recovery,"--backup",stale,ok=False)
        assert not (b/".chives-backup-user-data/pending").exists()
        print("server rejected pre-Bot backup before revoking original device")
        task(a,"identity.py","export",folder/"owner-still-active.json")
        print("damaged and mismatched packages rejected before identity rotation")
        invalid=folder/"bad-token.json"
        invalid.write_text(json.dumps({**json.loads(recovery.read_bytes()),"recovery":"0"*64}))
        assert "403" in task(b,"identity.py","restore",invalid,"--backup",archive,ok=False)
        staged=b/"user-data/secrets/market/transfer.json"
        assert not staged.exists()
        lost="""import identity,sys
from pathlib import Path
send=identity.send
def drop(route,*args):
    result=send(route,*args)
    if route=="recovery" and result.get("rotated"):
        raise SystemExit("lost recovery response")
    return result
identity.send=drop
identity.restore(Path(sys.argv[1]),Path(sys.argv[2]))
"""
        assert "lost recovery response" in task(b,"-c",lost,recovery,archive,ok=False)
        before=staged.read_bytes()
        assert "身份迁移尚未完成" in task(b,"start.py","--port",port(),"--data-port",port(),ok=False)
        assert not (b/"user-data/secrets/market/device.json").exists()
        assert "原换机包" in task(b,"identity.py","restore",recovery,"--backup",stale,ok=False)
        assert staged.read_bytes()==before
        task(b,"identity.py","restore",recovery,"--backup",archive)
        assert not staged.exists() and (b/"user-data/secrets/market/device.json").read_bytes()==before
        print("lost recovery response survived startup and incorrect retry")
        assert (b/".chives-backup-user-data/pending/receipt.json").exists()
        selection=b/"user-data/agent.json"
        selection.write_text('{"agent":"mcp"}',encoding="utf8")
        provider=b/"user-data/secrets/mcp-connections.json"
        provider.write_text("[]",encoding="utf8")
        assert "403" in task(a,"identity.py","export",folder/"old.json",ok=False)
        device=Path("user-data/secrets/market/device.json")
        original=(b/device).read_bytes()
        (b/device).write_bytes((c/device).read_bytes())
        outcome=json.loads(backup(b,"apply"))
        assert outcome["status"]=="failed" and "身份不一致" in outcome["error"]
        assert not (b/"bots"/bot).exists()
        (b/device).write_bytes(original)
        print("identity change between preparation and restart rejected")
        backup(b,"prepare")
        with live(b) as api:
            new=api(sync,{})
            assert new["uid"]==state["uid"] and new["bots"] and new["bots"][0]["bot"]==bot,new["bots"]
            assert not new["pending"] and not new["problem"],new["problem"]
            assert new["bots"][0]["ack"]>=state["bots"][0]["ack"]
            with live(a) as retired:
                old=retired(sync,{})
                assert old["uid"]==new["uid"] and old["pending"]==0
                assert "403" in old["problem"] and "旧机" in old["problem"],old["problem"]
                assert retired("chivesmcp/market/bots?refresh=1")["bots"][0]["bot"]==bot
                current=api(sync,{})
                assert not current["problem"] and current["bots"]==new["bots"]
                print("old device denied on empty queue, anonymous reads and new device still working")
        assert (a/"bots"/bot/"fund/account.json").read_bytes()==(b/"bots"/bot/"fund/account.json").read_bytes()
        assert json.loads(selection.read_bytes())=={"agent":"mcp"} and provider.read_bytes()==b"[]"
        print("new host selection and provider configuration retained")
        print("identity, owner rejection, old device revocation, Bot and ledger restored")
        with contextlib.closing(sqlite3.connect(b/"user-data/secrets/market/outbox.sqlite")) as db, db:
            db.execute("update targets set seq=seq+1,ack=seq+1")
        assert "备份早于" in backup(b,"prepare",False)
        print("stale backup rejected")

if __name__=="__main__":
    with tempfile.TemporaryDirectory() as d:
        run(Path(d).resolve())
