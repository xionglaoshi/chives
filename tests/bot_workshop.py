"""Opt-in Codex design session. Test profiles and publication stay on loopback."""
import json,os,re,subprocess,sys,tempfile,threading,time
from pathlib import Path

def browser(url):
    from playwright.sync_api import sync_playwright,expect
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=app.new_page(viewport={'width':1340,'height':885})
        page.set_default_timeout(10000)
        page.on('pageerror',lambda error: print('browser error',str(error)[:180],flush=True))
        page.on('dialog',lambda d:d.accept())
        def screenshot(name):
            folder=os.environ.get('CHIVES_TEST_SHOTS')
            if folder:
                root=Path(folder)
                assert root.is_absolute() and root.is_dir() and root.resolve()==root
                page.screenshot(path=root/(name+'.png'))
            overflow=page.locator('.bm').evaluate('e=>[e.scrollWidth-e.clientWidth, ...Array.from(e.querySelectorAll("button,a")).filter(b=>b.offsetWidth>0 && b.scrollWidth>b.clientWidth+2).map(b=>b.textContent)]')
            assert overflow[0]<3 and len(overflow)==1,overflow
        def click(label):
            page.get_by_role('button',name=label,exact=True).click()
        def talk(text):
            page.get_by_label('给总顾问发消息').fill(text)
            with page.expect_response(lambda r:r.url.endswith('/bot-workshop'), timeout=240000) as res:
                click('发送')
            payload=res.value.json()
            assert res.value.ok,payload
            print('round',payload['pending'],payload.get('problem'),payload['messages'][-1]['text'][:120],flush=True)
            return payload
        page.goto(url+'/#/settings?tab=strategies')
        page.locator('a.bm-main').click()
        click('全新创建')
        page.get_by_placeholder('3～10 个汉字',exact=True).fill('量价共振模拟观察基金')
        page.get_by_label('英文名 · Bot ID').fill('volume_lab')
        page.get_by_label('简介 ·',exact=False).fill('日线量价共振，验证信号与实际执行之间的偏差。')
        click('选择头像')
        page.locator('.bm-faces button').nth(3).click()
        page.locator('.bm-pool summary').first.click()
        assert page.locator('.bm-pool input').count()==20
        for item in ('异常放量强收盘','上行均线重新站上'):
            page.locator('.bm-pool label').filter(has_text=item).click()
        page.locator('.bm-pool summary').first.click()
        page.locator('.desk-content').evaluate('e=>e.scrollTop=0')
        screenshot('studio')
        d=talk('暂时只有这两个参考，请先问我具体的交易习惯。')
        assert d['pending'] and not d.get('proposal')
        d=talk('用选中的 volume 和 ma 复合，均为默认参数，每项权重50%，每日收盘评估，全部同意买，任一命中退出，无否决。依据是量价共振追随强势趋势，A股排除风险警示，买入强势收盘和上穿均线都达标的股票，单票预算不超10%、总仓位上限50%、最多5只，不加仓，缺数据跳过，复盘假突破。其他所有细节交由你按引擎规则补齐，我采纳你的设置，请给完整的执行方案与工作台。')
        if not d.get('proposal'):
            d=talk('同意，未决事项都授权你按默认值明确，按校验提示修正并给完整方案。')
        assert d.get('proposal')
        assert d['proposal']['package']['strategy']['execution']['maxSinglePct']==10
        old=d['proposal']['digest']
        assert len(d['proposal']['package']['name'])==10
        page.locator('.bm-preview svg').scroll_into_view_if_needed()
        screenshot('svg')
        page.set_viewport_size({'width':390,'height':844})
        page.locator('.bm-preview svg').scroll_into_view_if_needed()
        screenshot('svg-mobile')
        d=talk('其余规则和一切设定不变，只把每只股票预算上限改为 8%，工作台首张卡片命名为量价齐升。直接更新完整方案。')
        assert d.get('proposal') and d['proposal']['digest']!=old
        pkg=d['proposal']['package']
        limits=pkg['strategy']['execution']
        assert (limits['maxSinglePct'],limits['maxTotalPct'],limits['maxPositions'])==(8,50,5)
        assert pkg['cards']['layout'][0]['label']=='量价齐升'
        assert pkg['strategy']['composite']['buy']['mode']=='all'
        assert not page.request.get(url+'/api/chivesmcp/market/bots?refresh=1').json()['bots']
        click('确认创建并发布到市场')
        page.get_by_text('市场已确认接收。',exact=True).wait_for()
        page.get_by_text('打开工作台',exact=True).click()
        page.set_viewport_size({'width':1340,'height':885})
        page.locator('.strategy-board__cards').first.wait_for()
        assert page.locator('.strategy-board__cards button span').all_text_contents()==[c['label'] for c in pkg['cards']['layout']]
        page.goto(url+'/#/settings?tab=strategies')
        page.locator('.bm-card').wait_for()
        screenshot('manage')
        page.set_viewport_size({'width':390,'height':844})
        screenshot('manage-mobile')
        click('归档')
        page.locator('.bm-empty').wait_for()
        page.locator('.bm-tabs button').nth(1).click()
        click('恢复运行')
        page.locator('.bm-card [data-running=true]').wait_for()
        click('删除')
        page.locator('.bm-empty').wait_for()
        page.locator('.bm-tabs button').nth(2).click()
        page.get_by_text('移出回收站',exact=True).wait_for()
        page.reload()
        page.locator('.bm-tabs button').nth(2).click()
        page.get_by_text('移出回收站',exact=True).wait_for()
        for _ in range(60):
            rows=page.request.get(url+'/api/chivesmcp/market/bots?refresh=1').json()['bots']
            if rows and rows[0]['status']=='stopped':break
            time.sleep(.4)
        assert len(rows)==1 and rows[0]['status']=='stopped'
        r=rows[0]
        page.locator('a.bm-main').click()
        click('改造市场 Bot')
        d=talk('chivesmcp:'+r['bot']+'@'+r['uid']+'/'+r['version'])
        assert d['source']['code'].endswith(r['version']) and 'change' in d['pending']
        print('meeting, revision, SVG, installed cards, recycle bin, stopped public record, pinned share OK',flush=True)
        app.close()

def run():
    from share_profiles import profile,request
    from platform_instance import Server
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'hub.db') as hub:
        t=threading.Thread(target=hub.serve_forever,daemon=True)
        t.start()
        try:
            endpoint=f'http://127.0.0.1:{hub.server_port}'
            with profile(Path(tmp)/'advisor',endpoint,agent='codex',manual_tasks=True) as url:
                assert request(url+'/api/chivesmcp/availability')['selected']=='codex'
                subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,'browser',url],check=True,timeout=860)
                row,=request(endpoint+'/v1/bots')['bots']
                assert row['status']=='stopped' and row['bot']=='volume_lab_fund'
                public=request(endpoint+'/v1/bots/'+row['uid']+'/'+row['bot'])
                limits=public['package']['strategy']['execution']
                assert (limits['maxSinglePct'],limits['maxTotalPct'],limits['maxPositions'])==(8,50,5)
                print('public strategy read back with 8%, 50%, 5')
        finally:
            hub.shutdown()
            t.join()

if __name__=='__main__':
    if not __debug__:raise SystemExit('Do not use -O')
    if sys.argv[1:]==['--live']:run()
    elif sys.argv[1:2]==['browser']:browser(sys.argv[2])
    else:raise SystemExit('Use --live for an isolated Codex workshop')
