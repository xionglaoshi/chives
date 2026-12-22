"""Optional browser acceptance with an isolated supervisor, HTTP hub and synthetic fills."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

ROOT=Path(__file__).resolve().parents[1]


def browser(base):
    from playwright.sync_api import sync_playwright
    state=json.loads((base/"runtime/instance.json").read_bytes())
    url=state["url"]
    assert url==f"http://127.0.0.1:{state['port']}"
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        page=app.new_page(viewport={"width":1366,"height":830})
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.set_default_timeout(15000)
        page.goto(url+"/#/bots/market")
        market=page.locator(".public-market")
        def click(title):
            market.get_by_role("button",name=title,exact=True).click()
        card=market.locator(".pm-card").filter(has_text="测试选手")
        card.wait_for()
        start=time.perf_counter()
        card.click()
        market.locator(".pm-facts").filter(has_text="99999").wait_for()
        print("cold detail ms",round((time.perf_counter()-start)*1000))
        start=time.perf_counter()
        market.get_by_text("2025-04-09 盘中估值",exact=False).first.wait_for()
        click("持仓与调研")
        market.get_by_text("标记价 15.00",exact=False).first.wait_for()
        click("历史成交")
        section=market.locator(".pm-trades")
        rows=section.locator("p")
        rows.first.wait_for()
        print("history visible ms",round((time.perf_counter()-start)*1000))
        assert rows.count()==30 and "99999 股" in rows.first.inner_text()
        click("下一页")
        first=rows.first.inner_text()
        assert "99969 股" in first
        with page.expect_response(lambda r:"known=2&fills=99999" in r.url and
                                  (base/"committed").exists(),timeout=25000) as received:
            (base/"add").touch()
        new=market.get_by_role("button",name="新增 1 笔，回到最新")
        new.wait_for()
        market.get_by_text("2025-04-09 收盘结算",exact=False).first.wait_for()
        assert rows.first.inner_text()==first
        wire=received.value.json()
        assert wire["appendTo"]==2 and len(wire["state"]["trades"])==1
        assert "package" not in wire
        new.click()
        assert "100000 股" in rows.first.inner_text()
        click("最早")
        assert rows.count()==10 and "　1 股" in rows.last.inner_text()
        search=market.get_by_label("搜索成交")
        search.fill("首笔")
        assert rows.count()==1 and "首笔" in rows.first.inner_text()
        search.fill("TEST")
        market.get_by_label("成交方向").select_option(label="卖出")
        section.get_by_role("status").filter(has_text="50000 笔").wait_for()
        assert rows.count()==30 and all("卖出" in line for line in rows.all_inner_texts())
        page.set_viewport_size({"width":390,"height":844})
        assert section.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        assert market.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        with page.expect_response(lambda r:"known=3&fills=100000" in r.url) as same:
            click("刷新")
        assert same.value.json()["unchanged"]==3
        assert search.input_value()=="TEST"
        assert market.get_by_label("成交方向").input_value()=="卖出"
        section.evaluate("e=>e.scrollIntoView({block:'start',behavior:'instant'})")
        assert search.evaluate("""e=>{
          const r=e.getBoundingClientRect();
          return r.top>=95 && document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e;
        }""")
        if target:=os.environ.get("CHIVES_TEST_MARKET_SCREENSHOT"):
            shot=Path(target)
            if not shot.is_absolute() or shot.exists() or not shot.parent.is_dir():
                raise ValueError("Use a new absolute screenshot path")
            page.screenshot(path=shot)
        click("上报记录")
        market.locator(".pm-history summary").filter(has_text="新增成交 1").first.wait_for()
        if market.get_by_role("button",name="继续读取").count():
            click("继续读取")
        market.locator(".pm-history summary").filter(has_text="新增成交 99999").click()
        assert market.locator(".pm-history .pm-trades p").count()==30
        assert not errors, errors
        print("verified 100000 trades, 30 rows, delta retained page, earliest, filters, narrow layout and history")
        page.set_viewport_size({"width":1366,"height":830})
        page.goto(url+"/#/bots/market")
        page.reload()
        market.locator(".pm-card").filter(has_text="补传选手").click()
        click("复制策略分享码")
        shared=market.get_by_label("策略分享码").input_value()
        assert shared.startswith("chivesmcp:sample_fund@u_")
        click("上报记录")
        history=market.locator(".pm-history")
        original=history.locator("details").filter(has_text="第 1 次 ·").first
        original.locator("summary").first.click()
        (base/"burst").touch()
        history.get_by_role("button",name="补读中间 13 次上报").wait_for(timeout=26000)
        assert original.evaluate("e=>e.open")
        page.route("**/history?before=15",lambda route:route.abort("internetdisconnected"),times=1)
        click("补读中间 13 次上报")
        history.get_by_role("button",name="重试第 14 次及更早记录").wait_for()
        assert original.evaluate("e=>e.open")
        with page.expect_response(lambda r:r.url.endswith("/history?before=15") and r.ok,timeout=5000):
            page.evaluate("window.dispatchEvent(new Event('online'))")
        history.get_by_role("button",name="补读中间 3 次上报").wait_for(timeout=5000)
        assert not history.get_by_role("alert").count()
        print("online event retried the interrupted history page before=15")
        click("补读中间 3 次上报")
        history.locator("summary").filter(has_text="第 2 次 ·").first.wait_for()
        assert [int(s.split()[1]) for s in history.locator(":scope > details > summary").all_text_contents()]==list(range(24,0,-1))
        assert original.evaluate("e=>e.open")
        middle=history.locator("details").filter(has_text="第 8 次 ·").first
        middle.locator("summary").first.click()
        middle.locator(".pm-usage summary").click()
        assert "调研8" in middle.inner_text() and "模拟模型8" in middle.inner_text()
        assert not errors,errors
        print("24 reports contiguous, original expanded, model and research retained")
        other=app.new_page(viewport={"width":390,"height":844})
        other.on("pageerror",lambda e:errors.append(str(e)))
        writes=[]
        other.on("request",lambda r:writes.append(r.url) if r.method=="POST" else None)
        other.goto(url+"/#/bots/market")
        search=other.get_by_role("searchbox",name="搜索 Bot")
        search.fill(shared)
        search.press("Enter")
        other.get_by_text("guide",exact=True).wait_for(timeout=12000)
        assert other.locator(".pm-details select").input_value()==shared.split("/")[-1]
        other.get_by_role("button",name="跟随最新策略").click()
        other.get_by_text("updated guide",exact=True).wait_for(timeout=12000)
        other.get_by_role("button",name="涨停记录",exact=True).click()
        touches=other.get_by_role("region",name="涨停记录")
        touches.get_by_text("触板 2025-04-07 10:00:00",exact=False).wait_for(timeout=5000)
        assert touches.locator("article").count()==2
        assert touches.inner_text().count("此前持有 100 股")==2
        assert touches.inner_text().count("此前最近买入 2025-03-31 09:31:00")==2
        assert touches.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        print("390px two touches of the same stock and pre-window buy verified")
        assert not errors and not writes,(errors,writes)
        print("isolated browser opened historical strategy and followed latest without writes")
        for view in (page,other):
            view.set_viewport_size({"width":1366 if view==page else 390,"height":844})
            dialog=view.get_by_role("dialog",name="全局搜索")
            for term,heading,route in (("涨停榜","AI 大逃杀","#/bots"),("Bot市场","Bot 市场","#/bots/market")):
                view.keyboard.press("Control+k")
                box=dialog.get_by_role("searchbox")
                box.fill(term)
                box.press("Enter")
                view.locator(".public-market h1").filter(has_text=heading).wait_for(timeout=5000)
                assert view.url.endswith(route),view.url
            view.keyboard.press("Control+k")
            dialog.get_by_role("button",name="命令",exact=True).click()
            box=dialog.get_by_role("searchbox")
            box.fill("uninstall")
            box.press("Enter")
            dialog.get_by_text("python install.py uninstall",exact=True).first.wait_for()
            assert "仅预览" in dialog.inner_text() and "chives uninstall" not in dialog.inner_text()
            view.keyboard.press("Escape")
            assert box.input_value()=="uninstall"
            view.keyboard.press("Escape")
            dialog.wait_for(state="hidden")
        assert not errors and not writes,(errors,writes)
        print("global search shortcuts, market routes and uninstall preview on desktop and mobile")
        app.close()


def exercise():
    from platform_instance import Server,ready
    sys.path.insert(0,str(ROOT/"hub"))
    from test_hub import sample,digest
    with tempfile.TemporaryDirectory(prefix="市场浏览 ") as tmp, Server(0,Path(tmp)/"hub.db") as hub:
        base=Path(tmp).resolve()
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        env=dict(os.environ,CHIVESMCP_HOME=str(base),CHIVESMCP_HUB=endpoint,
                 CHIVESMCP_AGENT="mcp",CHIVESMCP_SCHEDULER="0")
        with (base/"service.log").open("ab") as log:
            proc=subprocess.Popen([sys.executable,"-B",ROOT/"start.py","--port","0","--data-port","0"],
                cwd=ROOT,env=env,stdout=log,stderr=log)
        try:
            ready(proc,base,endpoint)
            k,r,burst=sample(18)
            owner="Bearer "+k
            hub.market.write("/v1/devices",owner,dict(uid=burst["uid"],recoveryHash=digest(r)))
            burst["state"]["name"]=burst["package"]["name"]="补传选手"
            assert hub.market.write("/v1/events",owner,burst)["ack"]==1
            key,recovery,event=sample(17)
            auth="Bearer "+key
            hub.market.write("/v1/devices",auth,dict(uid=event["uid"],recoveryHash=digest(recovery)))
            event["state"]["valuation"]=dict(day="2025-04-09",phase="live",generated="2025-04-09T03:30:00.000Z")
            trade=event["state"]["trades"][0]
            event["state"]["trades"]=[]
            event["tradeRows"]=[["TEST","首笔" if i==0 else "样例",i+1,10,0,trade["date"],trade["at"],
                                "卖出" if i%2 else "买入"] for i in range(99999)]
            assert hub.market.write("/v1/events",auth,event)["ack"]==1
            del event["tradeRows"]
            event["state"]["trades"]=[dict(trade,side="卖出",shares=100000)]
            event["state"]["valuation"].update(phase="settled",generated="2025-04-09T07:01:00.000Z")
            event.update(seq=2,tradeBase=99999)
            with subprocess.Popen([os.environ.get("CHIVES_TEST_BROWSER_PYTHON",sys.executable),
                                   "-u","-B",__file__,"browser",str(base)],env=env) as child:
                try:
                    deadline=time.monotonic()+40
                    while not (base/"add").exists() and child.poll() is None and time.monotonic()<deadline:
                        time.sleep(.01)
                    assert (base/"add").exists()
                    assert hub.market.write("/v1/events",auth,event)["ack"]==2
                    (base/"committed").touch()
                    deadline=time.monotonic()+45
                    while not (base/"burst").exists() and child.poll() is None and time.monotonic()<deadline:
                        time.sleep(.05)
                    assert (base/"burst").exists()
                    for seq in range(2,25):
                        if seq==24:
                            burst["state"]["version"]=digest("revised")
                            burst["package"]["guide"]="updated guide"
                        burst["seq"]=seq
                        burst["state"].update(research=[dict(code="TEST",name="调研"+str(seq))],
                            modelUsage=[dict(model="模拟模型"+str(seq),calls=1,measured=1,tokens=seq)],modelTokens=seq)
                        assert hub.market.write("/v1/events",owner,burst)["ack"]==seq
                    assert child.wait(timeout=45)==0
                finally:
                    if child.poll() is None:
                        child.terminate()
        finally:
            (base/"runtime/stop.request").touch()
            proc.wait(timeout=35)
            hub.shutdown()
            thread.join()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:2]==["browser"]:
        browser(Path(sys.argv[2]))
    else:
        exercise()
