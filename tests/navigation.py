"""Drive local routes and return links on an isolated workbench without a model."""
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading

def browser(url):
    from playwright.sync_api import sync_playwright,expect
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    pages={'workspace/meeting':'Chives 会议室','workspace/market':'Bot消息',
           'workspace/holdings':'用户持仓','workspace/watchlist':'自选股','workspace/trends':'机会榜单',
           'workspace/surge':'主升浪策略选股','workspace/data':'数据接入','workspace/portrait':'用户画像',
           'bots':'AI 大逃杀','bots/market':'Bot 市场','workspace/strategies':'Bot 市场',
           'bot/advisor/profile':'总顾问','settings?tab=models':'宿主连接'}
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        for width in (1360,390):
            page=app.new_page(viewport=dict(width=width,height=844))
            errors=[]
            page.on('pageerror',lambda exc:errors.append(str(exc)))
            page.set_default_timeout(12000)
            main=page.locator('main')
            for path,title in pages.items():
                page.goto(url+'/#/'+path)
                if path=='workspace/meeting':
                    main.get_by_role('button',name='会议工具',exact=True).wait_for()
                    continue
                main.locator('h1:visible,h2:visible,h3:visible').filter(has_text=re.compile('^'+re.escape(title)+'$')).first.wait_for()
            page.goto(url+'/#/settings')
            if width<600:
                page.get_by_role('button',name='设置目录',exact=True).click()
            page.get_by_role('link',name=re.compile('返回工作台')).first.click()
            expect(page).to_have_url(url+'/#/bot/advisor')
            page.get_by_role('textbox',name='给 Bot 发消息').wait_for()
            for key in ('Control+k','Meta+k','/'):
                page.locator('body').evaluate('e=>document.activeElement.blur()')
                page.keyboard.press(key)
                field=page.get_by_label('搜索会话、设置、帮助和命令',exact=True)
                field.wait_for()
                page.keyboard.press('Escape')
                field.wait_for(state='hidden')
            for view in ('data','tools'):
                page.goto(url+'/#/bot/advisor/profile?view='+view)
                main.get_by_role('link',name=re.compile('返回 Bot 市场')).click()
                expect(page).to_have_url(url+'/#/bots/market')
                main.get_by_role('heading',name='Bot 市场',exact=True).wait_for()
                expect(main.get_by_role('heading',name='AI 大逃杀',exact=True)).to_have_count(0)
            assert not errors,errors
            page.close()
            print(width,len(pages),'routes, settings, 3 search keys, 2 returns verified',flush=True)
        app.close()

def run():
    from share_profiles import profile,ROOT
    sys.path.insert(0,str(ROOT))
    from hub.server import Server
    with tempfile.TemporaryDirectory() as tmp, Server(0,Path(tmp)/'test.sqlite') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        try:
            with profile(Path(tmp)/'trial',f'http://127.0.0.1:{hub.server_port}') as url:
                subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,url],
                               cwd=ROOT,check=True,timeout=180)
        finally:
            hub.shutdown()
            worker.join()

if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if len(sys.argv)==1:run()
    else:browser(sys.argv[1])
