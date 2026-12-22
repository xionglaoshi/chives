import json, os, urllib.request as u, urllib.error, subprocess, sys, uuid, socket, tempfile, time, threading

from pathlib import Path

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from hub.server import Server

def run(base,held,port):
    address=json.loads((base/'runtime/instance.json').read_bytes())['url']
    local=u.build_opener(u.ProxyHandler({}))
    def request(url,data=None):
        req=u.Request(url,data=None if data is None else json.dumps(data).encode(),
                      headers={'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'} if url.startswith(address+'/api/') else {})
        with local.open(req,timeout=15) as response:
            return json.load(response)

    def call(path,data=None):
        return request(address+'/api/'+path,data)

    m='chivesmcp/market/'
    status=call(m+'status')
    hub=status['endpoint']
    assert hub==f'http://127.0.0.1:{port}' and not status['bots']
    js="""import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"""
    pkg=json.loads(subprocess.check_output(['node','--import','tsx','--input-type=module','-e',js],cwd=root/'apps/server'))
    pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
    bot=call('settings/desk/fund-bot-install',dict(requestId=str(uuid.uuid4()),package=pkg))['id']
    path='settings/desk/fund-bot-revisions?botId='+bot
    url=hub+'/v1/bots/'+status['uid']+'/'+bot
    assert call(m+'sync',{})['pending']==1
    original=call(path)['digest']
    expected=[original]
    def edit(guide):
        return call(path,dict(action='propose',proposal=dict(base=expected[-1],reason='测试连续修改',changes=dict(guide=guide))))['id']

    def approve(draft):
        result=call(path,dict(action='approve',id=draft))
        expected.append(result['digest'])

    for i in range(2):
        approve(edit(pkg['guide']+'\n模拟研究第'+str(i+1)+'版'))
    approve(call(path,dict(action='rollback',target=None))['id'])
    assert expected[-1]==original and len(set(expected))==3
    assert call(m+'status')['pending']==4
    held.close()
    server=Server(port,base/'hub.sqlite')
    worker=threading.Thread(target=server.serve_forever,daemon=True)
    worker.start()
    try:
        assert call(m+'sync',{})['pending']==0
        detail=request(url)
        local_detail=m+'bots/'+status['uid']+'/'+bot+'?refresh=1'
        known=str(detail['summary']['cursor'])
        assert call(local_detail)['state']==detail['state']
        ping=call(local_detail+'&known='+known)
        assert ping['unchanged']==int(known) and not ping['offline'] and 'state' not in ping
        assert call(local_detail+'&known=1')['state']==detail['state']
        print("unchanged local refresh",len(json.dumps(ping)),"bytes")
        assert [v['version'] for v in detail['versions']]==expected, len(detail['versions'])
        for i,version in enumerate(expected[1:3],1):
            assert request(url+'/'+version)['package']['guide'].endswith('第'+str(i)+'版')
        draft=edit(pkg['guide']+r' C:\Users\example\private.txt')
        try:
            approve(draft)
            raise AssertionError('private path approved')
        except u.HTTPError as e:
            assert e.code==409 and '私人路径' in json.load(e)['error']['message']
        assert call(path)['digest']==original
        assert call(m+'status')['pending']==0
        try:
            clone=call(m+'clone',dict(uid=status['uid'],bot=bot,version=expected[1],
                                       name='复核者',requestId=str(uuid.uuid4())))
        except u.HTTPError as e:
            raise AssertionError(json.load(e)) from e
        assert clone['id']!=bot and call(m+'sync',{})['pending']==0
        fork=request(hub+'/v1/bots/'+status['uid']+'/'+clone['id'])
        assert fork['state']['parent']==dict(uid=status['uid'],bot=bot,version=expected[1])
        assert fork['package']['guide'].endswith('第1版')
        identities=[json.loads((base/'bots'/key/'identity.json').read_bytes()) for key in (bot,clone['id'])]
        assert all(identities[0][key]!=identities[1][key] for key in ('id','instanceId','accountId'))
        assert identities[0]['ownerId']==identities[1]['ownerId']==status['uid']
        books=[json.loads((base/'bots'/key/'fund/account.json').read_bytes())['state'] for key in (bot,clone['id'])]
        assert books[0]['id']!=books[1]['id']
        state=fork['state']
        assert not state['trades'] and not state['positions'] and state['cash']==state['initial']
        assert state.get('modelTokens') is None and not state.get('modelUsage')
        assert request(url)['state']['version']==original
        print('verified original, two revisions, rollback, private path rejection, anonymous read and historical clone')

    finally:
        server.shutdown()
        worker.join()
        server.server_close()

if __name__=='__main__':
    if not __debug__:
        raise SystemExit('Run without -O')
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as held:
        base=Path(tmp).resolve()
        held.bind(('127.0.0.1',0))
        port=held.getsockname()[1]
        env=dict(os.environ,CHIVESMCP_HOME=str(base),CHIVESMCP_AGENT='mcp',
                 CHIVESMCP_HUB=f'http://127.0.0.1:{port}')
        proc=subprocess.Popen([sys.executable,'-B',root/'start.py','--port','0','--data-port','0'],
                              cwd=root,env=env)
        try:
            for _ in range(160):
                if (base/'runtime/instance.json').exists():break
                assert proc.poll() is None
                time.sleep(.25)
            run(base,held,port)
        finally:
            (base/'runtime/stop.request').touch()
            proc.wait(timeout=60)
