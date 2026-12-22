"""Check the user-facing config command without touching user profiles."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import tomllib
from unittest.mock import patch
import yaml

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
import install

def check(agent,cli,body,exe,expected):
    if agent=="codex" or cli:
        spec=tomllib.loads(body)["mcp_servers"]["chivesmcp"]
    elif agent=="hermes":
        spec=yaml.safe_load(body)["mcp_servers"]["chives"]
    elif agent=="opencode":
        entry=json.loads(body)["mcp"]["chivesmcp"]
        assert entry==dict(type="local",enabled=True,command=[exe,*expected])
        return
    elif agent=="dsh":
        patch_entry=yaml.safe_load(body)[0]["insert"][0]
        assert patch_entry["name"]=="@deepseek-ai/dsh-mcp-client"
        spec=patch_entry["config"]
        assert spec["transport"]=="stdio" and spec["failOnStartupError"]
    else:
        spec=json.loads(body)["mcpServers"]["chivesmcp"]
    assert spec["command"]==exe and spec["args"]==expected


if not __debug__:
    raise SystemExit("Run without -O")
with tempfile.TemporaryDirectory(prefix="宿主 # ") as base:
    home=Path(base)/"not-created"
    def render(*args):
        return subprocess.run([sys.executable,"-B",root/"install.py","config",*args],
            env=dict(os.environ,CHIVESMCP_HOME=str(home),PYTHONIOENCODING="ascii"),cwd=base,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,encoding="utf8",timeout=15)
    for agent in install.AGENTS:
        for cli in ([False,True] if agent=="trae" else [False]):
            for assist in [None,agent]:
                flags=["--assist",agent] if assist else []
                proc=render("--agent",agent,*flags,*(["--trae-cli"] if cli else []))
                assert proc.returncode==0,proc.stderr
                check(agent,cli,proc.stdout,sys.executable,[str(root/"scripts/chives_mcp.py"),*flags])
                exe=r"C:\用户 & 100%\Python 3.12\python.exe"
                folder=Path(base)/"中文 %20 # & '"
                with patch.multiple(install,PYTHON=exe,ROOT=folder):
                    check(agent,cli,install.host_config(agent,assist,cli),exe,[str(folder/"scripts/chives_mcp.py"),*flags])
    native=render("--agent","hermes","--hermes-assets")
    assert native.returncode==0,native.stderr
    clients=yaml.safe_load(native.stdout)["mcp_servers"]
    assert set(clients)=={"chives","chivesassets"}
    normal={"command":sys.executable,"args":[str(root/"scripts/chives_mcp.py")]}
    assert clients["chives"]==normal
    assert clients["chivesassets"]==dict(normal,args=[*normal["args"],"--hermes-assets"])
    assert set(yaml.safe_load(render("--agent","hermes").stdout)["mcp_servers"])=={"chives"}
    for flags in ([],["--agent","hermes","--assist","hermes","--hermes-assets"],
                  ["--agent","codex","--hermes-assets"],["--agent","trae","--assist","doubao"],["--agent","codex","--trae-cli"],
                  ["--agent","hermes","--mcp-json",str(home)]):
        proc=render(*flags)
        assert proc.returncode!=0 and not proc.stdout
    assert not home.exists()
    print(len(install.AGENTS),"hosts, query and assist, TRAE CLI, invalid inputs, no profile writes")
