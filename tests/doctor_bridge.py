"""Ensure installer diagnostics cannot claim a real pending job or fake host readiness."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from share_profiles import ROOT, profile, request
from platform_instance import Server


async def check(base,url):
    def availability():
        return request(url+"/api/chivesmcp/availability")

    def doctor():
        proc=subprocess.run([sys.executable,"-B",ROOT/"install.py","doctor"],cwd=ROOT,
                            env=dict(os.environ,CHIVESMCP_HOME=str(base)),timeout=95,capture_output=True)
        data=json.loads(proc.stdout)
        assert data["agent_e2e"]=="not_tested" and data["agent"]=="workbuddy"
        assert data["tools"]==29 and data["assist_tools"]==32
        assert data["mcp"] and data["assist_mcp"] and data["market"]
        return proc.returncode,data

    original=availability()
    assert not original["linked"] and original["lastCheck"] is None
    code,report=doctor()
    assert code==1 and report["next_step"]=="connect_and_poll_in_host"
    assert original==availability()
    params=StdioServerParameters(command=sys.executable,
        args=[str(ROOT/"scripts/chives_mcp.py"),"--assist","workbuddy"],env={"CHIVESMCP_HOME":str(base)})
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        async def call(name,**args):
            result=await client.call_tool(name,args)
            assert not result.isError
            return json.loads(result.content[0].text)
        assert (await call("chives_next_task"))["empty"]
        marker="保留待领取测试任务"
        request(url+"/api/bots/advisor/messages",{"text":marker})
        for _ in range(60):
            before=availability()
            if before["activity"]["queued"]==1:
                break
            await asyncio.sleep(.1)
        assert before["activity"]["queued"]==1
        code,report=await asyncio.to_thread(doctor)
        assert before==availability()
        assert report["host"]=="recent_poll" and code==(0 if report["quote"] else 1)
        task=await call("chives_next_task")
        assert marker in task["prompt"]
        assert (await call("chives_answer",id=task["id"],lease=task["lease"],text="测试完成"))["accepted"]
        assert (await call("chives_next_task"))["empty"]
        print("Discovery preserved offline state and queued task; quote verified:",report["quote"])


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    with tempfile.TemporaryDirectory() as folder, Server(0,Path(folder)/"hub.db") as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        try:
            base=Path(folder).resolve()/"app"
            with profile(base,endpoint,agent="workbuddy",manual_tasks=True) as url:
                asyncio.run(check(base,url))
            assert not request(endpoint+"/v1/bots")["bots"]
        finally:
            hub.shutdown()
            worker.join()
