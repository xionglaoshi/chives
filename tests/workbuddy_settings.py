"""Check the WorkBuddy settings pane with a disposable user profile."""
import json
import os
from pathlib import Path
import site
import subprocess
import sys
import tempfile
import threading
from unittest.mock import patch


def browser(url):
    from playwright.sync_api import sync_playwright,expect
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=app.new_page(viewport={"width":390,"height":844})
        route=url+"/api/chivesmcp/workbuddy-registration"
        for headers in [{},{"X-Chives-Connector":"local","X-Forwarded-For":"127.0.0.1"}]:
            assert page.request.get(route,headers=headers).status==403
        page.goto(url+"/#/settings?tab=models")
        page.get_by_text("让 WorkBuddy 定时接收任务",exact=True).click()
        expect(page.get_by_text("覆盖收盘后的选股和补算时段",exact=False)).to_be_visible()
        expect(page.get_by_text("盘前决策最多 25 秒",exact=False)).to_be_visible()
        page.goto(url+"/#/settings?tab=help")
        page.get_by_text("查看本机 MCP 配置",exact=True).click()
        button=page.get_by_role("button",name="检查 WorkBuddy 用户登记")
        def probe(status,label):
            with page.expect_response(route) as info:
                button.click()
            assert info.value.json()=={"status":status}
            expect(page.get_by_text(label,exact=False)).to_be_visible()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        path=Path.home()/".workbuddy/mcp.json"
        assert Path.home()==Path(os.environ["CHIVESMCP_HOME"]).parent
        probe("missing","未发现用户级登记")
        assert not path.exists()
        def register(*extra):
            subprocess.run([os.environ["TEST_PYTHON"],"-B","install.py","register","--agent","workbuddy",*extra],check=True)
        register()
        probe("query_owned","本安装器已登记仅查询")
        upgrade=page.locator("pre").filter(has_text="--update-owned")
        expect(upgrade).to_be_visible()
        page.get_by_label("仅查询",exact=True).check()
        expect(upgrade).to_have_count(0)
        page.get_by_label("仅查询",exact=True).uncheck()
        register("--update-owned","--assist","workbuddy")
        probe("assist_owned","本安装器已允许接单")
        expect(upgrade).to_have_count(0)
        page.get_by_label("仅查询",exact=True).check()
        expect(upgrade).to_be_visible()
        assert "--assist" not in upgrade.inner_text()
        register("--update-owned")
        probe("query_owned","本安装器已登记仅查询")
        expect(upgrade).to_have_count(0)
        path.write_text('{"other":true}',encoding="utf8")
        probe("unreadable","无法核对用户配置")
        body=json.dumps({"mcpServers":{"chivesmcp":{"command":"private-marker"}}})
        path.write_text(body,encoding="utf8")
        probe("different","已有不同配置，请在 WorkBuddy")
        assert path.read_text(encoding="utf8")==body and "private-marker" not in page.content()
        app.close()


def run():
    from share_profiles import ROOT,profile
    from platform_instance import Server
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/"hub.sqlite") as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        home=Path(tmp).resolve()
        base=home/"trial"
        try:
            with patch.dict(os.environ,HOME=str(home),USERPROFILE=str(home),PYTHONUSERBASE=site.getuserbase()):
                with profile(base,f"http://127.0.0.1:{hub.server_port}",agent="workbuddy") as url:
                    env=dict(os.environ,CHIVESMCP_HOME=str(base),TEST_PYTHON=sys.executable)
                    subprocess.run([os.environ.get("CHIVES_TEST_BROWSER_PYTHON",sys.executable),"-B",__file__,url],
                                   check=True,timeout=95,cwd=ROOT,env=env)
        finally:
            hub.shutdown()
            worker.join()


if __name__=="__main__":
    if not __debug__:raise SystemExit("Run without -O")
    if len(sys.argv)==1:run()
    else:browser(sys.argv[1])
