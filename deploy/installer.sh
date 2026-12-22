#!/usr/bin/env bash
set -euo pipefail
target="${HOME:?}/.chives"
if [[ -e "$target" || -L "$target" ]]; then
  echo "已有 $target，请先按 INSTALL.md 备份并检查版本，安装器不会覆盖。" >&2
  exit 1
fi
command -v git >/dev/null || { echo "请先安装 Git"; exit 1; }
py=$(command -v python3.12 || command -v python3)
"$py" -c 'import sys; assert sys.version_info >= (3, 11), "需要 Python 3.11 或更新版本"'
git clone --branch main --single-branch https://github.com/xionglaoshi/chives.git "$target"
cd "$target"
exec "$py" install.py
