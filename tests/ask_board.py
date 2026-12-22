"""One opt-in host call with synthetic board records in a disposable instance."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import threading
from share_profiles import profile, request


def browser(url,marker):
    from playwright.sync_api import sync_playwright
    assert re.fullmatch(r"http://127\.0\.0\.1:\d+",url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        try:
            page=app.new_page(viewport={"width":390,"height":844})
            page.set_default_timeout(15000)
            page.goto(url+"/#/workspace/trends")
            panel=page.locator(".hs-panel").filter(has_text="新晋热点榜")
            panel.get_by_text("数据日期：2026-12-04 · 沿用上期").wait_for()
            panel.get_by_text("入榜依据").click()
            panel.get_by_text("本地采集：2026-12-04T16:11:12+08:00").wait_for()
            with page.expect_response(lambda r:r.url.endswith("/bots/advisor/uploads")) as upload:
                panel.get_by_role("button",name="问AI").click()
            assert upload.value.ok
            box=page.get_by_role("textbox",name="给 Bot 发消息")
            assert box.input_value()
            page.get_by_label("待发送附件").wait_for()
            box.fill("这是隔离测试。仅使用 read_local_document 读取本次附件。逐字返回记录编号、首行股票代码、数据日期、本地采集时间、沿用状态和数据来源网址。不要调用其他工具，不分析行情。")
            page.get_by_role("button",name="发送",exact=True).click()
            answer=page.locator(".timeline__bot-message").first
            answer.wait_for(timeout=150000)
            text=answer.inner_text()
            for item in (marker,"600519.SH","2026-12-04","16:11:12","沿用上期","guba.eastmoney.com"):
                assert item in text,(item,text[:400])
            assert "2026-12-07" not in text
            print("390px board to Codex: marker, security, date, original time, retention and source verified")
        finally:
            app.close()


def run():
    from platform_instance import Server
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/"hub.sqlite") as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        try:
            base=Path(tmp).resolve()/"viewer"
            with profile(base,endpoint,agent="codex") as url:
                folder=base/"user-data/user/opportunity-board-data"
                folder.mkdir(parents=True,exist_ok=True)
                marker=secrets.token_hex(8)
                for key,day in (("emerging","2026-12-04"),("in","2026-12-07")):
                    row=dict(code="600519.SH",name="测试股票",metric="1",r5=1,url="")
                    data=dict(id=key,publishedAt=day+"T16:11:12+08:00",
                              board=dict(asOf=day,note="记录编号 "+marker,rows=[row]))
                    (folder/(key+".json")).write_text(json.dumps(data),encoding="utf8")
                (folder/"refresh.json").write_text(json.dumps(dict(state="partial",missing=["emerging"])),encoding="utf8")
                subprocess.run([os.environ.get("CHIVES_TEST_BROWSER_PYTHON",sys.executable),"-B",
                                __file__,"browser",url,marker],check=True,timeout=195)
                assert request(endpoint+"/v1/health")["cursor"]==0
        finally:
            hub.shutdown()
            thread.join()


if __name__=="__main__":
    if not __debug__:raise SystemExit("Run without -O")
    if sys.argv[1:]==["--live"]:run()
    elif sys.argv[1:2]==["browser"]:browser(*sys.argv[2:])
    else:raise SystemExit("Use --live for one Codex request")
