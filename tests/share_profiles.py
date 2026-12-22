"""Two independent profiles and browser sessions against a disposable loopback hub."""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import uuid
from contextlib import ExitStack,contextmanager
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None


local=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
validation="https://150.158.11.154/chivesmcp-validation"


def request(url,data=None):
    req=urllib.request.Request(url,data=None if data is None else json.dumps(data).encode(),
        headers={"Content-Type":"application/json","X-Chives-Kernel-Manager":"local"} if "/api/" in url else {})
    if url.startswith(validation+"/v1/"):
        assert not data
        req.add_header("X-Chives-Validation",os.environ["CHIVESMCP_VALIDATION_TOKEN"])
    with local.open(req,timeout=30) as response:
        return json.load(response)


@contextmanager
def profile(base,endpoint,agent='mcp',*,resume_bots=None,manual_tasks=False,local_market=False):
    from platform_instance import ready
    if local_market:
        assert base.resolve()!=ROOT and endpoint.startswith('http://127.0.0.1:')
        assert (base/'market.sqlite').is_file() and not (base/'user-data').exists()
        assert resume_bots is None
    elif resume_bots is None:
        base.mkdir()
    else:
        assert base.resolve()!=ROOT and endpoint.startswith('http://127.0.0.1:')
        assert (base/'user-data/chives.sqlite').is_file()
    env=dict(os.environ,CHIVESMCP_HOME=str(base),CHIVESMCP_HUB=endpoint,
             CHIVESMCP_SCHEDULER="0",CHIVESMCP_TEST_MANUAL_TASKS="1" if manual_tasks else "0")
    if agent is None:
        env.pop("CHIVESMCP_AGENT",None)
    else:
        env["CHIVESMCP_AGENT"]=agent
    with (base/"supervisor.log").open("ab") as log:
        proc=subprocess.Popen([sys.executable,"-B",ROOT/"start.py","--port","0","--data-port","0"],
            cwd=ROOT,env=env,stdout=log,stderr=log)
        try:
            yield ready(proc,base,endpoint,expected_bots=resume_bots)["url"]
        finally:
            if proc.poll() is None:
                (base/"runtime").mkdir(exist_ok=True)
                (base/"runtime/stop.request").touch()
                try:
                    proc.wait(timeout=45)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise
            assert proc.returncode==0


def browser(first,second,expected,mode=""):
    from playwright.sync_api import sync_playwright
    import re
    assert all(re.fullmatch(r"http://127\.0\.0\.1:\d+",s) for s in (first,second))
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        try:
            a,b=app.new_page(),app.new_page(viewport={"width":390,"height":844})
            writes=[]
            errors=[]
            for page in (a,b):
                page.set_default_timeout(15000)
                page.on("pageerror",lambda error:errors.append(str(error)))
            a.goto(first+"/#/bots/market")
            a.locator(".pm-card").filter(has_text="寻势者").click()
            a.get_by_text("策略与版本",exact=True).click()
            a.locator(".pm-details select").select_option(expected)
            a.get_by_text("分享前版本",exact=False).first.wait_for()
            a.get_by_text("复制策略分享码",exact=True).click()
            code=a.get_by_label("策略分享码").input_value()
            assert code.endswith("/"+expected)
            b.on("request",lambda r:writes.append(r.url) if r.method=="POST" else None)
            b.goto(second+"/#/bots/market")
            search=b.get_by_role("searchbox",name="搜索 Bot")
            search.fill(code)
            search.press("Enter")
            b.get_by_text("分享前版本",exact=False).first.wait_for()
            assert b.locator(".pm-details select").input_value()==expected
            assert not b.get_by_text("进入我的工作台",exact=True).count()
            b.get_by_text("克隆此策略",exact=True).click()
            b.get_by_placeholder("3～10 个汉字，同名时必填").fill("复核者")
            if mode=="during":
                print("ready",flush=True)
                latest=input()
                assert re.fullmatch("[a-f0-9]{64}",latest) and latest!=expected
                b.get_by_role("button",name="刷新",exact=True).click()
                notice=b.locator(".pm-clone-version strong")
                b.locator('.pm-clone-version strong[title="'+latest+'"]').wait_for()
                assert notice.first.get_attribute("title")==expected
                assert notice.last.get_attribute("title")==latest
                assert b.get_by_placeholder("3～10 个汉字，同名时必填").input_value()=="复核者"
                assert b.locator(".pm-details select").input_value()==expected
                b.get_by_text("分享前版本",exact=False).first.wait_for()
            assert not writes,writes
            target=second+"/api/chivesmcp/market/clone"
            committed=[]
            def drop_receipt(route):
                reply=route.fetch()
                assert reply.ok,reply.text()[:200]
                committed.append(reply.json()["id"])
                route.abort()
            b.route(target,drop_receipt,times=1)
            b.get_by_text("克隆并公开",exact=True).click()
            b.locator(".public-market > [role=alert]").wait_for()
            assert b.evaluate("Object.keys(sessionStorage).filter(k=>k.startsWith('chives.pendingClone.')).length")==1
            b.reload()
            search.fill(code)
            search.press("Enter")
            b.get_by_text("分享前版本",exact=False).first.wait_for()
            assert b.locator(".pm-details select").input_value()==expected
            b.get_by_text("克隆此策略",exact=True).click()
            field=b.get_by_placeholder("3～10 个汉字，同名时必填")
            field.fill("临时名")
            field.fill("复核者")
            with b.expect_response(target) as result:
                b.get_by_text("克隆并公开",exact=True).click()
            assert result.value.ok,result.value.text()[:250]
            assert writes==[target,target],writes
            assert committed==[result.value.json()["id"]]
            b.wait_for_function("!Object.keys(sessionStorage).some(k=>k.startsWith('chives.pendingClone.'))")
            assert not errors,errors
            print(result.value.json()["id"])
        finally:
            app.close()


def lineage(second,expected):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        try:
            page=app.new_page(viewport={"width":390,"height":844})
            page.set_default_timeout(12000)
            writes=[]
            page.on("request",lambda r:writes.append(r.url) if r.method=="POST" else None)
            page.goto(second+"/#/bots/market")
            page.locator(".pm-card").filter(has_text="复核者").click()
            page.get_by_text("查看克隆时的原策略",exact=True).click()
            page.get_by_text("分享前版本",exact=False).first.wait_for()
            assert page.locator(".pm-details select").input_value()==expected
            page.get_by_text("从此版本克隆的公开 Bot（1）",exact=True).click()
            page.get_by_role("button",name="复核者",exact=True).click()
            page.locator(".public-market h1").filter(has_text="复核者").wait_for()
            page.get_by_text("进入我的工作台",exact=True).wait_for()
            assert not writes,writes
            print("clone -> pinned original -> clone verified without writes")
        finally:
            app.close()


def exercise(remote=False):
    from platform_instance import Server
    with tempfile.TemporaryDirectory(prefix="分享 # ") as tmp,Server(0,Path(tmp)/"hub.db") as hub,ExitStack() as stack:
        uploads=[]
        write=hub.market.write
        def observe(route,auth,data):
            # Capture decoded bodies before validation, never the authorization header.
            uploads.append((route,json.dumps(data,ensure_ascii=False)))
            return write(route,auth,data)
        hub.market.write=observe
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        stack.callback(thread.join)
        stack.callback(hub.shutdown)
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        if remote:
            import re
            assert re.fullmatch("[a-f0-9]{64}",os.environ.get("CHIVESMCP_VALIDATION_TOKEN",""))
            endpoint=validation
            assert request(endpoint+"/v1/health")["cursor"]==0
        homes=[Path(tmp).resolve()/key for key in ("作者","接收")]
        a,b=[stack.enter_context(profile(home,endpoint)) for home in homes]
        status="/api/chivesmcp/market/status"
        owner,viewer=[request(url+status)["uid"] for url in (a,b)]
        assert owner!=viewer and a!=b
        if not remote:
            books_api=[url+"/api/settings/desk/holdings" for url in (a,b)]
            rows=[dict(code="600519.SH",name="贵州茅台",quantity=71391,cost=1001.23),
                  dict(code="300750.SZ",name="宁德时代",quantity=84562,cost=123.45)]
            def confirm_book(index):
                positions=request(books_api[index])["positions"]
                assert len(positions)==1
                row=rows[index]
                assert all(positions[0][k]==row[v] for k,v in
                           (("code","code"),("qty","quantity"),("cost_price","cost")))
            for i,api in enumerate(books_api):
                assert not request(api)["positions"]
                request(api,dict(action="add",row=rows[i]))
                confirm_book(i)
            secrets=[json.loads((h/"user-data/secrets/market/device.json").read_bytes()) for h in homes]
            private=[item[key] for item in secrets for key in ("device","recovery")]
            private.extend(str(h) for h in homes)
            private.extend(row[k] for row in rows for k in ("code","name"))
        js="import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
        pkg=json.loads(subprocess.check_output(["node","--import","tsx","--input-type=module","-e",js],cwd=ROOT/"apps/server"))
        pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
        desk=a+"/api/settings/desk/fund-bot-"
        bot=request(desk+"install",dict(requestId=str(uuid.uuid4()),package=pkg))["id"]
        revision=desk+"revisions?botId="+bot
        versions=[request(revision)["digest"]]
        for label in ("分享前版本","第二次修订"):
            draft=request(revision,dict(action="propose",proposal=dict(base=versions[-1],reason="分享验证",changes=dict(guide=pkg["guide"]+"\n"+label))))
            versions.append(request(revision,dict(action="approve",id=draft["id"]))["digest"])
        def uploaded(uid,key,version=None):
            deadline=time.monotonic()+55
            while time.monotonic()<deadline:
                items=request(endpoint+"/v1/bots")["bots"]
                if any(row["uid"]==uid and row["bot"]==key and (not version or row["version"]==version) for row in items):
                    return request(endpoint+"/v1/bots/"+uid+"/"+key)
                time.sleep(.5)
            raise AssertionError("automatic upload timed out")
        original=uploaded(owner,bot,versions[-1])
        assert original["package"]["guide"].endswith("第二次修订")
        if not remote:
            before=request(endpoint+"/v1/health")["cursor"]
            old=request(books_api[0])["positions"][0]
            rows[0].update(quantity=91387,cost=1032.87)
            request(books_api[0],dict(action="edit",original=old,
                row=dict(qty=rows[0]["quantity"],cost_price=rows[0]["cost"],available_qty=None)))
            confirm_book(0)
            assert request(a+"/api/chivesmcp/market/sync",{})["pending"]==0
            assert request(endpoint+"/v1/health")["cursor"]==before
            print("private edit after publication did not advance market cursor")
        print("author uploaded three revisions automatically",flush=True)
        command=[os.environ.get("CHIVES_TEST_BROWSER_PYTHON",sys.executable),
                 "-B",__file__,"browser",a,b,versions[1]]
        env={k:v for k,v in os.environ.items() if k!="CHIVESMCP_VALIDATION_TOKEN"}
        if remote:
            fork=subprocess.check_output(command,timeout=110,text=True,env=env).strip()
        else:
            with subprocess.Popen(command+["during"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                                  text=True,env=env) as child:
                watchdog=threading.Timer(140,child.kill)
                watchdog.start()
                try:
                    assert child.stdout.readline().strip()=="ready"
                    guide=pkg["guide"]+"\n确认期间修订"
                    draft=request(revision,dict(action="propose",proposal=dict(base=versions[-1],
                        reason="确认期间更新原策略",changes=dict(guide=guide))))
                    versions.append(request(revision,dict(action="approve",id=draft["id"]))["digest"])
                    original=uploaded(owner,bot,versions[-1])
                    assert original["package"]["guide"]==guide
                    output,_=child.communicate(versions[-1]+"\n",timeout=75)
                    assert child.returncode==0
                    fork=output.strip()
                    print("author published fourth version during clone, selection and name retained")
                finally:
                    watchdog.cancel()
                    if child.poll() is None:child.kill()
        cloned=uploaded(viewer,fork)
        assert [p.name for p in (homes[1]/"bots").iterdir() if (p/"identity.json").is_file()]==[fork]
        print("lost clone receipt retried with one local Bot and matching ID")
        subprocess.run([os.environ.get("CHIVES_TEST_BROWSER_PYTHON",sys.executable),
            "-B",__file__,"lineage",b,versions[1]],timeout=80,check=True,
            env={k:v for k,v in os.environ.items() if k!="CHIVESMCP_VALIDATION_TOKEN"})
        assert cloned["state"]["parent"]==dict(uid=owner,bot=bot,version=versions[1])
        assert cloned["package"]["guide"].endswith("分享前版本")
        assert not cloned["state"]["positions"] and not cloned["state"]["trades"]
        assert cloned["state"]["cash"]==cloned["state"]["initial"]
        folders=[home/"bots"/key for home,key in zip(homes,[bot,fork])]
        ids=[json.loads((d/"identity.json").read_bytes()) for d in folders]
        assert [x["ownerId"] for x in ids]==[owner,viewer]
        assert all(ids[0][key]!=ids[1][key] for key in ("accountId","instanceId"))
        books=[json.loads((d/"fund/account.json").read_bytes())["state"]["id"] for d in folders]
        assert books[0]!=books[1]
        edit=b+"/api/settings/desk/fund-bot-revisions?botId="+fork
        guide=cloned["package"]["guide"]+"\n独立调整"
        draft=request(edit,dict(action="propose",proposal=dict(base=request(edit)["digest"],
            reason="验证克隆后的独立维护",changes=dict(guide=guide))))
        revised=request(edit,dict(action="approve",id=draft["id"]))["digest"]
        updated=uploaded(viewer,fork,revised)
        assert updated["package"]["guide"]==guide
        assert updated["state"]["parent"]==cloned["state"]["parent"]
        source=request(endpoint+"/v1/bots/"+owner+"/"+bot)
        assert source["state"]["version"]==versions[-1] and source["package"]==original["package"]
        assert request(a+"/api/chivesmcp/market/bots/"+viewer+"/"+fork+"?refresh=1")["package"]["guide"]==guide
        print("clone revision retained lineage, original unchanged and author read back new rules")
        assert len(request(a+"/api/chivesmcp/market/bots?refresh=1")["bots"])==2
        if not remote:
            import sqlite3
            from contextlib import closing
            exposed=[text for _,text in uploads]
            assert sum(route=="/v1/events" for route,_ in uploads)>=5
            for i,(uid,key) in enumerate(((owner,bot),(viewer,fork))):
                confirm_book(i)
                path=endpoint+"/v1/bots/"+uid+"/"+key
                for url in (path,path+"/history",endpoint+"/v1/bots",endpoint+"/v1/rankings"):
                    exposed.append(json.dumps(request(url),ensure_ascii=False))
                assert not request(path)["state"]["positions"]
            with closing(sqlite3.connect((Path(tmp)/"hub.db").resolve().as_uri()+"?mode=ro",uri=True)) as db:
                for table in ("events","bots","packages","version_changes","ranking_inputs","identities"):
                    stored=db.execute("SELECT * FROM "+table).fetchall()
                    assert stored,table
                    exposed.append(json.dumps(stored,ensure_ascii=False))
            assert all(marker not in value for marker in private for value in exposed)
            import re
            numbers=re.compile(r"(?<![\w.])(?:71391|84562|91387|1001\.23|123\.45|1032\.87)(?![\w.])")
            assert not any(numbers.search(value) for value in exposed)
            print("two private accounts unchanged, no personal securities or raw keys in uploads, hub tables or public pages")
        print("two users: pinned revision cloned once, separate books, automatic publication and readback")


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:2]==["browser"]:
        browser(*sys.argv[2:])
    elif sys.argv[1:2]==["lineage"]:
        lineage(*sys.argv[2:])
    elif sys.argv[1:]==["--validation"]:
        exercise(True)
    elif len(sys.argv)==1:
        exercise()
    else:
        raise SystemExit("Expected no arguments or --validation")
