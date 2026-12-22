"""Exercise the real local supervisor and HTTP restart endpoint in a disposable home."""
import json
import sqlite3
from contextlib import closing
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler, Request

ROOT = Path(__file__).resolve().parents[1]
local = build_opener(ProxyHandler({}))


def check():
    with tempfile.TemporaryDirectory(prefix="Chives 测试 ") as temp:
        home = Path(temp)
        runtime = home / "runtime"
        env = dict(os.environ, CHIVESMCP_HOME=temp, CHIVESMCP_AGENT="mcp",
                   CHIVESMCP_HUB="http://127.0.0.1:1", CHIVESMCP_SCHEDULER="0")
        process = subprocess.Popen([sys.executable, "-B", str(ROOT / "start.py"),
                                    "--port", "0", "--data-port", "0"], cwd=ROOT, env=env)
        def ready(old=None):
            deadline = time.monotonic() + 50
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f"supervisor stopped unexpectedly ({process.returncode})")
                try:
                    address = json.loads((runtime / "instance.json").read_text(encoding="utf8"))
                    assert address["pid"] == process.pid
                    if address["instance"] != old:
                        with local.open(address["url"] + "/api/health", timeout=2) as r:
                            if json.load(r)["instance"] == address["instance"]:
                                return address
                except (OSError, ValueError):
                    pass
                time.sleep(.1)
            raise TimeoutError("workbench did not become ready")
        try:
            first = state = ready()
            ledger=home/"user-data/chives.sqlite"
            with closing(sqlite3.connect(ledger)) as db:
                db.execute("""INSERT INTO fund_usage_event(usage_id,service,trigger,at,day,month,unit,status,provider)
                    VALUES ('interrupted','model','fund-operations','2026-12-10T01:30:00Z','2026-12-10',
                            '2026-12','token','pending','CodeBuddy CLI')""")
                db.execute("INSERT INTO fund_usage_beneficiary VALUES ('interrupted','synthetic','v1','test-task')")
                db.commit()
            start = time.monotonic()
            for cycle in range(4):
                request = Request(state["url"] + "/api/settings/runtime/restart", data=b"{}",
                                  headers={"Origin":state["url"], "Content-Type":"application/json",
                                           "X-Chives-Kernel-Manager":"local"})
                with local.open(request, timeout=4) as response:
                    assert response.status == 202
                state = ready(state["instance"])
                for key in ("url", "pid", "gateway", "engines", "version"):
                    assert state[key] == first[key], key
                with closing(sqlite3.connect(ledger)) as db:
                    recovered=db.execute("SELECT status,quantity,provider FROM fund_usage_event WHERE usage_id='interrupted'").fetchall()
                    assert recovered==[("unknown",None,"CodeBuddy CLI")],recovered
                    assert db.execute("SELECT count(*) FROM fund_usage_beneficiary WHERE usage_id='interrupted'").fetchone()==(1,)
                print("restart", cycle+1, "ready, interrupted usage retained once", flush=True)
            assert time.monotonic() - start < 60
            from unittest.mock import patch
            sys.path.insert(0,str(ROOT))
            import install
            (runtime/"instance.json").unlink()
            with patch.object(install,"RUNTIME",runtime):
                install.drain_supervisor()
            assert process.wait(timeout=10)==0
            assert len(install.pending_services(state))==5
            assert not (runtime/"stop.request").exists()
            print("Missing address: supervisor and all engines stopped",flush=True)
        finally:
            if process.poll() is None:
                (runtime / "stop.request").touch()
                try:
                    process.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait(timeout=15)
        assert process.returncode == 0 and not (runtime / "instance.json").exists()


def check_engine_stop(workbench=False):
    # A child process holds a loopback port until its engine is stopped.
    import socket
    sys.path.insert(0, str(ROOT))
    from start import Engines, stop_workbench
    child = ("import socket,time; s=socket.socket(); s.bind(('127.0.0.1',0)); "
             "s.listen(); print(s.getsockname()[1],flush=True); time.sleep(35)")
    parent = "import subprocess,sys; subprocess.run([sys.executable,'-c'," + repr(child) + "])"
    process = subprocess.Popen([sys.executable, "-c", parent], stdout=subprocess.PIPE,
                               start_new_session=os.name == "posix")
    engines = Engines.__new__(Engines)
    engines.children = {"strategy":process}
    try:
        port = int(process.stdout.readline())
    finally:
        if workbench:
            stop_workbench(process,8)
        else:
            engines.stop()
    with socket.socket() as probe:
        for _ in range(40):
            try:
                probe.bind(("127.0.0.1", port))
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("stopped engine left an active child")
    assert process.poll() is not None
    print("workbench child released" if workbench else "engine child released", flush=True)


def check_abnormal_exit():
    # Run the supervisor in its own interpreter. Only the workbench child is
    # replaced, so a failing child cannot touch the user's installed service.
    with tempfile.TemporaryDirectory(prefix="Chives 故障 ") as temp:
        env = dict(os.environ, CHIVESMCP_HOME=temp, CHIVESMCP_AGENT="mcp",
                   CHIVESMCP_HUB="http://127.0.0.1:1")
        code = """
import argparse, os, subprocess, sys
import start
assert start.HOME != start.ROOT
start.RUNTIME.mkdir()
for value in ('0', '1'):
    os.environ['CHIVESMCP_SCHEDULER'] = value
    engine = start.Engines('http://127.0.0.1:1')
    assert ('--no-scheduler' in engine.commands['strategy']) == (value == '0')
    for key in ('STRATEGY_HUB_DB', 'SURGE_ENGINE_DB', 'SURGE_ENGINE_STATE'):
        assert start.Path(engine.env[key]).is_relative_to(start.RUNTIME)
sys.path[:0] = start.python_paths()
from chives_strategy.__main__ import build_service, HubConfig
os.environ.update(engine.env)
os.environ['CN_DAILY_STORE_DB'] = str(start.RUNTIME/'marketdata/daily.sqlite')
service = build_service(HubConfig.from_env())
assert service.backtests.run_root == start.RUNTIME / 'surge/backtest'
del os.environ['CHIVESMCP_SCHEDULER']
assert '--no-scheduler' in start.Engines('http://127.0.0.1:1').commands['strategy']
spawn = subprocess.Popen
attempts = []
def failing_server(args, **kwargs):
    if len(args)>1 and args[1] == str(start.ROOT / 'apps/server/dist/main.js'):
        attempts.append(1)
        if len(attempts)>3:
            raise AssertionError('failure threshold bypassed')
        args = [sys.executable, '-c', 'raise SystemExit(7)']
    return spawn(args, **kwargs)
subprocess.Popen = failing_server
assert start.run(argparse.Namespace(port=0, data_port=0)) == 1
assert len(attempts) == 3 and not start.ADDRESS.exists()
print('abnormal exit limit verified', flush=True)
"""
        subprocess.run([sys.executable, "-B", "-c", code], env=env, cwd=ROOT, check=True)


def check_parent_loss():
    import socket
    import threading
    from platform_instance import Server, ready
    with tempfile.TemporaryDirectory(prefix="Chives 断开 ") as folder:
        home=Path(folder).resolve()
        with Server(0,home/"market.sqlite") as hub:
            worker=threading.Thread(target=hub.serve_forever,daemon=True)
            worker.start()
            endpoint=f"http://127.0.0.1:{hub.server_port}"
            env=dict(os.environ, CHIVESMCP_HOME=str(home), CHIVESMCP_AGENT="mcp",
                     CHIVESMCP_HUB=endpoint, CHIVESMCP_SCHEDULER="0")
            launcher=Path(sys.executable)
            if os.name=="nt":
                launcher=launcher.with_name("pythonw.exe")
            def launch():
                with (home/"test.log").open("ab") as log:
                    return subprocess.Popen([launcher,"-B",ROOT/"start.py","--port","0","--data-port","0"],
                                            cwd=ROOT,env=env,stdout=log,stderr=log,stdin=subprocess.DEVNULL)
            try:
                proc=launch()
                first=ready(proc,home,endpoint)
                identity=home/"user-data/secrets/market/device.json"
                before=identity.read_bytes()
                ports={first["gateway"],first["port"],*first["engines"].values()}
                assert len(ports)==6 and first["pid"]==proc.pid
                proc.kill()
                proc.wait(timeout=10)
                deadline=time.monotonic()+15
                while ports and time.monotonic()<deadline:
                    for port in ports.copy():
                        with socket.socket() as probe:
                            probe.settimeout(.3)
                            if probe.connect_ex(("127.0.0.1",port)):
                                ports.remove(port)
                    time.sleep(.1)
                assert not ports, f"orphan listeners: {ports}"
                proc=launch()
                deadline=time.monotonic()+20
                while time.monotonic()<deadline:
                    marker=home/"runtime/instance.json"
                    try:
                        if json.loads(marker.read_bytes())["pid"]==proc.pid:
                            break
                    except FileNotFoundError:
                        pass
                    if proc.poll() is not None:
                        raise RuntimeError("replacement supervisor exited")
                    time.sleep(.1)
                second=ready(proc,home,endpoint)
                assert first["instance"]!=second["instance"] and identity.read_bytes()==before
                print("hard parent exit released all six listeners, identity recovered",flush=True)
            finally:
                if proc.poll() is None:
                    (home/"runtime/stop.request").touch(exist_ok=True)
                    try:
                        proc.wait(timeout=35)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                        raise
                hub.shutdown()
                worker.join()


if __name__ == "__main__":
    check_parent_loss()
    check_engine_stop()
    if os.name=="nt":
        check_engine_stop(workbench=True)
    check_abnormal_exit()
    check()
