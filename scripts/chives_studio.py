"""Local host entry. Reuse the installation environment without starting Chives."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from start import RUNTIME, environment, identity_environment, resolve_node, restore_user_site


def launch(args):
    if not isinstance(args, dict) or not isinstance(args.get("action"), str):
        raise ValueError("请传入带有 action 的宿主创建请求。")
    restore_user_site()
    node = resolve_node()
    worker = ROOT / "apps/server/dist/host-studio-main.js"
    if not node or not worker.is_file():
        raise ValueError("请先完成 Chives 安装或构建当前版本的服务端，再从宿主续接。")
    # Saved ports are optional hints for market data, never a creation API.
    try:
        info = json.loads((RUNTIME / "instance.json").read_bytes())
        gateway = int(info["gateway"])
        if not 1 <= gateway <= 65535:
            raise ValueError()
    except (OSError, KeyError, TypeError, ValueError):
        gateway = 18972
    env = {**environment(8888, gateway), **identity_environment(),
           "SURGE_ENGINE_DB": str(RUNTIME / "surge/surge.sqlite")}
    raw = json.dumps(args, ensure_ascii=False, allow_nan=False).encode()
    if len(raw) > 1024 * 1024:
        raise ValueError("创建请求超过 1 MB。")
    # The worker owns the session lock and outlives this client if it replies busy.
    opts = ({"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
            if os.name == "nt" else {"start_new_session": True})
    with tempfile.TemporaryFile() as errors:
        child = subprocess.Popen([node, str(worker)], cwd=ROOT, env=env, stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=errors, **opts)
        with child.stdin, child.stdout:
            try:
                child.stdin.write(raw)
                child.stdin.close()
            except BrokenPipeError:
                pass
            line = child.stdout.readline()
        if not line:
            child.wait()
            raise ValueError("宿主创建进程退出，请先读取原会话并核对安装版本。")
        value = json.loads(line)
        if not value.get("busy"):
            child.wait(timeout=15)
        if "hostError" in value:
            raise ValueError(value["hostError"])
        return {**value, "channel": "host"}


def main():
    if len(sys.argv) != 2:
        raise ValueError("用法 python3 scripts/chives_studio.py <请求.json 或 ->")
    if sys.argv[1] == "-":
        data = sys.stdin.buffer.read(1048577)
    else:
        with Path(sys.argv[1]).open("rb") as source:
            data = source.read(1048577)
    if len(data) > 1048576:
        raise ValueError("创建请求超过 1 MB。")
    args = json.loads(data)
    if not isinstance(args, dict):
        raise ValueError("需要一个 JSON 对象。")
    args.setdefault("background", args.get("action") in {"chat", "simulate", "select", "accept", "start", "minuteDraft"})
    sys.stdout.buffer.write((json.dumps(launch(args), ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error))
