"""Launch real study workers against temporary synthetic research data."""
from pathlib import Path
import concurrent.futures
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

root=Path(__file__).resolve().parents[1]
source=root/"packages/equity-evidence/src/equity_evidence"

def run(folder):
    pkg=folder/"equity_evidence"
    pkg.mkdir()
    for name in ["__init__.py","fund_tools.py","storage.py"]:
        shutil.copyfile(source/name,pkg/name)
    (pkg/"fund_study.py").write_text("""
import time
from .storage import library
def study(limit,year):
    with (library()/"calls").open("a") as f:
        print(year,limit,file=f)
    time.sleep(.6)
    return {"id":"fixture","failures":{}}
""",encoding="utf8")
    env=dict(os.environ,CHIVES_RESEARCH_LIBRARY=str(folder),PYTHONPATH=str(folder))
    def invoke(start):
        code="import json;from equity_evidence.fund_tools import fund_study_job;print(json.dumps(fund_study_job(2025,3,"+str(start)+")))"
        return json.loads(subprocess.check_output([sys.executable,"-P","-B","-c",code],env=env,cwd=folder,timeout=20))
    assert invoke(False)["status"]=="not_started"
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        replies=list(pool.map(invoke,[True]*8))
    assert {row["status"] for row in replies}<={"running","done"}
    assert len({row["job"] for row in replies})==1
    for _ in range(50):
        result=invoke(False)
        if result["status"]=="done":
            break
        time.sleep(.1)
    assert result["study_id"]=="fixture"
    assert invoke(True)==result
    assert (folder/"calls").read_text().splitlines()==["2025 3"]
    assert not list(folder.rglob("*.ready"))
    print("8 starts, one study, completed result reused")

if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="研究 job ") as temp:
        run(Path(temp).resolve())
