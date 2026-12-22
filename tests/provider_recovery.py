"""Start a disposable workbench with malformed provider settings and repair in place."""
from pathlib import Path
import json, os, subprocess, sys, tempfile, threading
from urllib.error import HTTPError
from share_profiles import ROOT, profile, request
from platform_instance import Server


def browser(url,connected=False):
    from playwright.sync_api import sync_playwright, expect
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        page=app.new_page()
        page.goto(url+"/#/workspace/data")
        if connected:
            page.get_by_text("仍可在此管理和测试连接。",exact=False).wait_for()
            page.get_by_role("button",name="权限检查 · 连接已启用").click()
            dialog=page.get_by_role("dialog")
            expect(dialog).to_contain_text("Bot 无法调用第三方服务")
            dialog.get_by_role("button",name="测试连接").click()
            expect(dialog).to_contain_text("本次发现 1 个工具",timeout=12000)
            expect(dialog).to_contain_text("尚未验证订阅")
            dialog.get_by_role("button",name="关闭",exact=True).click()
            assert "private-test-marker" not in page.locator("body").inner_text()
            app.close()
            print("Chromium: connection discovery remains separate from Bot permission")
            return
        expect(page.get_by_text("无法读取第三方连接",exact=False)).to_be_visible()
        expect(page.get_by_role("button",name="接入 万得 Wind")).to_be_disabled()
        expect(page.get_by_role("button",name="试查 北京证券交易所")).to_be_enabled()
        assert "private-test-marker" not in page.locator("body").inner_text()
        print("Free probes enabled, third-party actions disabled in Chromium")
        app.close()


def run():
    with tempfile.TemporaryDirectory() as folder, Server(0,Path(folder)/"hub.db") as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        base=Path(folder).resolve()/"profile"
        try:
            with profile(base,endpoint):
                pass
            config=base/"user-data/secrets/mcp-connections.json"
            marker=b'{"private-test-marker":'
            config.write_bytes(marker)
            with profile(base,endpoint,resume_bots=set()) as url:
                path=url+"/api/settings/desk/data-market"
                data=request(path)
                assert "无法读取" in data["connectionProblem"] and not data["connections"]
                assert len(data["freeSources"])==36 and len(data["providers"])==32
                assert "private-test-marker" not in json.dumps(data)
                try:
                    request(path,dict(action="connect",provider="hithink-finance",key="test-key"))
                except HTTPError as err:
                    assert err.code==409 and b"private-test-marker" not in err.read()
                else:
                    raise AssertionError("connection update accepted")
                if python:=os.environ.get("CHIVES_TEST_BROWSER_PYTHON"):
                    subprocess.run([python,"-B",__file__,"browser",url],check=True,timeout=40)
                assert config.read_bytes()==marker
                config.write_text("[]",encoding="utf8")
                assert "connectionProblem" not in request(path)
                provider=base/"provider.py"
                provider.write_text("""from mcp.server.fastmcp import FastMCP
server=FastMCP("fixture")
@server.tool()
def query()->str:
    return "sample"
server.run()
""",encoding="utf8")
                config.write_text(json.dumps([dict(id="ext_0123456789abcdef",name="权限检查",
                    enabled=True,revision="1",source="custom",tools=["query"],
                    spec=dict(command=sys.executable,args=[str(provider)],env={"FAKE_KEY":"private-test-marker"}))]),encoding="utf8")
                from urllib.request import Request
                from share_profiles import local
                def permission(enabled):
                    with local.open(Request(url+"/api/settings/desk/prefs",
                        data=json.dumps(dict(thirdPartyMcp=enabled)).encode(),method="PATCH",
                        headers={"Content-Type":"application/json","X-Chives-Kernel-Manager":"local"}),timeout=15) as response:
                        assert json.load(response)["thirdPartyMcp"] is enabled
                    state=request(path)
                    assert state["thirdPartyMcp"] is enabled and state["connections"][0]["enabled"]
                    assert "private-test-marker" not in str(state)
                    caps=request(url+"/api/settings/desk/capabilities")
                    assert bool(caps["connections"][0]["bots"]) is enabled
                permission(False)
                if python:
                    subprocess.run([python,"-B",__file__,"browser",url,"connected"],check=True,timeout=50)
                permission(True)
                print("Restart, original bytes, sanitized 409 and repair without restart verified")
        finally:
            hub.shutdown()
            thread.join()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:2]==["browser"]:
        browser(sys.argv[2],sys.argv[3:]==["connected"])
    else:
        run()
