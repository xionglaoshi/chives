"""Opt-in host conversation and manual draft confirmation, local test hub only."""
import os,sys,subprocess,tempfile,threading
from pathlib import Path


def browse(url):
    from playwright.sync_api import sync_playwright
    import re
    assert re.fullmatch(r"http://127\.0\.0\.1:\d+",url)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=browser.new_page()
        page.set_default_timeout(12000)
        writes=[]
        page.on("request",lambda req:writes.append(req.url) if "fund-bot-install" in req.url else None)
        page.goto(url+'/#/bot/advisor')
        page.get_by_role("textbox",name="给 Bot 发消息").fill("请设计一个名叫逐浪者的日线突破趋势 Bot。突破窗口 17 日，退出均线 8 日，最长持仓 26 日，成交量比值降序。只给我工作台可点的草稿链接和简短说明，不执行创建或交易。")
        page.get_by_role('button',name='发送',exact=True).click()
        link=page.get_by_role('link',name=re.compile('核对趋势策略草稿.*逐浪者'))
        link.first.wait_for(timeout=265000)
        link.first.click()
        form=page.locator('.bm-workshop')
        assert form.get_by_placeholder('3～10 个汉字',exact=True).input_value()=='逐浪者'
        form.get_by_text('全新创建',exact=True).click()
        editor=form.get_by_label('给总顾问发消息')
        draft=editor.input_value()
        assert all(word in draft for word in ['17 日','8 日','26 日','量比降序'])
        assert not writes and not form.locator('.bm-preview').count()
        print('advisor draft opened without submission',flush=True)
        form.get_by_label('英文名 · Bot ID').fill('testbreak')
        form.get_by_label('简介 ·',exact=False).fill('日线突破与退出确认。')
        editor.fill(draft+'请用自定义机械规则，收盘价在8日均线上观察，A股日频，单票10%，总仓50%，最多五只，不加仓、缺数跳过，复盘假突破，其他细节均授权你按可用引擎决定并确认，直接给完整方案。指标命名 prior、line、activity 和 price。')
        form.get_by_text('发送',exact=True).click()
        confirm=form.get_by_text('确认创建并发布到市场',exact=True)
        confirm.wait_for(timeout=220000)
        assert not writes
        confirm.click()
        page.get_by_text('打开工作台',exact=True).wait_for()
        browser.close()


def run():
    from share_profiles import profile,request
    from platform_instance import Server
    import time
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'hub.db') as hub:
        t=threading.Thread(target=hub.serve_forever,daemon=True)
        t.start()
        try:
            endpoint=f'http://127.0.0.1:{hub.server_port}'
            with profile(Path(tmp)/'advisor',endpoint,agent='codex') as url:
                assert request(url+'/api/chivesmcp/availability')['selected']=='codex'
                subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,'browser',url],
                               check=True,timeout=540)
                for _ in range(75):
                    rows=request(endpoint+'/v1/bots')['bots']
                    if rows:break
                    time.sleep(.5)
                assert len(rows)==1 and rows[0]['name']=='逐浪者'
                row=rows[0]
                data=request(endpoint+'/v1/bots/'+row['uid']+'/'+row['bot'])
                rules=data['package']['strategy']['mechanical']
                assert {('prior_high',17),('sma',8),('volume_ratio',17)}<={(item['kind'],item.get('sessions')) for item in rules['metrics'].values()}
                assert rules['maxHoldingSessions']==26
                print('verified preview, one explicit creation and exact public rules on isolated hub')
        finally:
            hub.shutdown()
            t.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Do not use -O')
    if sys.argv[1:]==['--live']:run()
    elif sys.argv[1:2]==['browser']:browse(sys.argv[2])
    else:raise SystemExit('Use --live for a real Codex conversation')
