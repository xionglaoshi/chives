"""Local MCP entry. Only the independent creator can run without a service address."""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from start import restore_user_site, wait_for_instance_file
sys.path.pop(0)
restore_user_site()
# Do not shadow the installed mcp SDK with this entry point.
sys.path = [str(ROOT / "packages/chives-data/src")] + [
    p for p in sys.path if Path(p).resolve() != Path(__file__).resolve().parent
]
from chives_data.mcp_server import main

if __name__ == "__main__":
    # Only this invocation may select task access or the dedicated Hermes bridge.
    for key in ("CHIVES_MCP_STUDIO_LOCAL", "CHIVES_MCP_ASSIST", "CHIVES_MCP_HERMES_ASSETS", "CHIVES_MCP_WORKBENCH"):
        os.environ.pop(key, None)
    if "--hermes-assets" in sys.argv:
        if len(sys.argv)!=2:
            raise SystemExit("岗位工具必须单独配置")
        sys.argv.pop()
        os.environ["CHIVES_MCP_HERMES_ASSETS"]="1"
        os.environ["CHIVES_MCP_WORKBENCH"]=str(Path(os.environ.get("CHIVESMCP_HOME",ROOT)).resolve())
        os.environ["CHIVES_MCP_ASSIST"]="hermes"
        sys.argv.extend(["--port","0"])
    assisting="--assist" in sys.argv
    if assisting:
        if any(a=="--port" or a.startswith("--port=") for a in sys.argv) or sys.argv.count("--assist")!=1 or sys.argv[-1]=="--assist":
            raise SystemExit("--assist 需要单个宿主标识，不能指定独立数据端口")
        index=sys.argv.index("--assist")
        agent=sys.argv[index+1]
        if agent not in {"codex","claude","opencode","hermes","dsh","codebuddy","workbuddy","doubao","trae","mcp"}:
            raise SystemExit("未知宿主")
        del sys.argv[index:index+2]
        os.environ["CHIVES_MCP_ASSIST"]=agent
    if not any(arg=="--port" or arg.startswith("--port=") for arg in sys.argv):
        location=Path(os.environ.get("CHIVESMCP_HOME", ROOT))/"runtime/instance.json"
        if assisting and not wait_for_instance_file(location):
            raise SystemExit("请先启动本机 Chives，再重新连接。")
        from start import load_address
        address=load_address()
        if assisting and not address:
            raise SystemExit("无法确认本机工作台身份，请启动后重连")
        os.environ["CHIVES_MCP_WORKBENCH"]=str(location.parents[1])
        if not assisting:
            os.environ["CHIVES_MCP_STUDIO_LOCAL"]="1"
        # Cold start without a service exposes only the independent creator.
        sys.argv.extend(["--port",str(address["gateway"] if address else 0)])
    raise SystemExit(main())
