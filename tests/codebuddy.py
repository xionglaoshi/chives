"""Exercise Tencent CodeBuddy CLI with a disposable macOS/Linux user profile."""
import json
import os
from pathlib import Path
import site
import subprocess
import sys
import tempfile

root=Path(__file__).resolve().parents[1]
if os.name!="posix":
    raise SystemExit("This isolation fixture requires a POSIX home directory")
binary=Path(sys.argv[1])
if not binary.is_absolute() or not binary.is_file():
    raise SystemExit("Pass the absolute path to codebuddy")
with tempfile.TemporaryDirectory(prefix="chives 接入 ") as tmp:
    home=Path(tmp).resolve()
    config=home/".codebuddy"/".mcp.json"
    config.parent.mkdir()
    env={key:os.environ[key] for key in ("PATH","HTTP_PROXY","HTTPS_PROXY","LANG") if key in os.environ}
    env.update(HOME=str(home),PYTHONUSERBASE=site.getuserbase(),NO_PROXY="localhost,127.0.0.1")
    def run(args,**extra):
        return subprocess.run(args,cwd=home,env=dict(env,**extra),capture_output=True,
                              text=True,timeout=40,check=True).stdout
    print(run([binary,"--version"]).strip())
    for mode in ("query","workbuddy","query"):
        args=[sys.executable,"-B",root/"install.py","register","--mcp-json",config]
        if config.exists():
            args.append("--update-owned")
        if mode!="query":
            args.extend(["--assist",mode])
        run(args,CHIVESMCP_HOME=str(home))
        before=config.read_bytes()
        entry=json.loads(before)["mcpServers"]["chivesmcp"]
        assert entry["args"]==[str(root/"scripts/chives_mcp.py")]+([] if mode=="query" else ["--assist",mode])
        output=run([binary,"mcp","get","chivesmcp"])
        assert "✓ Connected" in output and "Scope: user" in output,output
        assert json.loads(config.read_bytes())["mcpServers"]["chivesmcp"]==entry
        print(mode,"connected")
    sys.path.insert(0,str(root))
    from install import detach_json
    receipt,=(home/"runtime"/"integrations").glob("*.json")
    digest=json.loads(receipt.read_bytes())["digest"]
    assert detach_json(config,digest,True)
    assert "chivesmcp" not in json.loads(config.read_bytes())["mcpServers"]
    print("detached")
