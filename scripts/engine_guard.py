"""Run one local engine while the supervisor holds its private stdin pipe."""
import os
import runpy
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path


def watch():
    try:
        while os.read(0, 1):
            pass
    except OSError:
        pass
    if os.name == "posix" and os.getpgrp() == os.getpid():
        os.killpg(os.getpid(), signal.SIGTERM)
        time.sleep(5)
        os.killpg(os.getpid(), signal.SIGKILL)
    elif os.name == "nt":
        utility = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/taskkill.exe"
        try:
            subprocess.run([str(utility), "/PID", str(os.getpid()), "/T", "/F"],
                           timeout=5, creationflags=subprocess.CREATE_NO_WINDOW)
        except (OSError, subprocess.SubprocessError):
            pass
    os._exit(1)


if __name__ == "__main__":
    module = sys.argv.pop(1)
    if module not in {"chives_radar", "chives_compass", "chives_signals", "chives_strategy"}:
        raise SystemExit("Unknown engine")
    threading.Thread(target=watch, daemon=True).start()
    runpy.run_module(module, run_name="__main__", alter_sys=True)
