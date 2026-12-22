"""Real office fixtures and opt-in Codex upload in a disposable local workbench."""
import asyncio,hashlib,json,os,secrets,subprocess,sys,tempfile,threading
from pathlib import Path


root=Path(__file__).resolve().parents[1]


def workbook(path,marker):
    from openpyxl import Workbook
    doc=Workbook()
    doc.active.append(['记录编号','第一项','第二项'])
    doc.active.append([marker,153,286])
    doc.active.append(['=1+1'])
    doc.save(path)


async def check(folder):
    from docx import Document
    from pptx import Presentation
    from reportlab.pdfgen.canvas import Canvas
    from mcp import ClientSession,StdioServerParameters
    from mcp.client.stdio import stdio_client
    workspace=folder/'workspace'
    uploads=workspace/'uploads'
    uploads.mkdir(parents=True)
    marker=secrets.token_hex(8)
    workbook(uploads/'a.xlsx',marker)
    word=Document()
    word.add_paragraph('测'*12000+marker)
    word.save(uploads/'a.docx')
    deck=Presentation()
    deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text=marker
    deck.save(uploads/'a.pptx')
    pdf=Canvas(str(uploads/'a.pdf'))
    pdf.drawString(50,750,marker)
    pdf.save()
    (uploads/'a.csv').write_bytes(('编号,'+marker).encode('gb18030'))
    (uploads/'bad.xlsx').write_bytes(b'bad')
    for allowed in (False,True):
        tools=['read_local_document']
        scope=folder/'host-runs/advisor/grant.json'
        scope.parent.mkdir(parents=True,exist_ok=True)
        scope.write_text(json.dumps(dict(CHIVES_HOST_TOOLS=tools,CHIVES_BOT_WORKSPACE=str(workspace),
            CHIVES_ASSET_POLICY=json.dumps(dict(databaseRead=False,attachmentsRead=allowed)),
            CHIVES_EFFECTIVE_RESOURCES=json.dumps(dict(shared=True,tools=tools)))),encoding='utf8')
        params=StdioServerParameters(command=sys.executable,args=[str(root/'scripts/bot-assets.py'),str(folder),'advisor',str(scope)],
            env={k:v for k,v in os.environ.items() if k=='PYTHONUSERBASE'})
        async with stdio_client(params) as pipes,ClientSession(*pipes) as client:
            await client.initialize()
            async def read(path,offset=0):
                return await client.call_tool('read_local_document',dict(mount='workspace',path=path,offset=offset))
            assert (await read('uploads/bad.xlsx')).isError
            if not allowed:
                assert (await read('uploads/a.xlsx')).isError
                assert 'uploads/' not in str((await read('')).content)
                continue
            for kind in ('docx','xlsx','pptx','pdf','csv'):
                name='uploads/a.'+kind
                first=await read(name)
                assert not first.isError,(name,first.content)
                result=json.loads(first.content[0].text)
                assert result['sha256']==hashlib.sha256((workspace/name).read_bytes()).hexdigest()
                if kind=='docx':
                    assert result['nextOffset']==12000 and marker not in result['text']
                    result=json.loads((await read(name,12000)).content[0].text)
                assert marker in result['text'] and result['nextOffset'] is None and '=1+1' not in result['text']
            print('Scoped MCP document reads, denied access, malformed file, hash and pagination verified')


def browser(url,path,marker):
    from playwright.sync_api import sync_playwright
    import re
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+',url)
    with sync_playwright() as pw:
        app=pw.chromium.launch(executable_path=os.getenv('CHIVES_TEST_BROWSER') or None)
        page=app.new_page()
        page.goto(url+'/#/bot/advisor')
        page.locator('input.composer__file-input').set_input_files(path)
        page.get_by_text('测试数据.xlsx',exact=True).wait_for()
        page.get_by_role('textbox',name='给 Bot 发消息').fill('只用 read_local_document 读取我刚上传的 Excel，返回第二行的记录编号，以及该行第一项和第二项之和。不要执行公式、创建文件或交易。')
        page.get_by_role('button',name='发送',exact=True).click()
        answer=page.locator('.timeline__bot-message').first
        answer.wait_for(timeout=150000)
        text=answer.inner_text()
        assert marker in text and '439' in text,text[:300]
        if out:=os.environ.get('CHIVES_DOCUMENT_EVIDENCE'):
            page.screenshot(path=out)
        app.close()


def live(folder):
    from share_profiles import profile,request
    from platform_instance import Server
    with Server(0,folder/'hub.sqlite') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            endpoint=f'http://127.0.0.1:{hub.server_port}'
            with profile(folder/'app',endpoint,agent='codex') as url:
                marker='ID'+secrets.token_hex(8)
                path=folder/'测试数据.xlsx'
                workbook(path,marker)
                subprocess.run([os.getenv('CHIVES_TEST_BROWSER_PYTHON',sys.executable),'-B',__file__,'browser',url,str(path),marker],check=True,timeout=190)
                assert not request(endpoint+'/v1/bots')['bots']
                print('Codex answered with the random identifier and exact sum, no public Bot')
        finally:
            hub.shutdown()
            thread.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    if sys.argv[1:2]==['browser']:browser(*sys.argv[2:])
    else:
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp).resolve()
            if sys.argv[1:]==['--live']:live(folder)
            elif len(sys.argv)==1:asyncio.run(check(folder))
            else:raise SystemExit('Expected no arguments or --live')
