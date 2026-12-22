"""Check the same scoped asset implementation used by four CLI hosts."""
import asyncio,json,sys,tempfile,os
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

root=Path(__file__).resolve().parents[1]

async def check(data,mode,grant):
    bot="advisor"
    run=data/"host-runs"/bot
    run.mkdir(parents=True,exist_ok=True)
    (data/"bots"/bot/"profile").mkdir(parents=True,exist_ok=True)
    scope=run/"scope.json"
    scope.write_text(json.dumps(dict(CHIVES_HOST_TOOLS=grant,
        CHIVES_EFFECTIVE_RESOURCES=json.dumps(dict(shared=True,tools=["read_skill","save_report"],
                                                    skills=["company-profile"])))),encoding="utf8")
    args=[str(root/"scripts/bot-assets.py"),str(data),bot]
    env={"PYTHONUSERBASE":os.environ["PYTHONUSERBASE"]} if "PYTHONUSERBASE" in os.environ else {}
    if mode=="env":
        env["CHIVES_HOST_ASSETS"]=str(scope)
    else:
        args.append(str(scope))
    params=StdioServerParameters(command=sys.executable,args=args,env=env)
    async with stdio_client(params) as pipes,ClientSession(*pipes) as session:
        await session.initialize()
        tools=await session.list_tools()
        assert {t.name for t in tools.tools}==set(grant)
        if "read_skill" in grant:
            result=await session.call_tool("read_skill",{"name":"company-profile"})
            assert not result.isError and "第一次看这家公司" in result.content[0].text
            denied=await session.call_tool("read_skill",{"name":"chivesmcp"})
            assert denied.isError
        assert (await session.call_tool("save_report",{"title":"denied","markdown":"denied"})).isError
        assert not list(data.rglob("*.md"))
        print(mode,grant,"scope checked")

async def main():
    with tempfile.TemporaryDirectory(prefix="Chives 本机权限 ") as folder:
        for mode in ["env","argv"]:
            for grant in [["read_skill"],[]]:
                await check(Path(folder).resolve(),mode,grant)

if __name__=="__main__":
    asyncio.run(main())
