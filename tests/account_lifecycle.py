"""Verify local account controls without publishing to the public hub."""
import json,os,re,subprocess,sys,tempfile,threading,time,uuid
from pathlib import Path

def browser(url,bot,phase):
    from playwright.sync_api import sync_playwright,expect
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=app.new_page(viewport={'width':390 if phase=='restore' else 1360,'height':850})
        page.set_default_timeout(12000)
        page.on('dialog',lambda dialog:dialog.accept())
        page.goto(url+'/#/'+('bot/'+bot if phase=='restore' else 'bots/market'))
        expect(page).to_have_url(url+'/#/bots/market')
        if phase=='restore':
            page.locator('.pm-card').filter(has_text='模拟盘已归档').click()
            expect(page.get_by_text('进入我的工作台',exact=True)).to_have_count(0)
            page.get_by_role('link',name='查看归档账户').wait_for()
            page.get_by_role('button',name='上报记录',exact=True).click()
            summaries=page.locator('.pm-history > details > summary')
            for i,label in enumerate(['模拟盘已归档','模拟盘运行中','模拟盘已暂停','模拟盘运行中']):
                expect(summaries.nth(i)).to_contain_text(label)
            page.get_by_role('button',name=re.compile('返回市场')).click()
        panel=page.locator('.pm-local')
        panel.locator('summary').click()
        link=panel.get_by_role('link').filter(has_text=bot)
        expect(link).to_contain_text('查看归档账户' if phase=='restore' else '管理模拟账户')
        link.click()
        def change(name,status):
            with page.expect_response(lambda r:r.request.method=='PUT' and r.url.endswith('/funds/'+bot)) as response:
                page.get_by_role('button',name=name,exact=True).click()
            assert response.value.ok and response.value.json()['status']==status
            for _ in range(50):
                listing=page.request.get(url+'/api/chivesmcp/market/bots?refresh=1').json()
                if len(listing['bots'])==1 and listing['bots'][0]['status']==status:break
                time.sleep(.1)
            else:raise AssertionError('account change missing from hub '+status)
            print(name,status,flush=True)
        if phase=='archive':
            change('暂停运行','paused')
            change('恢复运行','running')
            change('归档','archived')
            page.get_by_role('button',name='恢复账户').wait_for()
        else:
            change('恢复账户','running')
            expect(page).to_have_url(url+'/#/bot/'+bot)
        page.goto(url+'/#/bots')
        expect(page.locator('.pm-card')).to_contain_text('全市场尚未集齐连续六个交易日')
        page.get_by_text('公开战报与 Bot 对比',exact=True).click()
        expect(page.locator('.pm-report table')).to_contain_text('全市场尚未集齐连续六个交易日')
        expect(page.locator('.pm-report pre')).to_contain_text('全市场尚未集齐连续六个交易日')
        app.close()

def run():
    from share_profiles import ROOT,profile,request
    sys.path.insert(0,str(ROOT))
    from hub.server import Server
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'qa.sqlite') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        endpoint='http://127.0.0.1:'+str(hub.server_port)
        base=Path(tmp).resolve()/'trial'
        try:
            expected=None
            for phase in ('archive','restore'):
                with profile(base,endpoint,resume_bots=expected) as url:
                    desk=url+'/api/settings/desk/'
                    if expected is None:
                        js="import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
                        pkg=json.loads(subprocess.check_output(['node','--import','tsx','--input-type=module','-e',js],cwd=ROOT/'apps/server'))
                        pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
                        bot=request(desk+'fund-bot-install',dict(requestId=str(uuid.uuid4()),package=pkg))['id']
                        uid=request(url+'/api/chivesmcp/market/status')['uid']
                        expected={(uid,bot)}
                        for _ in range(100):
                            if request(endpoint+'/v1/bots')['bots']:break
                            time.sleep(.3)
                        original=request(desk+'funds/'+bot)
                    def check(status):
                        report=request(desk+'funds/'+bot)
                        assert report['status']==status
                        for key in ('id','created','version','initial','last','trades','curve'):
                            assert report[key]==original[key],key
                        assert [(b['id'],b['hired']) for b in request(url+'/api/bots') if b['id']==bot]==[(bot,status!='archived')]
                        assert [(b['uid'],b['bot']) for b in request(endpoint+'/v1/bots')['bots']]==[(uid,bot)]
                    check('running' if phase=='archive' else 'archived')
                    subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,url,bot,phase],
                                   cwd=ROOT,check=True,timeout=100)
                    check('archived' if phase=='archive' else 'running')
                    records=request(endpoint+'/v1/bots/'+uid+'/'+bot+'/history')['items']
                    states=[row['status'] for row in reversed(records)]
                    assert states==['running','paused','running','archived']+(['running'] if phase=='restore' else []),states
                    print('anonymous history',states,flush=True)
        finally:
            hub.shutdown()
            worker.join()

if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if len(sys.argv)==1:run()
    else:browser(*sys.argv[1:])
