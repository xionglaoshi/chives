"""Native packages from a synthetic market. Clone into a temporary user only."""
from share_profiles import ROOT, profile, request
from platform_instance import Server
from pathlib import Path
import os, json, subprocess, sys, tempfile, threading, time, uuid

sys.path.insert(0,str(ROOT/'hub'))
from test_hub import sample,digest

js="""
import {fundPackageSchema,fundPackageDigest} from './src/bots/fund-package.ts';
import {packageFixture} from './test/hub-fixture.ts';
import {nativeParameterDefinitions} from './src/strategies/fund-native-parameters.ts';
import {readFileSync} from 'node:fs';
const catalog=JSON.parse(readFileSync('../../config/fund-strategies.json','utf8'));
const {ruleCases, ...base}=packageFixture();
console.log(JSON.stringify(catalog.map(({id:executor,cadence},i)=>{
 const {mechanical,...metadata}=base.strategy;
 const nativeParameters=Object.fromEntries(Object.entries(nativeParameterDefinitions[executor]).map(([k,f])=>
   [k,f.default===f.min?f.max:f.min]));
 const name='复核'+String.fromCodePoint(0x4e00+i),id='native'+i+'_fund';
 const pkg=fundPackageSchema.parse({...base,id,name,strategy:{...metadata,id,botId:id,name,executor,cadence,nativeParameters}});
 return [pkg,fundPackageDigest(pkg)];
})));
"""

def propose(url,bot):
    from playwright.sync_api import sync_playwright
    import re
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url) and bot.startswith('native')
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        try:
            page=browser.new_page(viewport={'width':390,'height':844})
            page.set_default_timeout(12000)
            page.goto(url+'/#/bot/'+bot)
            page.get_by_role('button',name=re.compile('^查看.+的 Bot 详情$')).first.click()
            for label in ('修改人格或交易规则','编辑交易规则'):
                page.get_by_text(label,exact=True).first.click()
            panel=page.locator('.bot-info__native')
            score=panel.get_by_label('主升浪入场最低趋势评分')
            score.fill('101')
            assert not score.evaluate('e=>e.checkValidity()')
            score.fill('75')
            limits=page.locator('.trade-fields')
            assert limits.get_by_label('单票上限 %').input_value()=='10'
            limits.get_by_label('单票上限 %').fill('8')
            assert limits.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
            assert panel.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
            page.get_by_label('修改理由').fill('调整评分核验交易规则提案')
            with page.expect_response(lambda r:'fund-bot-revisions?' in r.url and r.request.method=='POST') as result:
                page.get_by_text('生成提案',exact=True).click()
            assert result.value.ok,result.value.text()[:180]
            draft=result.value.json()
            assert draft['package']['strategy']['nativeParameters']['minimumTrendScore']==75
            assert draft['package']['strategy']['execution']['maxSinglePct']==8
            print(draft['id'])
        finally:
            browser.close()


def run(browser=False):
    packages=json.loads(subprocess.check_output(['node','--import','tsx','--input-type=module','-e',js],cwd=ROOT/'apps/server'))
    with tempfile.TemporaryDirectory() as tmp, Server(0,Path(tmp)/'market.db') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        home=Path(tmp)/'client'
        try:
            requests=[]
            for i,(pkg,version) in enumerate(packages):
                key,recovery,event=sample(i)
                auth='Bearer '+key
                hub.market.write('/v1/devices',auth,dict(uid=event['uid'],recoveryHash=digest(recovery)))
                event.update(package=pkg,bot=pkg['id'])
                event['state'].update(name=pkg['name'],version=version)
                hub.market.write('/v1/events',auth,event)
                requests.append(dict(uid=event['uid'],bot=event['bot'],version=version,requestId=str(uuid.uuid4()),
                                     execution=dict(maxSinglePct=10,maxTotalPct=50,maxPositions=5)))
            # Exercise the actual preview and receipt routes without using a personal
            # host or a live market. Reopen the resulting accounts with start.py.
            (Path(tmp)/'cases.json').write_text(json.dumps(dict(endpoint=endpoint,requests=requests)),encoding='utf8')
            subprocess.run(['node','node_modules/vitest/vitest.mjs','run','test/fund-install.test.ts',
                            '-t','reviews native clones against the loopback market'],
                           cwd=ROOT/'apps/server',check=True,timeout=160,
                           env=dict(os.environ,CHIVES_TEST_CLONE_DIR=tmp,CALENDAR_PYTHON=sys.executable))
            result=json.loads((Path(tmp)/'result.json').read_bytes())
            viewer=result['uid']
            expected={bot:(pkg,{k:body[k] for k in ('uid','bot','version')})
                      for bot,(pkg,_),body in zip(result['ids'],packages,requests,strict=True)}
            execution=requests[0]['execution']
            assert len(expected)==len(packages)==20
            keys={(viewer,bot) for bot in expected}|{(p['uid'],p['bot']) for _,p in expected.values()}
            with profile(home,endpoint,resume_bots=keys) as url:
                assert request(url+'/api/chivesmcp/market/status')['uid']==viewer
                for _ in range(100):
                    rows=[x for x in request(endpoint+'/v1/bots')['bots'] if x['uid']==viewer]
                    if len(rows)==len(expected):break
                    time.sleep(.5)
                assert {x['bot'] for x in rows}==set(expected)
                accounts={}
                for bot,(pkg,parent) in expected.items():
                    data=request(endpoint+'/v1/bots/'+viewer+'/'+bot)
                    state=data['state']
                    assert state['parent']==parent and not state['positions'] and not state['trades']
                    assert state['cash']==state['initial']
                    local=home/'bots'/bot
                    ident=json.loads((local/'identity.json').read_bytes())
                    assert ident['ownerId']==viewer
                    accounts[bot]=ident['accountId']
                    installed=json.loads((local/'strategy/strategy.json').read_bytes())
                    assert data['package']['strategy']['execution']==installed['execution']==execution
                    for k in ('executor','cadence','nativeParameters'):
                        assert data['package']['strategy'][k]==installed[k]==pkg['strategy'][k],(bot,k)
                assert len(set(accounts.values()))==20
                print('20 independent ledgers, all native parameters and lineage verified')
                if browser:
                    target=next(bot for bot,(pkg,_) in expected.items() if pkg['strategy']['executor']=='zhushenglang')
                    draft=subprocess.check_output([os.getenv('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,
                                                   '--propose',url,target],text=True,timeout=65).strip()
                    uuid.UUID(draft)
            cursor=request(endpoint+'/v1/health')['cursor']
            with profile(home,endpoint,resume_bots=keys) as url:
                assert request(url+'/api/chivesmcp/market/status')['uid']==viewer
                catalog={s['botId']:s for s in request(url+'/api/settings/desk/strategy-catalog')}
                assert set(catalog)==set(expected)
                for bot,(pkg,parent) in expected.items():
                    account=json.loads((home/'bots'/bot/'fund/account.json').read_bytes())['state']
                    assert account['id']==accounts[bot]
                    assert catalog[bot]['execution']==execution
                    for k in ('executor','cadence','nativeParameters'):
                        assert catalog[bot][k]==pkg['strategy'][k],(bot,k)
                if browser:
                    path=url+'/api/settings/desk/fund-bot-revisions?botId='+target
                    history=request(path)
                    assert [d['id'] for d in history['drafts']]==[draft] and not history['scheduled']
                    pending=request(path+'&proposal='+draft)
                    assert pending['package']['strategy']['execution']['maxSinglePct']==8
                    values=pending['package']['strategy']['nativeParameters']
                    assert values==dict(catalog[target]['nativeParameters'],minimumTrendScore=75)
                    print('pending edit survived restart without changing the active rule')
                assert request(url+'/api/chivesmcp/market/sync',{})['pending']==0
                assert request(endpoint+'/v1/health')['cursor']==cursor
                print('restart retained all accounts and rules, no duplicate uploads')
        finally:
            hub.shutdown()
            thread.join()

if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if sys.argv[1:2]==['--propose']:propose(*sys.argv[2:])
    else:run(browser=sys.argv[1:]==['--browser'])
