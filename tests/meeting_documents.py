"""Run meeting attachment tests against a disposable app and loopback market."""
import asyncio,json,secrets,sys,tempfile,threading,time,uuid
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


async def run(base,url,live):
    def upload(name,body):
        req=Request(url+'/api/bots/advisor/uploads',data=body.encode(),
                    headers={'X-File-Name':name,'Content-Type':'text/plain'})
        with local.open(req,timeout=10) as response:
            return json.load(response)
    marker='ID'+secrets.token_hex(7)
    other=upload('old.txt','unrelated private material')
    item=upload('current.txt',marker)
    room=url+'/api/meetings/'+submit(url+'/api/meetings',{})['meeting']['id']
    def ask(files):
        submit(room+'/question',dict(text='@总顾问 请只用 read_local_document 读取本轮文件，原样回答里面的编号。',key=str(uuid.uuid4()),attachments=files))
    def completed():
        for _ in range(750 if live else 60):
            current=submit(room)['meeting']['rounds'][-1]
            if current['state']=='done':return current['summary']
            if current['state']=='failed':raise RuntimeError(current['error'])
            time.sleep(.2)
        raise TimeoutError('no meeting reply')
    if live:
        ask([item])
        response=completed()
        assert marker in response,response[:200]
        print('Real Codex meeting read back random identifier')
        return
    params=StdioServerParameters(command=sys.executable,args=[str(ROOT/'scripts/chives_mcp.py'),'--assist','mcp'],
                                 env={'CHIVESMCP_HOME':str(base)})
    async with stdio_client(params) as pipes,ClientSession(*pipes) as client:
        await client.initialize()
        async def call(name,**args):
            result=await client.call_tool(name,args)
            return None if result.isError else json.loads(result.content[0].text)
        assert (await call('chives_next_task'))['empty']
        ask([item])
        task=await call('chives_next_task',wait_seconds=12)
        assert task['bot']=='advisor' and task['tools']==['read_local_document'],task.get('tools')
        assert item['path'] in task['prompt'] and other['path'] not in task['prompt']
        lease=dict(id=task['id'],lease=task['lease'])
        async def read(path,mount='workspace'):
            return await call('chives_task_tool',**lease,tool='read_local_document',arguments=dict(path=path,mount=mount))
        result=await read(item['path'])
        assert marker in str(result),str(result)[:210]
        for path,mount in [(other['path'],'workspace'),('','workspace'),('',''),(item['path'],'preferences')]:
            denied=await read(path,mount)
            assert denied is None or denied.get('isError'),denied
        assert (await call('chives_answer',**lease,text='已读取本轮材料'))['accepted']
        assert completed()=='已读取本轮材料'
        assert await read(item['path']) is None
        ask([])
        next_task=await call('chives_next_task',wait_seconds=12)
        assert not next_task.get('tools') and item['path'] not in next_task['prompt']
        assert (await call('chives_answer',id=next_task['id'],lease=next_task['lease'],text='无附件'))['accepted']
        assert completed()=='无附件'
        ask([item])
        pending=await call('chives_next_task',wait_seconds=12)
        lease=dict(id=pending['id'],lease=pending['lease'])
        assert marker in str(await read(item['path']))
        ask([other])
        submit(url+'/api/settings/desk/prefs',dict(attachmentsRead=False),'PATCH')
        assert await read(item['path']) is None
        assert all(r['state']=='interrupted' for r in submit(room)['meeting']['rounds'][-2:])
        assert (await call('chives_next_task'))['empty']
        try:ask([item])
        except HTTPError as e:assert e.code==403
        else:raise AssertionError('attachment accepted after revocation')
        print('Meeting read scope, unrelated file and mount rejection, lease expiry, next round and permission switch verified')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--live']):raise SystemExit('Expected no arguments or --live')
    live=bool(sys.argv[1:])
    with tempfile.TemporaryDirectory() as folder,Server(0,Path(folder)/'hub.db') as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        endpoint=f'http://127.0.0.1:{hub.server_port}'
        try:
            base=Path(folder).resolve()/'app'
            with profile(base,endpoint,agent='codex' if live else 'mcp') as url:
                asyncio.run(run(base,url,live))
                assert not request(endpoint+'/v1/bots')['bots']
        finally:
            hub.shutdown()
            worker.join()
