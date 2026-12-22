"""Exercise native strategy display on a disposable hub, with no real orders or model calls."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from share_profiles import ROOT, profile


def read(name):
    return json.loads((ROOT/'config'/name).read_bytes())


definitions=read('fund-native-parameters.json')
catalog={row['id']:row for row in read('fund-strategies.json')}
periods={'daily':'每日','weekly':'每周最后一个交易日','monthly':'每月最后一个交易日','financial':'财务事件'}


def value(field,latest):
    default=field['default']
    if latest:
        return field['min'] if field['min']!=default else field['max']
    return default


def render(url):
    import hashlib
    from playwright.sync_api import expect
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        try:
            page=browser.new_page()
            page.set_default_timeout(9000)
            errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.on('request',lambda r:errors.append(r.url) if r.method=='POST' else None)
            page.goto(url+'/#/bots/market')
            for width in (1366,390):
                page.set_viewport_size(dict(width=width,height=844))
                checked=0
                for i,(key,fields) in enumerate(definitions.items()):
                    page.locator('.pm-card').filter(has_text='样本 '+key+' 号').click()
                    panel=page.locator('.pm-rule')
                    panel.wait_for()
                    assert panel.locator('h3').inner_text().endswith(' · '+key)
                    page.get_by_text('策略与版本',exact=True).click()
                    picker=page.locator('.pm-details select')
                    for latest in (True,False):
                        if not latest:
                            picker.select_option(hashlib.sha256(str(i).encode()).hexdigest())
                        expect(picker).to_be_enabled()
                        lines=[line.inner_text().split() for line in panel.locator('p').all()]
                        assert lines[0]==['运行周期',periods[catalog[key]['cadence']]],(key,lines)
                        for field in fields.values():
                            expected=value(field,latest)
                            assert expected==float(next(n for label,n in lines[1:] if label==field['label'])),(key,lines)
                            checked+=1
                        assert panel.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                        page.get_by_text('克隆此策略',exact=True).click()
                        limits=page.locator('.trade-fields')
                        assert limits.get_by_role('spinbutton').count()==3
                        assert limits.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                        assert not page.locator('form').filter(has=limits).evaluate('e=>e.checkValidity()')
                        assert [line.inner_text().split() for line in panel.locator('p').all()]==lines
                        page.get_by_text('取消',exact=True).click()
                    page.get_by_text('‹ 返回市场',exact=True).click()
                print(width,len(definitions),'executors',checked,'values')
            assert not errors,errors
        finally:
            browser.close()


def run():
    from platform_instance import Server
    sys.path.insert(0,str(ROOT/'hub'))
    from test_hub import sample,digest
    assert set(definitions)==set(catalog)
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'hub.db') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            with profile(Path(tmp)/'client',f'http://127.0.0.1:{hub.server_port}') as url:
                for i,(key,fields) in enumerate(definitions.items()):
                    token,recovery,event=sample(i)
                    auth='Bearer '+token
                    hub.market.write('/v1/devices',auth,dict(uid=event['uid'],recoveryHash=digest(recovery)))
                    pkg=event['package']
                    event['state']['name']=pkg['name']='样本 '+key+' 号'
                    pkg['strategy'].update(executor=key,cadence=catalog[key]['cadence'],
                        nativeParameters={k:v['default'] for k,v in fields.items()})
                    hub.market.write('/v1/events',auth,event)
                    event['seq']=2
                    event['state']['version']=digest('new-'+key)
                    pkg['strategy']['nativeParameters']={k:value(v,True) for k,v in fields.items()}
                    hub.market.write('/v1/events',auth,event)
                time.sleep(3.1)
                subprocess.run([os.getenv('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,'browser',url],
                               check=True,timeout=120)
        finally:
            hub.shutdown()
            thread.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if sys.argv[1:2]==['browser']:render(sys.argv[2])
    else:run()
