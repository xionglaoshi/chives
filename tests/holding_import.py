"""Local private portfolio import using a temporary market and two service starts."""
from pathlib import Path
import os, subprocess, sys, tempfile, threading
from share_profiles import profile, request
from platform_instance import Server

path='/api/settings/desk/holdings'

def browser(url,stage):
    from playwright.sync_api import sync_playwright, expect
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        page=app.new_page(viewport={"width":390 if stage=='create' else 1366,"height":844})
        page.set_default_timeout(10000)
        page.goto(url+"/#/workspace/watchlist")
        def click(name):
            page.get_by_role("button",name=name,exact=True).click()
        def paste(data):
            click("批量导入")
            page.get_by_label("持仓数据").fill(data)
            click("预览持仓")
        if stage=='create':
            paste("600519,错误名称,100,1200")
            expect(page.locator('.holding-import [role=alert]')).to_contain_text("核对")
            click("取消")
            paste("证券代码\t证券简称\t数量\t成本价\n600519\t贵州茅台\t100\t1200.25\n000001\t平安银行\t200\t11.1")
            expect(page.get_by_text("待新增 2 只")).to_be_visible()
            assert not request(url+path)["positions"]
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            if dest:=os.environ.get("CHIVES_SCREEN"):
                page.screenshot(path=dest)
            click("确认新增")
            expect(page.get_by_text("已新增 2 只",exact=False)).to_be_visible()
            paste("600519.SH,贵州茅台,500,999")
            expect(page.get_by_text("跳过已有持仓 600519.SH")).to_be_visible()
            expect(page.get_by_role("button",name="确认新增")).to_be_disabled()
            click("取消")
        else:
            click("编辑 贵州茅台")
            page.locator('input[name=qty]').fill("300")
            click("保存持仓")
            expect(page.locator('input[name=qty]')).to_have_count(0)
            page.once('dialog',lambda dialog:dialog.accept())
            click("移除 平安银行")
            expect(page.get_by_role("button",name="移除 平安银行")).to_have_count(0)
        app.close()

def run():
    with tempfile.TemporaryDirectory() as folder, Server(0,Path(folder)/"hub.db") as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        base=Path(folder).resolve()/"profile"
        try:
            for stage in ('create','edit'):
                with profile(base,endpoint,resume_bots=None if stage=='create' else set()) as url:
                    subprocess.run([os.environ["CHIVES_TEST_BROWSER_PYTHON"],"-B",__file__,stage,url],check=True,timeout=65)
                    rows=request(url+path)["positions"]
                    assert len(rows)==(2 if stage=='create' else 1)
                    row=next(p for p in rows if p["code"]=="600519.SH")
                    assert row['cost_price']==1200.25 and row['qty']==(100 if stage=='create' else 300)
                    print(stage,"private positions verified")
        finally:
            hub.shutdown()
            thread.join()

if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if len(sys.argv)==3:
        browser(sys.argv[2],sys.argv[1])
    else:
        run()
