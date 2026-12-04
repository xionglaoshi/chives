#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export CHIVES_DATA_DIR="$PWD/user-data"
mechanical_dir="$PWD/public-data/mechanical-cache"
if [[ -d "$PWD/data" && ! -d "$CHIVES_DATA_DIR" ]] &&
  ! compgen -G "$PWD/runtime/data-migration-*/active" >/dev/null; then
  export CHIVES_DATA_DIR="$PWD/data"
  mechanical_dir="$PWD/data"
fi
export DSH_FINANCE_HOME="$CHIVES_DATA_DIR/dsh"
export DSH_FINANCE_OVERLAY="" CHIVES_PAPER_STATE_DIR="$CHIVES_DATA_DIR/paper"
export CN_DAILY_STORE_DB="$mechanical_dir/marketdata/daily.sqlite"
export CHIVES_HARNESS=dsh
mkdir -p "$PWD/runtime/tmp"
export TMPDIR="$PWD/runtime/tmp/" npm_config_cache="$PWD/runtime/npm-cache"
export DSH_HOME="$DSH_FINANCE_HOME" CALENDAR_PYTHON="$PWD/.venv/bin/python"
export PLAYWRIGHT_BROWSERS_PATH="$PWD/runtime/ms-playwright/browsers"
export PATH="$HOME/.local/bin:$HOME/.agents/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
trap 'bash scripts/chives.sh stop --engines; exit' TERM INT
export CHIVES_SHARED_FRONTEND=1
# launchd can start the GUI job and the boot service during the same login.
"$PWD/.venv/bin/python" - "$PWD" <<'PYLOCK'
import fcntl, pathlib, subprocess, sys
root=pathlib.Path(sys.argv[1])
with (root/'runtime/workbench-start.lock').open('a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX)
    subprocess.run(['/bin/bash',str(root/'scripts/chives.sh'),'start','--engines'],cwd=root,check=True)
PYLOCK
if [[ ${1:-} == once ]]; then exit 0; fi
while :; do sleep 5 & wait $!; done
