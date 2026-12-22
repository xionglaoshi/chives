"""Use isolated Bot workspaces and an intercepted first upload. Never touch live data."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import uuid


def browser(url,bot):
    import re
    from playwright.sync_api import sync_playwright,expect
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=app.new_page(viewport={'width':390,'height':844})
        page.set_default_timeout(10000)
        held=[]
        page.route('**/bots/advisor/uploads',lambda route:held.append(route))
        page.goto(url+'/#/bot/advisor')
        pick=page.locator('input.composer__file-input')
        add=page.get_by_role('button',name='上传文件',exact=True)
        expect(add).to_be_enabled()
        def file(name):
            return dict(name=name,mimeType='text/plain',buffer=b'private-upload-marker')
        with page.expect_request('**/bots/advisor/uploads'):
            pick.set_input_files([file('旧文件.txt'),file('未上传.txt')])
        expect(add).to_be_disabled()
        page.evaluate("bot=>location.hash='/bot/'+bot",bot)
        expect(add).to_be_enabled()
        with page.expect_response('**/bots/'+bot+'/uploads') as response:
            pick.set_input_files(file('私有材料.md'))
        assert response.value.ok
        dto=response.value.json()
        page.get_by_text('私有材料.md',exact=True).wait_for()
        png=(Path(__file__).resolve().parents[1]/'apps/web/public/free-source-logos/baidu.png').read_bytes()
        assert png.startswith(bytes.fromhex('89504e470d0a1a0a'))
        with page.expect_response('**/bots/'+bot+'/uploads') as image:
            pick.set_input_files(dict(name='私有图表.png',mimeType='image/png',buffer=png))
        assert image.value.ok
        page.wait_for_function("()=>document.querySelector('.composer__attachment-thumb')?.naturalWidth>0")
        assert len(held)==1
        held[0].abort()
        page.evaluate("location.hash='/bot/advisor'")
        expect(add).to_be_enabled()
        expect(page.locator('.composer__attachment')).to_have_count(0)
        assert len(held)==1
        from urllib.parse import urlencode
        request=page.context.request
        for kind,item,expected in [('text',dto,b'private-upload-marker'),('content',image.value.json(),png)]:
            query='/files/'+kind+'?'+urlencode({'path':item['path']})
            for target in [bot,'advisor']:
                r=request.get(url+'/api/bots/'+target+query)
                if target==bot:
                    assert r.ok and r.body()==expected
                else:
                    assert r.status==404 and expected not in r.body()
        app.close()


def run():
    from platform_instance import Server
    from share_profiles import ROOT,profile,request
    from start import resolve_node
    with tempfile.TemporaryDirectory() as folder,Server(0,Path(folder)/'hub.db') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        try:
            with profile(Path(folder).resolve()/'trial',endpoint) as url:
                js="""import {trendPackage} from './src/components/trendPackage.ts';console.log(JSON.stringify(trendPackage('逐浪者',17,8,26,'abc12345')))"""
                pkg=json.loads(subprocess.check_output([resolve_node(),"--input-type=module","-e",js],cwd=ROOT/"apps/web"))
                pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
                bot=request(url+'/api/settings/desk/fund-bot-install',dict(requestId=str(uuid.uuid4()),package=pkg))['id']
                subprocess.run([os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,'browser',url,bot],check=True,timeout=60)
                request(url+'/api/chivesmcp/market/sync',{})
                for _ in range(40):
                    rows=request(endpoint+'/v1/bots')['bots']
                    if rows:break
                    time.sleep(.3)
                assert len(rows)==1 and rows[0]['bot']==bot
                for path in ('','/history'):
                    data=request(endpoint+'/v1/bots/'+rows[0]['uid']+'/'+bot+path)
                    text=json.dumps(data,ensure_ascii=False)
                    assert 'private-upload-marker' not in text and '私有材料' not in text and '私有图表' not in text
                print('Navigation, private file readback, other Bot denial and market isolation verified')
        finally:
            hub.shutdown()
            worker.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if sys.argv[1:2]==['browser']:browser(*sys.argv[2:])
    else:run()
