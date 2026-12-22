"""Measure the rendered market and rankings through a real isolated workbench."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

from share_profiles import ROOT, profile

def render(url):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv("CHIVES_TEST_BROWSER") or None)
        try:
            page=browser.new_page(viewport=dict(width=1366,height=830))
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_default_timeout(12000)
            market=page.locator('.public-market')
            cards=market.locator('.pm-card')
            def paint():
                page.evaluate('() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
            def measure(label,action,ready):
                start=time.perf_counter()
                action()
                ready.wait_for()
                cards.nth(99).wait_for()
                paint()
                assert cards.count()==100
                print(label,round((time.perf_counter()-start)*1000,1),'ms',flush=True)
            measure('initial market',lambda:page.goto(url+'/#/bots/market'),cards.nth(99))
            for width in (1366,390):
                page.set_viewport_size(dict(width=width,height=830))
                assert len(set(cards.locator('strong').all_text_contents()))==100
                assert all('成交 3000' in text for text in cards.all_text_contents())
                measure('rankings '+str(width),lambda:page.goto(url+'/#/bots'),
                        cards.filter(has_text='第 1 名').nth(99))
                assert all('+5.0000%' in text for text in cards.all_text_contents())
                measure('hits '+str(width),lambda:market.get_by_text('持仓命中涨停数',exact=True).first.click(),
                        cards.filter(has_text='1 只').nth(99))
                measure('return to market '+str(width),lambda:page.goto(url+'/#/bots/market'),
                        market.get_by_role('heading',name='Bot 市场',exact=True))
                cards.nth(99).wait_for()
                search=market.get_by_label('搜索 Bot',exact=True)
                if output:=os.environ.get("CHIVES_TEST_SCREENSHOTS"):
                    target=Path(output).resolve()/f"market-{width}.png"
                    assert target.parent.is_dir() and not target.exists()
                    page.screenshot(path=target)
                search.fill('样例选手073')
                cards.nth(1).wait_for(state='detached')
                assert cards.count()==1 and '样例选手073' in cards.first.inner_text()
                search.fill('')
                cards.nth(99).wait_for()
                assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
            assert not errors,errors
        finally:
            browser.close()


def run():
    from platform_instance import Server
    sys.path.insert(0,str(ROOT/'hub'))
    from test_hub import sample,digest
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'hub.db') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            endpoint=f'http://127.0.0.1:{hub.server_port}'
            with profile(Path(tmp)/'client',endpoint) as url:
                calls=[]
                read=hub.market.read
                def trace(path,*args,**kwargs):
                    calls.append(path)
                    return read(path,*args,**kwargs)
                hub.market.read=trace
                for i in range(100):
                    key,recovery,event=sample(i)
                    auth='Bearer '+key
                    hub.market.write('/v1/devices',auth,dict(uid=event['uid'],recoveryHash=digest(recovery)))
                    state=event['state']
                    state['name']=event['package']['name']=f'样例选手{i:03}'
                    state['trades']=[dict(state['trades'][0],shares=j+1) for j in range(3000)]
                    hub.market.write('/v1/events',auth,event)
                time.sleep(3.1)
                subprocess.run([os.getenv('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,'browser',url],
                               check=True,timeout=65)
                print('anonymous requests',calls)
                assert '/v1/rankings' in calls and '/v1/bots' in calls
                assert not any(path.startswith('/v1/bots/') for path in calls)
                assert calls.count('/v1/bots')==1 and calls.count('/v1/rankings')==1
        finally:
            hub.shutdown()
            thread.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if sys.argv[1:2]==['browser']:
        render(sys.argv[2])
    else:
        run()
