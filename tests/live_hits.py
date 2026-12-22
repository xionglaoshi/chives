"""Opt-in observation of actual limit prices against synthetic holdings, never a public write."""
from pathlib import Path
import json
import os
from datetime import datetime,timedelta,timezone
from share_profiles import profile,request
import subprocess
import sys
import tempfile
import threading

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from hub.server import Server

def inspect(url,hits):
    from playwright.sync_api import sync_playwright,expect
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        try:
            page=browser.new_page(viewport={"width":390,"height":844})
            page.goto(url+"/#/bots/market")
            page.locator(".pm-card").click(timeout=12000)
            page.get_by_role("button",name="涨停记录",exact=True).click()
            region=page.get_by_role("region",name="涨停记录")
            expect(region.locator("article")).to_have_count(len(hits))
            for hit in hits:
                local=datetime.fromisoformat(hit["at"].replace("Z","+00:00")).astimezone(timezone(timedelta(hours=8)))
                row=region.locator("article").filter(has_text=hit["code"])
                expect(row).to_contain_text(local.strftime("%Y-%m-%d %H:%M:%S"))
                expect(row).to_contain_text("此前持有 100 股")
            assert region.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
            print("Independent 390px reader verified",len(hits),"live observations")
        finally:
            browser.close()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:2]==["browser"]:
        inspect(sys.argv[2],json.loads(sys.argv[3]))
        raise SystemExit(0)
    if sys.argv[1:]!=["--observe"]:
        raise SystemExit("Use --observe during an A-share session with a running local data gateway")
    gateway=json.loads((ROOT/"runtime/instance.json").read_bytes())["gateway"]
    with tempfile.TemporaryDirectory() as tmp, Server(0,Path(tmp)/"market.sqlite") as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            endpoint=f"http://127.0.0.1:{hub.server_port}"
            with profile(Path(tmp).resolve()/"viewer",endpoint) as url:
                subprocess.run(["node","--import","tsx","--input-type=module","-e",
                    (ROOT/"tests/live-hits.mjs").read_text(encoding="utf8"),
                    tmp,str(gateway),str(hub.server_port)],cwd=ROOT/"apps/server",check=True,timeout=90)
                listing=request(endpoint+"/v1/bots")["bots"]
                assert len(listing)==1
                row=listing[0]
                assert request(url+"/api/chivesmcp/market/status")["uid"]!=row["uid"]
                hits=request(endpoint+"/v1/bots/"+row["uid"]+"/"+row["bot"])["state"]["hits"]
                assert hits
                request(url+"/api/chivesmcp/market/bots?refresh=1")
                if python:=os.environ.get("CHIVES_TEST_BROWSER_PYTHON"):
                    subprocess.run([python,"-B",__file__,"browser",url,json.dumps(hits)],check=True,timeout=50)
        except subprocess.CalledProcessError as exc:
            raise SystemExit(exc.returncode) from None
        finally:
            hub.shutdown()
            thread.join()
