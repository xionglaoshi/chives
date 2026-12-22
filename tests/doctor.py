"""Offline regression for safe installer diagnostics."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from install import host_state

with tempfile.TemporaryDirectory() as temp:
    home=Path(temp)/"uninitialized"
    proc=subprocess.run([sys.executable,"-B",str(root/"install.py"),"doctor"],
                        env=dict(os.environ,CHIVESMCP_HOME=str(home)),capture_output=True,timeout=15)
    assert proc.returncode==2 and not home.exists()
    assert json.loads(proc.stdout)==dict(workbench=False,agent_e2e="not_tested")
for data,expected in [
    (dict(pull=False),"cli_detected"), (dict(pull=True),"not_connected"),
    (dict(pull=True,linked=True),"recent_poll"),
    (dict(activity=dict(waiting=True)),"waiting"),
    (dict(activity=dict(claimed=1,waiting=True)),"busy"),
]:
    assert host_state(data)==expected
print("doctor offline OK")

from types import SimpleNamespace
from install import check_tool_list, QUERY_TOOLS, TASK_TOOLS

def tool(name,readonly=True):
    return SimpleNamespace(name=name,annotations=SimpleNamespace(readOnlyHint=readonly))

query=[tool(name) for name in QUERY_TOOLS]
tasks=[tool(name,False) for name in TASK_TOOLS]
assert len(query)==29 and len(tasks)==3
assert check_tool_list(query,{}) and check_tool_list(query+tasks,{},True)
for extra,key in [(tool("private-name"),"tools_unexpected"),(query[0],"tools_duplicates")]:
    report={}
    assert not check_tool_list(query[:-1]+[extra],report)
    assert report["tools_missing"]==[query[-1].name] and report[key]==1
    assert "private-name" not in str(report)
assert not check_tool_list(query+tasks,{})
assert not check_tool_list(query,{},True)
report={}
assert not check_tool_list(query+tasks[:-1]+[tool(tasks[-1].name)],report,True)
assert report["assist_tools_permission_errors"]==1
print("doctor exact tool sets, duplicate and read-only annotations OK")

from unittest.mock import patch
from install import hermes_registration,host_config
with tempfile.TemporaryDirectory(prefix="Hermes 测试 ") as tmp, patch.dict(os.environ,HERMES_HOME=tmp):
    folder=Path(tmp)
    path=folder/"config.yaml"
    assert hermes_registration()=="missing" and not path.exists()
    both=host_config("hermes",hermes_assets=True)
    for raw,state in [
        (host_config("hermes"),"query_only"),
        (both,"matched"),
        (both+"\n  chivesassets: {}\n","unreadable"),
        (both+"\n    enabled: false","disabled_or_invalid"),
        (both.replace("--hermes-assets","--assist"),"custom"),
        (both+"\n    env: {CHIVESMCP_HOME: elsewhere}","custom"),
        ("mcp_servers: [","unreadable"),
        ("mcp_servers: !!python/object:builtins.dict {}","unreadable"),
        ("x"*(2**20+1),"unreadable")]:
        path.write_bytes(raw.encode())
        assert hermes_registration()==state,state
        assert path.read_bytes()==raw.encode()
    print("Hermes YAML, duplicate, invalid, disabled, custom, absent, no writes OK")

from unittest.mock import patch
from install import hermes_native_probe

assert hermes_native_probe(Path("relative"))=="invalid_python"
with patch("install.subprocess.run") as run:
    for code,status in [(0,"probe_failed"),(41,"import_failed"),(42,"tools_mismatch"),
                        (43,"sdk_incompatible"),(44,"dispatch_failed"),(45,"quote_unavailable"),
                        (1,"probe_failed")]:
        run.return_value=subprocess.CompletedProcess([],code,b"private output")
        assert hermes_native_probe(Path(sys.executable))==status
    run.return_value=subprocess.CompletedProcess([],0,b"Hermes 29+1 mcp__chives__market_bars [prices]")
    assert hermes_native_probe(Path(sys.executable))=="quote_verified"
    run.side_effect=subprocess.TimeoutExpired([],75)
    assert hermes_native_probe(Path(sys.executable))=="timeout"
print("Hermes native diagnostics OK")
