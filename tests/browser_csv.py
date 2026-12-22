"""Optional Playwright probe. Run only against a disposable local workbench."""
import csv
import io
import os
import re
import sys
from playwright.sync_api import sync_playwright


def settings_navigation(page,url):
    page.goto(url+"/#/settings?tab=appearance")
    switch=page.locator('select:has(option[value="en-US"])')
    switch.wait_for()
    if switch.input_value()!="zh-CN":
        switch.select_option("zh-CN")
        page.locator(".desk-nav-item").filter(has_text="用户资料").wait_for()
    keys=[]
    for locale,first in (("zh-CN","用户资料"),("en-US","Profile")):
        if locale=="en-US":
            page.goto(url+"/#/settings?tab=appearance")
            switch.select_option(locale)
        tabs=page.locator(".desk-nav-item")
        tabs.filter(has_text=first).first.wait_for()
        titles=tabs.all_inner_texts()
        assert len(titles)==len(set(titles))==18
        current=[]
        for index,title in enumerate(titles):
            assert title and (locale!="en-US" or title.isascii())
            tabs.nth(index).click()
            page.locator(".desk-page .desk-header h2").filter(has_text=title).first.wait_for()
            current.append(page.url.split("tab=")[-1])
        assert len(set(current))==18 and (not keys or keys==current)
        keys=current
    page.reload()
    page.locator(".desk-nav-item").filter(has_text="Bot management").wait_for()
    page.goto(url+"/#/settings?tab=appearance")
    switch.select_option("zh-CN")
    page.locator(".desk-nav-item").filter(has_text="Bot 管理").wait_for()
    print("Settings verified: 18 Chinese and English routes, reload and switch back")
    page.goto(url+"/#/settings?tab=strategies")
    page.locator(".bm-grid").wait_for(state="attached")
    assert not page.get_by_text("策略详解",exact=True).count()
    page.locator("a.bm-main").click()
    page.locator(".bm-pool summary").first.click()
    assert page.locator('.bm-pool input[type=checkbox]').count()==20
    page.goto(url+"/#/workspace/surge")
    page.get_by_text("主升浪策略选股",exact=True).wait_for()
    assert page.url.endswith("#/workspace/surge")
    page.get_by_text("推荐回顾",exact=True).first.click()
    page.get_by_text("近30期",exact=True).first.wait_for()
    print("Strategy library verified: 20 workshop choices and standalone wave review")


def rotate_http(page,url):
    status=page.request.get(url+"/api/chivesmcp/market/status").json()
    assert status["endpoint"].startswith("http://127.0.0.1:")
    assert not page.request.get(url+"/api/chivesmcp/agents").json()["httpEnabled"]
    def open_panel(tab):
        tab.goto(url+"/#/settings?tab=help")
        tab.locator("summary").filter(has_text="本机 HTTP 连接器").click()
    open_panel(page)
    page.get_by_text("生成仅查询密钥",exact=True).click()
    copy=page.get_by_text("复制请求头值",exact=True)
    copy.wait_for()
    other=page.context.new_page()
    try:
        open_panel(other)
        other.get_by_text("重置为仅查询密钥",exact=True).click()
        other.get_by_text("复制请求头值",exact=True).wait_for()
        page.bring_to_front()
        copy.wait_for(state="detached",timeout=9000)
        page.get_by_text("撤销 HTTP 连接",exact=True).click()
        page.get_by_text("生成仅查询密钥",exact=True).wait_for()
        other.bring_to_front()
        other.get_by_text("复制请求头值",exact=True).wait_for(state="detached",timeout=9000)
        other.get_by_text("生成仅查询密钥",exact=True).wait_for()
        print("HTTP rotation verified: same permission reset and cross-tab revoke")
    finally:
        other.close()


def report_pdf(browser,url):
    from pypdf import PdfReader
    page=browser.new_page(viewport={"width":1366,"height":830})
    page.set_default_timeout(10000)
    stamp='2026-12-18T08:00:00.000Z'
    doc=dict(id='demo158',botId='advisor',taskId='task158',kind='markdown',path='reports/表格验收.md',createdAt=stamp,size=3900)
    task=dict(id='task158',botId='advisor',title='PRIVATE158',status='done',startedAt=stamp,endedAt=stamp,parentTaskId=None,depth=0,delegated=False,brief=None,harnessSessionId=None)
    msg=dict(id='m158',taskId='task158',botId='advisor',role='bot',kind='deliverable',content='PRIVATE158',meta=dict(deliverableIds=['demo158'],deliverables=[doc],overflow=0,delegated=False),createdAt=stamp,seq=2)
    md='# 研究表格验收\n\n| 指标 | 数值 |\n|---|---:|\n'+''.join(f'| ITEM{i:03} | {i}.12 |\n' for i in range(100))+'\n数据来源 [样本来源](https://example.org/source158)'
    page.route('**/api/bots/advisor/timeline*',lambda r:r.fulfill(json=dict(messages=[dict(msg,id='m157',role='user',kind='text',meta=None,seq=1),msg],tasks=[task],toolEvents=[],hasMore=False,nextBeforeSeq=None)))
    page.route('**/api/deliverables/demo158/content*',lambda r:r.fulfill(body=md,content_type='text/plain;charset=utf-8'))
    page.goto(url+'/#/bot/advisor')
    page.get_by_role('button',name='表格验收.md').first.click()
    page.get_by_text('打印 / 导出 PDF',exact=True).wait_for()
    assert 'PRIVATE158' in page.locator('body').inner_text()
    for width in (1366,390):
        page.set_viewport_size(dict(width=width,height=844))
        data=page.pdf(format='A4',margin={k:'15mm' for k in ['top','bottom','left','right']})
        report=PdfReader(io.BytesIO(data))
        text=''.join(p.extract_text() for p in report.pages)
        assert len(report.pages)>1 and 'PRIVATE158' not in text
        assert 'https://example.org/source158' in text
        assert re.findall(r'ITEM[0-9]{3}',text)==[f'ITEM{i:03}' for i in range(100)]
        assert all(f'{i}.12' in text for i in range(100))
    page.close()
    print('PDF: 100 ordered rows, source URL and conversation exclusion verified at two widths')


def verify(url):
    if not __debug__ or not re.fullmatch(r"http://127[.]0[.]0[.]1:[0-9]+",url):
        raise SystemExit("Expected a disposable loopback workbench with assertions enabled")
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        try:
            page=browser.new_context().new_page()
            page.set_default_timeout(15000)
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.goto(url+"/#/settings?tab=history")
            page.get_by_text("只关注股票",exact=True).click()

            def download(name):
                with page.expect_download() as event:
                    page.get_by_text("导出当前列表",exact=True).first.click()
                file=event.value
                assert file.suggested_filename==name+".csv"
                content=file.path().read_bytes()
                assert content.startswith(b"\xef\xbb\xbf")
                rows=list(csv.reader(io.StringIO(content.decode("utf-8-sig"))))
                assert all(len(row)==5 for row in rows)
                return rows

            rows=download("关注股票")
            assert rows[0]==["代码","名称","加入日期","来源","备注"]
            assert len(rows)==3 and {row[0] for row in rows[1:]}=={"600519.SH","000001.SZ"}
            page.locator(".ud-switch").get_by_text("持仓",exact=True).click()
            with page.expect_download() as event:
                page.get_by_text("导出当前列表",exact=True).first.click()
            file=event.value
            assert file.suggested_filename=="账户持仓.csv"
            positions=list(csv.reader(io.StringIO(file.path().read_bytes().decode("utf-8-sig"))))
            assert positions==[["代码","名称","数量","成本价","权重","快照日期"],
                               ["600000.SH","私人持仓样例","731","7.12","15","2026-12-01"]]
            page.locator(".ud-switch").get_by_text("成交",exact=True).click()
            page.get_by_label("筛选账户").fill("private87")
            page.get_by_label("结束日期").fill("2026-12-01")
            page.get_by_text("32 条 · 第 1 页",exact=True).wait_for()
            page.locator(".ud-tools").get_by_text("下一页",exact=True).click()
            page.get_by_text("32 条 · 第 2 页",exact=True).wait_for()
            with page.expect_download() as event:
                page.get_by_text("导出当前表 CSV",exact=True).click()
            file=event.value
            assert file.suggested_filename=="trades.csv"
            trades=list(csv.DictReader(io.StringIO(file.path().read_bytes().decode("utf-8-sig"))))
            assert len(trades)==32 and {int(t["id"]) for t in trades}==set(range(32))
            for t in trades:
                assert t["account"]=="private87" and t["executed_at"]=="2026-12-01"
                assert int(t["quantity"])==731+int(t["id"]) and t["price"]=="7.12"
            print("CSV verified: one holding and 32 filtered trades from the second page")
            page.get_by_text("返回全部内容",exact=True).click()
            page.get_by_text("项属性",exact=True).click()
            attrs=download("用户属性")
            assert len(attrs)>2 and len({r[0] for r in attrs[1:]})==len(attrs)-1
            page.get_by_label("搜索参数或卡片").fill("A01")
            filtered=download("用户属性")
            assert filtered==[attrs[0],next(r for r in attrs[1:] if r[0]=="A01")]
            if "--settings" in sys.argv[2:]:
                settings_navigation(page,url)
                rotate_http(page,url)
                report_pdf(browser,url)
            assert not errors
            print("CSV verified: two stocks,",len(attrs)-1,"attributes, one filtered attribute")
        finally:
            browser.close()


if __name__=="__main__":
    verify(sys.argv[1])
