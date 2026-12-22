"""Opt-in browser test using a real Codex session and a disposable local profile."""
import os
import subprocess
import sys
import tempfile
import threading
from pathlib import Path


def browser(url,stage):
    import re
    from playwright.sync_api import sync_playwright,expect
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=app.new_context(viewport={'width':390,'height':844}).new_page()
        page.set_default_timeout(12000)
        page.goto(url+'/#/bot/advisor')
        box=page.get_by_role('textbox',name='给 Bot 发消息')
        send=page.get_by_role('button',name='发送',exact=True)
        answers=page.locator('.timeline__bot-message')
        result=answers.first.get_by_text(re.compile(r'1,?568\.88')).last
        if stage=='draft':
            marker='仅当前标签页保留的模拟草稿'
            page.get_by_text('WorkBuddy 尚未检查任务',exact=False).wait_for()
            box.fill(marker)
            page.reload()
            expect(box).to_have_value(marker)
            expect(send).to_be_disabled()
            second=page.context.new_page()
            second.goto(url+'/#/bot/advisor')
            second.get_by_text('WorkBuddy 尚未检查任务',exact=False).wait_for()
            expect(second.get_by_role('textbox',name='给 Bot 发消息')).to_have_value('')
            if page.get_by_text('切换到 Codex',exact=True).count():
                page.get_by_text('复制接收提示词',exact=True).click()
                page.get_by_text('每次最多等待 25 秒',exact=False).wait_for()
                page.get_by_text('切换到 Codex',exact=True).click()
                page.get_by_text('确认切换',exact=True).wait_for()
                for agent,name in [('trae','Trae'),('workbuddy','WorkBuddy')]:
                    reply=second.request.put(url+'/api/chivesmcp/agents',data={'agent':agent},
                        headers={'X-Chives-Kernel-Manager':'local'})
                    assert reply.ok and reply.json()['selected']==agent
                    page.bring_to_front()
                    page.get_by_text(name+' 尚未检查任务',exact=False).wait_for()
                    expect(page.get_by_text('确认切换',exact=True)).to_have_count(0)
                    expect(box).to_have_value(marker)
                    expect(send).to_be_disabled()
                print('Draft preserved across WorkBuddy -> Trae -> WorkBuddy, old confirmation dismissed')
            second.close()
            box.fill('')
            page.reload()
            page.get_by_text('WorkBuddy 尚未检查任务',exact=False).wait_for()
            expect(box).to_have_value('')
            app.close()
            return
        if stage=='ask':
            draft='请实际用 market_bars 查询 600519.SH 在 2025-04-01 至 2025-04-03 的三根不复权日线，按日期列出收盘价，保留两位小数。只查询，不创建 Bot。'
            page.get_by_text('WorkBuddy 尚未检查任务',exact=False).wait_for()
            box.fill(draft)
            expect(send).to_be_disabled()
            box.press('Enter')
            expect(box).to_have_value(draft)
            switch=page.get_by_role('button',name='切换到 Codex',exact=True)
            switch.click()
            page.locator('.host-choice').get_by_text('取消',exact=True).click()
            expect(box).to_have_value(draft)
            expect(send).to_be_disabled()
            switch.click()
            if directory:=os.environ.get('CHIVES_SWITCH_EVIDENCE'):
                page.screenshot(path=str(Path(directory)/'host-switch189.png'))
            with page.expect_response(lambda r:r.url.endswith('/chivesmcp/agents') and r.request.method=='PUT') as response:
                page.locator('.host-choice').get_by_text('确认切换',exact=True).click()
            assert response.value.ok and response.value.json()['selected']=='codex'
            expect(send).to_be_enabled(timeout=10000)
            expect(box).to_have_value(draft)
            send.click()
            result.wait_for(timeout=150000)
            answers.first.get_by_text(re.compile(r'1,?556\.02')).last.wait_for()
            answers.first.get_by_text(re.compile(r'1,?549\.02')).last.wait_for()
        else:
            result.wait_for()
            if directory:=os.environ.get('CHIVES_SWITCH_EVIDENCE'):
                page.screenshot(path=str(Path(directory)/'switch-reopen189.png'))
            box.fill('只根据上次回答，最后一个交易日的收盘比第一个交易日高多少元？仅回答差额，保留两位小数。')
            send.click()
            answers.nth(1).get_by_text(re.compile(r'12\.86')).last.wait_for(timeout=150000)
        expect(send).to_be_visible(timeout=30000)
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        if directory:=os.environ.get('CHIVES_SWITCH_EVIDENCE'):
            page.screenshot(path=str(Path(directory)/('switch-'+stage+'189.png')))
        app.close()


def run(draft_only=False):
    from platform_instance import Server
    from share_profiles import profile,request
    with tempfile.TemporaryDirectory() as folder,Server(0,Path(folder)/'hub.db') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        base=Path(folder).resolve()/'trial'
        try:
            for stage in (('draft',) if draft_only else ('ask','follow')):
                first=stage!='follow'
                with profile(base,endpoint,agent='workbuddy' if first else None,resume_bots=None if first else set()) as url:
                    status=request(url+'/api/chivesmcp/availability')
                    assert status['selected']==('workbuddy' if first else 'codex')
                    subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,stage,url],
                                   check=True,timeout=205)
                    assert request(url+'/api/chivesmcp/availability')['selected']==('workbuddy' if draft_only else 'codex')
                    assert not request(endpoint+'/v1/bots')['bots']
                    print(stage,'verified, no public bots',flush=True)
        finally:
            hub.shutdown()
            worker.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if sys.argv[1:]==['--live']:run()
    elif sys.argv[1:]==['--draft']:run(True)
    elif sys.argv[1:2] in (['ask'],['follow'],['draft']):browser(sys.argv[2],sys.argv[1])
    else:raise SystemExit('Use --live to run two Codex requests')
