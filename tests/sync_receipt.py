"""Lose the first acknowledgement and observe the UI through the regular 30s retry."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading
import uuid
from share_profiles import ROOT, profile, request
from platform_instance import Server
from hub.server import check


def browser(url, flag):
    from playwright.sync_api import sync_playwright, expect
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        page=app.new_page(viewport={"width":390,"height":844})
        writes=[]
        page.on("request",lambda r:writes.append(r.url) if "/market/" in r.url and r.method!="GET" else None)
        page.goto(url+"/#/settings?tab=models")
        expect(page.get_by_text("HTTP 503",exact=False)).to_be_visible(timeout=12000)
        expect(page.get_by_text("有 1 条记录等待上传。",exact=True)).to_be_visible()
        expect(page.get_by_text("服务端已确认 0 / 1",exact=False)).to_be_visible()
        limit=page.get_by_label("每日上限").first
        limit.fill("17")
        flag.touch()
        receipt=page.get_by_text("服务端已确认 1 / 1",exact=False)
        expect(receipt).to_be_visible(timeout=55000)
        expect(page.get_by_text("HTTP 503",exact=False)).to_have_count(0)
        expect(limit).to_have_value("17")
        assert not writes
        receipt.scroll_into_view_if_needed()
        if target:=os.environ.get("CHIVES_TEST_RECEIPT_SCREEN"):
            page.screenshot(path=target)
        app.close()


def run():
    with tempfile.TemporaryDirectory() as folder, Server(0,Path(folder)/"hub.db") as hub:
        base=Path(folder).resolve()
        flag=base/"resume"
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        write=hub.market.write
        acknowledgements=[]
        def interrupt(route,auth,data):
            result=write(route,auth,data)
            if route=="/v1/events":
                acknowledgements.append(result)
                if not flag.exists():
                    check(False,"unavailable",503)
            return result
        hub.market.write=interrupt
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            with profile(base/"test",endpoint) as url:
                js="import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
                pkg=json.loads(subprocess.check_output(["node","--import","tsx","--input-type=module","-e",js],cwd=ROOT/"apps/server"))
                pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
                request(url+"/api/settings/desk/fund-bot-install",dict(requestId=str(uuid.uuid4()),package=pkg))
                market=url+"/api/chivesmcp/market/"
                assert request(market+"sync",{})["pending"]==1
                subprocess.run([os.environ["CHIVES_TEST_BROWSER_PYTHON"],"-B",__file__,"browser",url,str(flag)],check=True,timeout=90)
                status=request(market+"status")
                assert status["pending"]==0 and not status["problem"]
                assert request(endpoint+"/v1/bots")["cursor"]==1
                assert len(acknowledgements)>=2 and not acknowledgements[0]["duplicate"]
                assert all(a["duplicate"] and a["cursor"]==1 for a in acknowledgements[1:])
                print("One committed event, automatic duplicate acknowledgement, draft preserved, no browser writes")
        finally:
            hub.shutdown()
            thread.join()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:2]==["browser"]:
        browser(sys.argv[2],Path(sys.argv[3]))
    else:
        run()
