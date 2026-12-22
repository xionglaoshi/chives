"""Private library export and reindex against a disposable local identity."""
from pathlib import Path
import csv,sqlite3
from contextlib import closing
import os,subprocess,sys,tempfile,threading,zipfile,secrets

def browser(url,folder,marker,width):
    from playwright.sync_api import sync_playwright,expect
    import re
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.environ.get('CHIVES_TEST_BROWSER') or None)
        page=app.new_page(viewport=dict(width=width,height=850))
        page.set_default_timeout(16000)
        page.goto(url+'/#/settings?tab=history')
        desk=page.locator('.ud')
        desk.get_by_text('重新生成用户索引',exact=True).click()
        desk.get_by_text(re.compile('已更新章节|已核对，索引内容没有变化')).first.wait_for()
        desk.locator('.ud-collection-row').filter(has_text='用户知识库').click()
        desk.get_by_label('搜索知识库').fill('no-result-'+marker)
        desk.get_by_text('没有匹配的文章。',exact=True).wait_for()
        expect(desk.get_by_text('临时调研',exact=False)).to_have_count(0)
        desk.get_by_label('搜索知识库').fill(marker)
        desk.get_by_text('临时调研',exact=False).first.wait_for()
        desk.get_by_text('导出数据',exact=True).click()
        select=page.locator('.ud-export select')
        expect(select).to_have_value('groups',timeout=1800)
        expect(page.locator('.ud-choices input:checked')).to_have_count(1)
        manifest=page.locator('.ud-manifest')
        expect(manifest).not_to_contain_text('portfolio/')
        select.select_option('all')
        expect(manifest).to_contain_text('portfolio/private.txt')
        select.select_option('groups')
        expect(manifest).not_to_contain_text('portfolio/')
        with page.expect_download() as dl:
            page.get_by_text('下载 ZIP',exact=True).click()
        file=folder/f'library-{width}.zip'
        dl.value.save_as(file)
        with zipfile.ZipFile(file) as archive:
            names=archive.namelist()
            assert archive.testzip() is None and '导出清单.md' in names
            assert marker in archive.read('user/wiki/研究委托/临时调研.md').decode()
            assert all(n in ('user/','导出清单.md') or n.startswith(('user/wiki/','user/index/')) for n in names),names
            assert all(b'excluded-portfolio' not in archive.read(n) for n in names)
        desk.get_by_text('按文件',exact=True).click()
        desk.get_by_label('搜索文件').fill('trades.sqlite')
        desk.locator('.ud-file-row').filter(has_text='portfolio/trades.sqlite').click()
        dialog=page.locator('dialog[open]')
        dialog.locator('select').select_option('trades')
        account=dialog.get_by_label('筛选账户')
        account.fill('A')
        dialog.get_by_label('开始日期').fill('2026-12-01')
        dialog.get_by_label('结束日期').fill('2026-12-01')
        dialog.get_by_text('33 条 · 第 1 页',exact=True).wait_for()
        dialog.get_by_text('下一页',exact=True).click()
        dialog.get_by_text('33 条 · 第 2 页',exact=True).wait_for()
        expect(dialog.locator('tbody tr')).to_have_count(3)
        export=dialog.get_by_text('导出当前表 CSV',exact=True)
        page.route('**/user-library/preview',lambda route:route.fulfill(status=503,json={'error':{'message':'fixture'}}))
        account.fill('B')
        dialog.get_by_role('alert').wait_for()
        expect(export).to_be_disabled(timeout=1600)
        expect(dialog.locator('tbody tr')).to_have_count(0)
        page.unroute('**/user-library/preview')
        account.fill('A')
        dialog.get_by_text('33 条 · 第 1 页',exact=True).wait_for()
        dialog.get_by_text('下一页',exact=True).click()
        dialog.get_by_text('33 条 · 第 2 页',exact=True).wait_for()
        with page.expect_download() as dl:
            export.click()
        with dl.value.path().open(encoding='utf-8-sig',newline='') as source:
            rows=list(csv.DictReader(source))
        assert len(rows)==33 and {r['id'] for r in rows}=={str(i) for i in range(33)}
        assert all(r['account']=='A' and r['executed_at']=='2026-12-01' for r in rows)
        print(width,'filtered CSV and failed refresh verified')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        print(width,'index receipt, search and private ZIP verified',len(names))
        app.close()

def run():
    from platform_instance import Server
    from share_profiles import ROOT,profile,request
    with tempfile.TemporaryDirectory() as tmp,Server(0,Path(tmp)/'market.sqlite') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        base=Path(tmp)/'trial'
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        marker=secrets.token_hex(10)
        try:
            for width in (1366,390):
                with profile(base,endpoint,resume_bots=None if width==1366 else set()) as url:
                    data=base/'user-data'
                    article=data/'user/wiki/研究委托/临时调研.md'
                    if width==1366:
                        subprocess.run([sys.executable,'-B',ROOT/'scripts/user_archive.py','--data',data,'init'],check=True)
                        with closing(sqlite3.connect(data/'user/portfolio/trades.sqlite')) as db,db:
                            db.executemany('INSERT INTO trades(id,account,mode,market,symbol,executed_at,side,quantity,price,currency,source,source_trade_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                                [(str(i),'B' if i==34 else 'A','simulation','SH','600000','2026-12-02' if i==33 else '2026-12-01','buy','1','5','CNY','fixture',str(i)) for i in range(35)])
                        article.write_text('# 临时调研\n'+marker,encoding='utf8')
                        (data/'user/portfolio/private.txt').write_text('excluded-portfolio',encoding='utf8')
                    assert marker in article.read_text(encoding='utf8')
                    subprocess.run([os.environ['CHIVES_TEST_BROWSER_PYTHON'],'-B',__file__,url,tmp,marker,str(width)],check=True,timeout=100)
                    assert request(endpoint+'/v1/bots')['cursor']==0
                if width==1366:
                    original=article.read_bytes()
                    assert article.resolve().is_relative_to(base.resolve()) and marker.encode() in original
                    with zipfile.ZipFile(Path(tmp)/'library-1366.zip') as archive:
                        saved=archive.read('user/wiki/研究委托/临时调研.md')
                    assert original==saved
                    article.unlink()
                    search=[sys.executable,'-B',ROOT/'scripts/user_data_desk.py',data,'search']
                    import json
                    assert json.loads(subprocess.check_output(search,input=json.dumps(dict(query=marker)).encode()))==[]
                    with article.open('xb') as output:
                        output.write(saved)
                    assert article.read_bytes()==original
                    print('Disposable article removed, search empty, original bytes restored from ZIP')
        finally:
            hub.shutdown()
            worker.join()

if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if len(sys.argv)==5:browser(sys.argv[1],Path(sys.argv[2]),sys.argv[3],int(sys.argv[4]))
    else:run()
