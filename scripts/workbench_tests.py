"""Run server and browser unit suites in a temporary source tree, including from a ZIP."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from release import target

ROOT = Path(__file__).resolve().parents[1]


def sources():
    manifest = ROOT/'FILES.json'
    if manifest.is_file() and not (ROOT/'.git').exists():
        return list(json.loads(manifest.read_bytes())['files'])
    if not (ROOT/'.git').exists():
        raise SystemExit('请在 Git 工作区或含 FILES.json 的发行目录运行。')
    names = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().strip('\0').split('\0')
    return [name for name in names if name != '.github/workflows/platform-instance.yml']


def run():
    if not __debug__:
        raise SystemExit('Run without -O')
    packages = sys.argv[1:] or ['server', 'web']
    if any(name not in ('server', 'web') for name in packages):
        raise SystemExit('Usage: python scripts/workbench_tests.py [server] [web]')
    sys.path.insert(0, str(ROOT))
    from start import resolve_node
    from install import package_command
    node = resolve_node()
    if not node:
        raise SystemExit('Node not found')
    with tempfile.TemporaryDirectory(prefix='cmtest-',dir='/tmp' if os.name=='posix' and Path('/tmp').is_dir() else None) as folder:
        base = Path(folder).resolve()
        if re.search(r'[?#]|%[a-fA-F0-9]{2}', str(base)):
            raise SystemExit('请将 TEMP 或 TMPDIR 指向不含 URL 特殊字符的临时目录。')
        work = base/'source'
        for name in sources():
            src = target(ROOT, name)
            dest = work/name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
        builder = ROOT/'runtime/builder/node_modules/pnpm/bin/pnpm.cjs'
        cmd = [node, builder] if builder.is_file() else package_command(node, 'pnpm')
        if not cmd or not (ROOT/'.pnpm-store').is_dir():
            raise SystemExit('请先运行 install.py build 准备本机依赖。')
        subprocess.run([*cmd, 'install', '--offline', '--ignore-scripts', '--frozen-lockfile',
                        '--store-dir', ROOT/'.pnpm-store'], cwd=work, check=True)
        subprocess.run([*cmd, '-r', '--filter', './packages/acp-client', '--filter',
                        './packages/chives-mcp', '--filter', './apps/server', 'run', 'build'],
                       cwd=work, check=True)
        paths = sorted(path/'src' if (path/'src').is_dir() else path for path in (work/'packages').iterdir() if path.is_dir())
        home = base/'home'
        home.mkdir()
        import site
        env = {k:v for k,v in os.environ.items() if k.upper() in {
            'PATH','LANG','SYSTEMROOT','WINDIR','PATHEXT','COMSPEC','HTTP_PROXY','HTTPS_PROXY','NO_PROXY'}}
        env.update(HOME=str(home), USERPROFILE=str(home), TMPDIR=str(base), TEMP=str(base), TMP=str(base),
                   PYTHONUSERBASE=site.getuserbase(), PYTHONPATH=os.pathsep.join(map(str,paths)), PYTHONUTF8='1',
                   CALENDAR_PYTHON=sys.executable, CI='1', CHIVES_TEST_NO_DESKTOP='1')
        result = 0
        for name in packages:
            status = subprocess.run([node, 'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=3', '--no-color'],
                                    cwd=work/'apps'/name, env=env)
            result = result or status.returncode
        return result


if __name__ == '__main__':
    sys.exit(run())
