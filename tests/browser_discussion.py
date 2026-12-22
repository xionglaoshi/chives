from share_profiles import *
from platform_instance import Server
from start import resolve_node
browser_test="""
from playwright.sync_api import sync_playwright
import os,sys
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('CHIVES_TEST_BROWSER') or None)
 def visit(url,width):
    page=browser.new_page(viewport={'width':width,'height':844})
    page.set_default_timeout(9000)
    page.goto(url+'/#/bots/market')
    try: page.locator('.pm-card').filter(has_text='逐浪者').click(timeout=16000)
    except Exception:
        print(page.locator('body').inner_text()[:700])
        raise
    page.on('pageerror',lambda error:print('browser error',error))
    try: page.locator('.pm-discussion summary').click()
    except Exception:
        print(page.locator('body').inner_text()[:700])
        raise
    row=page.get_by_role('region',name='怎样控制回撤？')
    row.wait_for()
    return page,row
 guest,q=visit(sys.argv[2],390)
 for _ in range(2):
    with guest.expect_response(lambda r:'market/discussion' in r.url and r.request.method=='POST') as r:
        q.get_by_text('我也想问').click()
    assert r.value.ok and r.value.json()['topics']['risk']['requests']==1
 owner,a=visit(sys.argv[1],1366)
 assert '1 人提问' in a.inner_text()
 a.get_by_text('计划补充说明').click()
 owner.get_by_text('作者回应已公开。').wait_for()
 guest.get_by_text('刷新问答').click()
 q.get_by_text('计划补充说明',exact=False).first.wait_for()
 assert '计划补充说明' in q.inner_text()
 assert guest.evaluate('document.documentElement.scrollWidth<=innerWidth')
 if os.environ.get('CHIVES_DISCUSSION_SCREEN'):
    guest.locator('.pm-discussion').screenshot(path=os.environ['CHIVES_DISCUSSION_SCREEN'])
 q.get_by_text('撤回我的提问').click()
 guest.get_by_text('已撤回本人操作。').wait_for()
 assert '0 人提问' in q.inner_text()
 a.get_by_text('撤回回应').click()
 owner.get_by_text('已撤回本人操作。').wait_for()
 browser.close()
"""
if sys.argv[1:]==['--validation']:
 assert os.environ.get('CHIVESMCP_VALIDATION_TOKEN')
elif sys.argv[1:]:
 raise SystemExit('Expected no arguments or --validation')
with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'hub.db') as hub:
 endpoint=validation if sys.argv[1:] else 'http://127.0.0.1:'+str(hub.server_port)
 t=threading.Thread(target=hub.serve_forever,daemon=True)
 t.start()
 base=Path(tmp).resolve()/'author'
 assert base.resolve()==base and not base.exists()
 with profile(base,endpoint,agent='mcp') as url,profile(Path(tmp).resolve()/'other',endpoint) as b:
    js="""import {trendPackage} from './src/components/trendPackage.ts';console.log(JSON.stringify(trendPackage('逐浪者',17,8,26,'abc12345')))"""
    pkg=json.loads(subprocess.check_output([resolve_node(),"--input-type=module","-e",js],cwd=ROOT/"apps/web"))
    pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
    strategy=pkg['strategy']
    rule=strategy.pop('mechanical')
    strategy['composite']=dict(version='v1',components=[dict(id='fast',label='日线突破',weight=60,cadence='daily',rule=rule),dict(id='slow',label='周线确认',weight=40,cadence='weekly',rule=rule)],buy=dict(mode='weighted',points=70,matches=2),sell=dict(mode='any'),veto=['fast'],maxHoldingSessions=26)
    desk=url+"/api/settings/desk/"
    bot=request(desk+"fund-bot-install",dict(requestId=str(uuid.uuid4()),package=pkg))["id"]
    end=endpoint
    uid=request(url+'/api/chivesmcp/market/status')['uid']
    def wait(user,key):
        for i in range(70):
            if any(x['uid']==user and x['bot']==key for x in request(end+'/v1/bots')['bots']):
                return request(end+'/v1/bots/'+user+'/'+key)
            time.sleep(.4)
        raise RuntimeError
    orig=wait(uid,bot)
    assert '5000 万元' in orig['package']['guide'] and '前 17 根有效日线' in orig['package']['guide']
    subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-c',browser_test,url,b],check=True,env={k:v for k,v in os.environ.items() if k!='CHIVESMCP_VALIDATION_TOKEN'})
    assert wait(uid,bot)==orig
    print('Two identities, one vote, owner response, withdrawals and unchanged ledger verified.')
 hub.shutdown()
