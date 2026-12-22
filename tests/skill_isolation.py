"""Verify assigned skill content and per-task permissions using disposable identities."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import uuid
from mcp import ClientSession,StdioServerParameters
from share_profiles import ROOT,profile,request
from platform_instance import Server


async def check(base,url,bot,http,agent):
    from agent_bridge import connection
    selection=['--assist',agent]
    params=StdioServerParameters(command=sys.executable,args=[str(ROOT/'scripts/chives_mcp.py'),*selection],
                                env={'CHIVESMCP_HOME':str(base)})
    async with connection(params,selection,http=http) as streams,ClientSession(*streams) as session:
        await session.initialize()
        async def call(name,**args):
            result=await session.call_tool(name,args)
            return None if result.isError else json.loads(result.content[0].text)
        assert (await call('chives_next_task'))['empty']
        marker=uuid.uuid4().hex
        request(url+'/api/bots/'+bot+'/messages',{'text':'隔离技能检查 '+marker})
        task=await call('chives_next_task',wait_seconds=12)
        assert task['bot']==bot and marker in task['prompt'] and 'read_skill' in task['tools']
        lease=dict(id=task['id'],lease=task['lease'])
        async def read(name):
            return await call('chives_task_tool',**lease,tool='read_skill',arguments={'name':name})
        listing=await read('')
        names=set(listing['content'][0]['text'].splitlines())
        files={f.parent.name:f for f in (ROOT/'skills').glob('*/SKILL.md')}
        print('http' if http else 'stdio',bot,len(names),'assigned',len(files.keys()-names),'excluded',flush=True)
        assert 'technical-signals' in names and names<=files.keys()
        if bot=='advisor':
            assert names==files.keys() and 'company-profile' in names
        else:
            assert names=={'daily-review','portfolio-risk-review','quant-backtest-review','research-conventions',
                           'risk-boundary','stock-analysis','technical-signals'}
            assert 'save_report' not in task['tools']
        for name in sorted(names):
            result=await read(name)
            assert result and not result.get('isError'),name
            assert result['content'][0]['text']==files[name].read_text(encoding='utf8'),name
        for name in ['../bots/advisor','invalid-skill-name',*sorted(files.keys()-names)]:
            result=await read(name)
            assert result is None or result.get('isError'),name
            if name in files:
                assert files[name].read_text(encoding='utf8') not in str(result),name
        assert (await call('chives_answer',**lease,text='技能核对完成 '+marker))['accepted']
        assert await read('technical-signals') is None
        print('exact text, excluded skills and expired task checked',flush=True)
        return names


def exercise(agent):
    with tempfile.TemporaryDirectory(prefix='技能隔离 ') as tmp,Server(0,Path(tmp)/'hub.db') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            home=Path(tmp).resolve()/'test'
            with profile(home,f'http://127.0.0.1:{hub.server_port}',agent=agent) as url:
                assert request(url+'/api/chivesmcp/availability')['selected']==agent
                print('Simulated host',agent,flush=True)
                os.environ['CHIVESMCP_HOME']=str(home)
                js="import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
                pkg=json.loads(subprocess.check_output(['node','--import','tsx','--input-type=module','-e',js],cwd=ROOT/'apps/server'))
                pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
                bot=request(url+'/api/settings/desk/fund-bot-install',dict(requestId=str(uuid.uuid4()),package=pkg))['id']
                results=[]
                for http in (False,True):
                    results.append([asyncio.run(check(home,url,key,http,agent)) for key in ('advisor',bot)])
                assert results[0]==results[1] and results[0][1]<results[0][0]
        finally:
            hub.shutdown()
            thread.join()


if __name__=='__main__':
    if not __debug__:raise SystemExit('Run without -O')
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument('--agent',choices=('workbuddy','doubao','trae','mcp'),default='mcp')
    parser.add_argument('--all-hosts',action='store_true')
    args=parser.parse_args()
    if args.all_hosts:
        # The bridge binds its HTTP endpoint to the current profile at import.
        for agent in ('mcp','workbuddy','doubao','trae'):
            subprocess.run([sys.executable,'-B',__file__,'--agent',agent],check=True,timeout=240)
    else:
        exercise(args.agent)
