"""Opt-in real Chinese opening observation. Private temporary accounts and loopback hub only."""
import argparse
import json
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from hub.server import Server

def main():
    parser=argparse.ArgumentParser()
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--session',action='store_true',help='observe real opening through settlement')
    modes.add_argument('--intraday',action='store_true',help='seed simulated holdings, observe live until settlement')
    modes.add_argument('--sample',action='store_true',help='verify one intraday cycle with seeded holdings')
    modes.add_argument('--observe',action='store_true',help='wait for today’s 09:30–09:35 Beijing session')
    args=parser.parse_args()
    mode=next((name for name,value in vars(args).items() if value),'prepare')
    instance=json.loads((ROOT/'runtime/instance.json').read_bytes())
    with tempfile.TemporaryDirectory(prefix='opening ') as tmp, Server(0,Path(tmp)/'qa.sqlite') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            subprocess.run(['node','--import','tsx','--input-type=module','-e',
                (ROOT/'tests/opening-session.mjs').read_text(encoding='utf8'),
                tmp,str(instance['gateway']),str(hub.server_port),mode],
                cwd=ROOT/'apps/server',check=True,timeout=61200)
        except subprocess.CalledProcessError as exc:
            raise SystemExit(exc.returncode) from None
        finally:
            hub.shutdown()
            thread.join()

if __name__=='__main__':
    main()
