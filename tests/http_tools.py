import asyncio,time,statistics,json
# Import only reusable fixture helpers, without running the full suite.
from agent_bridge import api,connection
from mcp import ClientSession
async def main():
    assert api('chivesmcp/market/status')['endpoint'].startswith('http://127.0.0.1:')
    original=api('chivesmcp/agents')['selected']
    try:
        api('chivesmcp/agents','PUT',dict(agent='workbuddy'))
        async with connection(None,['--assist','workbuddy'],http=True,read_only=True) as streams,ClientSession(*streams) as client:
            await client.initialize()
            names={t.name for t in (await client.list_tools()).tools}
            blocked={'chives_next_task','chives_answer','chives_task_tool'}
            assert len(names)==29 and not names.intersection(blocked)
            for tool in blocked:
                result=await client.call_tool(tool,{})
                assert result.isError and '仅查询' in result.content[0].text
            assert not (await client.call_tool('chives_market',{})).isError
            assert not api('chivesmcp/availability')['activity']['waiting']
            print('read-only grant lists 29 tools and rejects all three direct task calls')
        async with connection(None,['--assist','workbuddy'],http=True) as streams,ClientSession(*streams) as client:
            await client.initialize()
            times=[]
            for i in range(7):
                start=time.perf_counter()
                tools=await client.list_tools()
                assert len(tools.tools)==32
                times.append(round(1000*(time.perf_counter()-start),1))
            print('tool list ms',times,'warm median',statistics.median(times[1:]),flush=True)
            task=asyncio.create_task(client.call_tool('chives_next_task',dict(wait_seconds=3)))
            for _ in range(60):
                if api('chivesmcp/availability')['activity']['waiting']:break
                await asyncio.sleep(.05)
            assert api('chivesmcp/availability')['activity']['waiting'] and not task.done()
            result=await client.call_tool('chives_market',{})
            assert not result.isError and not task.done()
            assert json.loads((await task).content[0].text)['empty']
            print('parallel market read during long poll passed')
    finally:
        api('chivesmcp/agents','PUT',dict(agent=original))
async def revoke():
    assert api('chivesmcp/market/status')['endpoint'].startswith('http://127.0.0.1:')
    api('chivesmcp/agents','PUT',dict(agent='workbuddy'))
    async with connection(None,['--assist','workbuddy'],http=True) as streams,ClientSession(*streams) as client:
        await client.initialize()
        assert json.loads((await client.call_tool('chives_next_task',{})).content[0].text)['empty']
        job=api('bots/advisor/messages','POST',{'text':'隔离验证 HTTP 撤权，请勿执行操作'})
        claim=await client.call_tool('chives_next_task',dict(wait_seconds=10))
        assert json.loads(claim.content[0].text)['bot']=='advisor'
        assert api('chivesmcp/availability')['activity']['claimed']==1
    after=api('chivesmcp/availability')
    assert not after['linked'] and not any(after['activity'].values()),after
    for _ in range(40):
        if 'HTTP 授权已撤销' in json.dumps(api('tasks/'+job['taskId']),ensure_ascii=False):
            break
        await asyncio.sleep(.1)
    else:
        raise AssertionError('missing cancellation receipt')
    print('HTTP revoke released claim, removed readiness and closed conversation')

if __name__=='__main__':
    import sys
    asyncio.run(revoke() if sys.argv[1:]==['--revoke'] else main())
