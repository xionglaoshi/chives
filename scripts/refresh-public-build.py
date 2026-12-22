"""Refresh the Mac-served production UI when frontend inputs change."""
from pathlib import Path
import fcntl
import hashlib
import subprocess

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "apps/web"
STAMP = ROOT / "runtime/public-build.inputs"
INDEX = ROOT / "runtime/public-dist/index.html"
roots = [ROOT / "scripts/build-public.sh", WEB / "src", WEB / "public", WEB / "index.html", WEB / "vite.config.ts",
         WEB / "package.json", ROOT / "config/ask-ai-prompts.json", ROOT / "config/fund-strategies.json",
         ROOT / "pnpm-lock.yaml", ROOT / "packages/chives-ui/src",
         ROOT / "apps/server/src/bots/pixel-icons.ts", ROOT / "INSTALL.md",
         ROOT / "docs/设置中心.md", ROOT / "docs/专家内核与配置.md", ROOT / "docs/投研工具.md", ROOT / "docs/strategy/guides",
         ROOT / "packages/chives-terminal/chives_terminal/command-reference.json",
         ROOT / "packages/chives-terminal/chives_terminal/workbench-content.json",
         ROOT / "config/builtin-plugins.json", ROOT / "config/market-public.json"]


def fingerprint():
    digest = hashlib.sha256()
    for root in roots:
        paths = sorted(root.rglob("*")) if root.is_dir() else [root]
        for path in paths:
            if path.is_file() and path.name != ".DS_Store":
                digest.update(str(path.relative_to(ROOT)).encode())
                digest.update(b"\0")
                digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


# Concurrent page loads share a single build. An edit during a build triggers
# another build before the waiting page is allowed to load.
with STAMP.with_suffix(".lock").open("w") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    current = fingerprint()
    while not INDEX.is_file() or not STAMP.is_file() or STAMP.read_text() != current:
        subprocess.run(["/bin/bash", str(ROOT / "scripts/build-public.sh")], check=True)
        latest = fingerprint()
        if latest == current:
            STAMP.write_text(current)
            break
        current = latest
