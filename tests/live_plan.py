"""Opt in to one real Codex planning round using synthetic quotes and a loopback market."""
from pathlib import Path
import json, os, shutil, subprocess, sys, tempfile, threading
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from hub.server import Server

with tempfile.TemporaryDirectory() as directory, Server(0,Path(directory)/'events.sqlite') as server:
    thread=threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    try:
        report=Path(directory)/'report.json'
        subprocess.run([shutil.which('pnpm') or 'pnpm','exec','vitest','run','test/fund.test.ts','-t','six synthetic candidates',
            '--silent=false','--reporter=default','--reporter=json','--outputFile='+str(report)],
            cwd=root/'apps/server',check=True,timeout=200,env=dict(os.environ,CHIVESMCP_HOME=directory,
            CHIVESMCP_AGENT='codex',CHIVES_TEST_PLAN_PORT=str(server.server_port),
            CHIVESMCP_HUB=f'http://127.0.0.1:{server.server_port}'))
        if json.loads(report.read_text(encoding='utf-8'))['numPassedTests']!=1:
            raise RuntimeError('Expected one live planning test to pass')
        print('PASS: 6 decisions, 1 metered call, retry blocked, anonymous market read verified')
    finally:
        server.shutdown()
        thread.join()
