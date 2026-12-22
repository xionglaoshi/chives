"""Synthetic quotes and exchange clock. Use a disposable loopback ledger only."""
from pathlib import Path
import os, subprocess, sys, tempfile, threading
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from hub.server import Server

with tempfile.TemporaryDirectory() as directory, Server(0,Path(directory)/'events.sqlite') as server:
    thread=threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    try:
        for zone,mode in [('Asia/Shanghai','normal'),('America/Los_Angeles','interrupted'),
                          ('Europe/London','offline')]:
            subprocess.run(['node','--import','tsx',root/'tests/market_rules.ts',str(server.server_port),mode],
                           cwd=root/'apps/server',check=True,timeout=60,env=dict(os.environ,TZ=zone))
    finally:
        server.shutdown()
        thread.join()
