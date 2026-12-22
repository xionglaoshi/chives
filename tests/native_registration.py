"""Exercise real native clients in temporary homes, without a model or user config."""
from pathlib import Path
import argparse
import json
import threading
import os
import re
import site
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def codex_probe(binary, home, env, *, endpoint=None, token=None, assist=False, trae=False, discussion=None):
    if trae:
        assert Path(env["HOME"]) == home and Path(env["USERPROFILE"]) == home
        profile = home/".trae"/"traecli.toml"
        profile.parent.mkdir(exist_ok=True)
    else:
        profile = home/"config.toml"
        env.update(CODEX_HOME=str(home), HOME=str(Path.home()), USERPROFILE=str(Path.home()))
    if not trae and os.name == "nt":
        for key in ("APPDATA", "LOCALAPPDATA"):
            if key in os.environ:
                env[key] = os.environ[key]
    cmd=[sys.executable,"-B",str(ROOT/"install.py"),"config","--agent","trae" if trae else "codex"]
    if trae:
        cmd.append("--trae-cli")
    if assist and not endpoint:
        cmd.extend(["--assist","trae" if trae else "codex"])
    config=subprocess.check_output(cmd,cwd=home,env=env,encoding="utf8",timeout=20)
    if endpoint:
        assert token and re.fullmatch(r"http://127[.]0[.]0[.]1:[0-9]+/mcp", endpoint)
        env["LOCAL_TEST_MCP_TOKEN"] = token
        config = f'[mcp_servers.chivesmcp]\nurl = "{endpoint}"\nbearer_token_env_var = "LOCAL_TEST_MCP_TOKEN"\n'
    if not endpoint:
        # An isolated client HOME hides the Python user site. Bind its stdio
        # server to the requested test instance even if a default one is live.
        settings = {"PYTHONUSERBASE": site.getuserbase()} if trae else {}
        if os.environ.get("CHIVESMCP_HOME"):
            settings["CHIVESMCP_HOME"] = str(Path(os.environ["CHIVESMCP_HOME"]).expanduser().resolve())
        if settings:
            config += "env = { " + ", ".join(
                name + " = " + json.dumps(value, ensure_ascii=False) for name, value in settings.items()
            ) + " }\n"
    profile.write_text(config, encoding="utf8")
    proc = subprocess.Popen([binary, "app-server"], env=env, cwd=home, encoding="utf8",
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    timer = threading.Timer(45, proc.kill)
    timer.start()

    def rpc(index, method, **params):
        proc.stdin.write(json.dumps(dict(id=index, method=method, params=params)) + "\n")
        proc.stdin.flush()
        for line in proc.stdout:
            msg = json.loads(line)
            if msg.get("id") == index:
                assert "result" in msg, (method, msg.get("error", {}).get("code"))
                return msg["result"]
        raise RuntimeError(method)

    try:
        rpc(1, "initialize", clientInfo=dict(name="local-check", version="1"), capabilities=dict(experimentalApi=True))
        proc.stdin.write('{"method":"initialized"}\n')
        status = rpc(2, "mcpServerStatus/list")
        tools = next(item["tools"] for item in status["data"] if item["name"] == "chivesmcp")
        assert len(tools) == (32 if assist else 29) and "market_bars" in tools
        for name in ("chives_next_task", "chives_answer", "chives_task_tool"):
            assert (name in tools) == assist
        if trae:
            print("TRAE CLI",len(tools),"tools discovered, model session not tested")
            return
        thread = rpc(3, "thread/start", ephemeral=True, sandbox="read-only", approvalPolicy="never")
        reply = rpc(4, "mcpServer/tool/call", threadId=thread["thread"]["id"], server="chivesmcp",
                    tool="market_bars", arguments=dict(code="600519.SH", interval="1d", adjust="none",
                                                       start="2025-04-01", end="2025-04-03", limit=3))
        assert not reply.get("isError")
        bars = json.loads(reply["content"][0]["text"])["data"]["bars"]
        assert [row["close"] for row in bars] == [1556.02, 1549.02, 1568.88]
        if discussion:
            assert tools["chives_bot"]["inputSchema"]["properties"]["discussion"]["type"]=="boolean"
            response=rpc(5,"mcpServer/tool/call",threadId=thread["thread"]["id"],server="chivesmcp",
                         tool="chives_bot",arguments=dict(discussion,discussion=True))
            assert not response.get("isError")
            data=json.loads(response["content"][0]["text"])
            assert data["version"]==discussion["version"] and len(data["questions"])==5
            assert data["questions"][0]==dict(topic="risk",question="怎样控制回撤？",requests=1,reply="计划补充说明")
            print("Codex",len(tools),"tools, historical version discussion verified",flush=True)
            page=rpc(6,"mcpServer/tool/call",threadId=thread["thread"]["id"],server="chivesmcp",tool="chives_bot",
                     arguments=dict(uid=discussion["uid"],bot=discussion["bot"],holdings=True,position_after=100,position_seq=23))
            assert not page.get("isError")
            detail=json.loads(page["content"][0]["text"])
            assert detail["positionPage"]==dict(total=103,first=101,last=103,next=None)
            assert [p["code"] for p in detail["state"]["positions"]]==["TEST100","TEST101","TEST102"]
            assert detail["state"]["valuation"]["phase"]=="settled" and "package" not in detail
            print("Codex",len(tools),"tools, compact positions verified",flush=True)
        print("HTTP" if endpoint else "stdio", len(tools), "tools, three daily closes verified")
    finally:
        timer.cancel()
        proc.stdin.close()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise


def verify(host, binary):
    if not binary.is_absolute() or not binary.is_file() or binary.suffix.lower() in (".bat", ".cmd"):
        raise SystemExit("请指定真实宿主可执行文件的绝对路径")
    with tempfile.TemporaryDirectory(prefix="本机接入 & 100% ") as tmp:
        home = Path(tmp).resolve()
        env = {k: v for k, v in os.environ.items() if k.upper() in
               ("PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "TMPDIR", "TMP", "TEMP", "HTTP_PROXY", "HTTPS_PROXY")}
        env.update(HOME=str(home), USERPROFILE=str(home), PYTHONUSERBASE=site.getuserbase(),
                   APPDATA=str(home/"roaming"), LOCALAPPDATA=str(home/"local"),
                   XDG_CONFIG_HOME=str(home/"config"), XDG_DATA_HOME=str(home/"data"),
                   XDG_CACHE_HOME=str(home/"cache"), XDG_STATE_HOME=str(home/"state"),
                   CLAUDE_CONFIG_DIR=str(home/"claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
                   DISABLE_AUTOUPDATER="1", OPENCODE_DISABLE_MODELS_FETCH="true",
                   OPENCODE_DISABLE_AUTOUPDATE="true", NO_PROXY="127.0.0.1,localhost",
                   NO_COLOR="1", PYTHONUTF8="1")

        def cli(*args, success=True):
            result = subprocess.run([binary, "mcp", *args], cwd=home, env=env, timeout=45,
                                    capture_output=True, encoding="utf-8", errors="replace",
                                    stdin=subprocess.DEVNULL)
            assert (result.returncode == 0) == success, (host, args[0], result.returncode)
            return re.sub(r"\x1b\[[0-9;]*m", "", result.stdout + result.stderr)

        if host == "codex":
            codex_probe(binary, home, env)
        elif host == "trae":
            for assist in (False,True,False):
                codex_probe(binary,home,env,assist=assist,trae=True)
            return
        elif host == "claude":
            command = [sys.executable, str(ROOT/"scripts/chives_mcp.py")]
            cli("add", "--scope", "user", "chivesmcp", "--", *command)
            assert (home/"claude/.claude.json").is_file()
            cli("add", "--scope", "user", "chivesmcp", "--", "other", success=False)
            status = cli("get", "chivesmcp")
            assert "Connected" in status and all(item in status for item in command)
            cli("remove", "--scope", "user", "chivesmcp")
            cli("get", "chivesmcp", success=False)
        else:
            cfg = home/"config/opencode/opencode.json"
            cfg.parent.mkdir(parents=True)
            subprocess.run([sys.executable, "-B", ROOT/"install.py", "register", "--format",
                            "opencode", "--mcp-json", cfg], cwd=home, check=True, timeout=30,
                           env=dict(env, CHIVESMCP_HOME=str(home)))
            assert re.search(r"chivesmcp\s+connected\b", cli("list"), re.I)
        print(host, "native connection verified")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    parser = argparse.ArgumentParser()
    parser.add_argument("host", choices=["claude", "opencode", "codex", "trae"])
    parser.add_argument("binary", type=Path)
    opts = parser.parse_args()
    verify(opts.host, opts.binary)
