"""Run chat attachment tests against a disposable app and loopback market."""
import asyncio,json,secrets,sys,tempfile,threading
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client
from share_profiles import ROOT,local,profile,request
from platform_instance import Server


def submit(path,data=None,method=None):
    req=Request(path,data=json.dumps(data).encode() if data is not None else None,method=method,
                headers={'Content-Type':'application/json','X-Chives-Meeting':'1','X-Chives-Kernel-Manager':'local'})
    with local.open(req,timeout=10) as response:
        return json.load(response)


async def run(base,url):
    def upload(name,body):
        req=Request(url+'/api/bots/advisor/uploads',data=body.encode(),
                    headers={'X-File-Name':name,'Content-Type':'text/plain'})
        with local.open(req,timeout=10) as response:
            return json.load(response)
    marker='ID'+secrets.token_hex(7)
    item=upload('current.txt',marker)
    def ask():
        return submit(url+'/api/bots/advisor/messages',dict(text="读取附件",attachments=[item],deferIfBusy=True))
    params=StdioServerParameters(command=sys.executable,args=[str(ROOT/'scripts/chives_mcp.py'),'--assist','mcp'],
                                 env={'CHIVESMCP_HOME':str(base)})
    async with stdio_client(params) as pipes,ClientSession(*pipes) as client:
        await client.initialize()
        async def call(name,**args):
            result=await client.call_tool(name,args)
            return None if result.isError else json.loads(result.content[0].text)
        assert (await call('chives_next_task'))['empty']
        ask()
        task=await call('chives_next_task',wait_seconds=12)
        assert 'read_local_document' in task['tools']
        lease=dict(id=task['id'],lease=task['lease'])
        async def read(path):
            return await call('chives_task_tool',**lease,tool='read_local_document',arguments=dict(path=path,mount='workspace'))
        assert marker in str(await read(item['path']))
        assert ask()['queued']
        prefs=url+'/api/settings/desk/prefs'
        submit(prefs,dict(attachmentsRead=False),'PATCH')
        denied=await read(item['path'])
        assert marker not in str(denied) and (denied is None or denied.get('isError')),denied
        assert 'uploads/' not in str(await read(''))
        try:ask()
        except HTTPError as e:assert e.code==403
        else:raise AssertionError('attachment accepted after revocation')
        assert (await call('chives_answer',**lease,text='附件不可读'))['accepted']
        assert (await call('chives_next_task',wait_seconds=3))['empty']
        submit(prefs,dict(attachmentsRead=True),'PATCH')
        resumed=await call('chives_next_task',wait_seconds=12)
        assert item['path'] in resumed['prompt']
        lease=dict(id=resumed['id'],lease=resumed['lease'])
        assert marker in str(await read(item['path']))
        assert (await call('chives_answer',**lease,text='读取成功'))['accepted']
        print('Advisor read, revoke, queued pause and resume verified')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] != []:raise SystemExit('Expected no arguments')
    with tempfile.TemporaryDirectory() as folder,Server(0,Path(folder)/'hub.db') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        try:
            base=Path(folder).resolve()/'app'
            with profile(base,endpoint,agent='mcp') as url:
                asyncio.run(run(base,url))
                assert not request(endpoint+'/v1/bots')['bots']
        finally:
            hub.shutdown()
            worker.join()
