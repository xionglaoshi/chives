"""GitHub release installer and local Chives service supervisor (CPython 3.12)."""
from __future__ import annotations

from contextlib import closing, contextmanager
import getpass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

NODE_VERSION = "26.9.0"
WINDOWS = os.name == "nt"
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PORTS = {"gateway": 8868, "strategy": 8869, "server": 8880, "web": 8888,
         "watch": 8865, "market": 8866, "hub": 8867}


LOG = None
CURRENT = "检查依赖"


def stage(n, label):
    global CURRENT
    CURRENT = label
    print(f"\n  [{n}/6] [{'#'*(n-1)}{'-'*(7-n)}] {(n-1)*100//6}%  {label}", flush=True)


def run(*args, cwd, env, label=None):
    label = label or CURRENT
    start_time = time.monotonic()
    with LOG.open('ab') as out:
        out.write(('\n--- '+label+' ---\n').encode())
        out.flush()
        print(f"    {label}…",flush=True)
        with subprocess.Popen([str(arg) for arg in args],cwd=cwd,env=env,stdout=out,stderr=out) as child:
            while True:
                try:
                    result = child.wait(timeout=8)
                    break
                except subprocess.TimeoutExpired:
                    print(f'    {label} · 已用 {int(time.monotonic()-start_time)} 秒',flush=True)
            if result:
                with LOG.open('rb') as details:
                    details.seek(max(0,details.seek(0,2)-4096))
                    lines = [ln.strip() for ln in details.read().decode('utf-8','replace').splitlines() if ln.strip()]
                    if lines:
                        print('    '+lines[-1][:240],file=sys.stderr)
                raise RuntimeError(f'{label}失败（退出码 {result}）。详细日志 {LOG}')
    print(f'    ✓ {label}',flush=True)

def workspace_directory(root):
    workspace = root / "workspace"
    if storage_directories(root)[0].name == "user-data" or (workspace / "bots").is_dir():
        return workspace
    old_bots = root / "data/bots"
    if old_bots.is_dir() and any((bot / "workspace").is_dir() for bot in old_bots.iterdir()):
        return None
    return workspace


def storage_directories(root):
    user = root / "user-data"
    legacy = root / "data"
    if legacy.is_dir() and not user.is_dir() and not any((root / "runtime").glob("data-migration-*/active")):
        return legacy, legacy
    return user, root / "public-data/mechanical-cache"


def runtime(root, release):
    config = json.loads((release / "runtime-paths.json").read_text(encoding="utf-8"))
    node, npx = Path(config["node"]), Path(config["npx"])
    python = release / (".venv/Scripts/python.exe" if WINDOWS else ".venv/bin/python")
    env = os.environ.copy()
    for key in ("CHIVES_INSTALL_CODE", "CHIVES_SETUP_PROXY"):
        env.pop(key, None)
    env.setdefault("HOME", str(Path.home()))
    user, mechanical = storage_directories(root)
    temporary = root / "runtime/tmp"
    temporary.mkdir(parents=True, exist_ok=True)
    env.update({
        "PYTHONUTF8": "1", "CALENDAR_PYTHON": str(python),
        "TMPDIR": str(temporary), "TMP": str(temporary), "TEMP": str(temporary),
        "PIP_CACHE_DIR": str(root / "cache/pip"),
        "PATH": os.pathsep.join([str(node.parent), str(python.parent), env.get("PATH", "")]),
        "CHIVES_DATA_DIR": str(user), "DSH_HOME": str(user / "dsh"),
        "DSH_FINANCE_HOME": str(user / "dsh"), "DSH_FINANCE_OVERLAY": "",
        "CHIVES_HARNESS": "dsh", "CHIVES_PAPER_STATE_DIR": str(user / "paper"),
        "CN_DAILY_STORE_DB": str(mechanical / "marketdata/daily.sqlite"),
        "PLAYWRIGHT_BROWSERS_PATH": str(release / "runtime/ms-playwright/browsers"),
        "npm_config_cache": config.get("npm_cache", str(release / "offline/npm")), "CHIVES_NPX_JS": str(npx),
    })
    env.pop("DSH_FINANCE_PROFILE_DIR", None)
    if user.name == "user-data":
        env["DSH_FINANCE_PROFILE_DIR"] = str(user / "profile")
    env.pop("CHIVES_WORKSPACE_DIR", None)
    workspace = workspace_directory(root)
    if workspace is not None:
        env["CHIVES_WORKSPACE_DIR"] = str(workspace)
    if config.get("dsh_js"):
        env["CHIVES_DSH_JS"] = config["dsh_js"]
    if (release / "runtime/ms-playwright/use-private-libs").is_file():
        libs = str(release / "runtime/ms-playwright/browser-libs")
        env["LD_LIBRARY_PATH"] = os.pathsep.join(filter(None, [libs, env.get("LD_LIBRARY_PATH")]))
    return node, python, env


def patch_once(path, old, new):
    text = path.read_text(encoding="utf-8")
    if new in text:
        return
    if old not in text:
        raise RuntimeError(f"最新版的跨平台适配需要更新: {path.name}")
    path.write_text(text.replace(old, new), encoding="utf-8")


def portable_paths(release, python, *, direct_dsh=False):
    wrapper = release / "mcp-cwd.py"
    wrapper.write_text(
        "import os,subprocess,sys\nos.chdir(sys.argv[1])\nraise SystemExit(subprocess.call(sys.argv[2:]))\n",
        encoding="utf-8",
    )
    for overlay in (release / "overlays").glob("*.cordis.yml"):
        text = overlay.read_text(encoding="utf-8")
        def replace(match):
            field, relative = match.groups()
            if field == "command: ":
                leaf = relative.rsplit("/", 1)[-1]
                path = python if leaf == "python" else python.with_name(leaf + (".exe" if WINDOWS else ""))
            else:
                path = release / (relative or "")
            return field + json.dumps(str(path), ensure_ascii=False)
        text = re.sub(r"(command: |cwd: |name: |- )/Users/xiong/\.chives(?:/([^\r\n]+))?", replace, text)
        overlay.write_text(text, encoding="utf-8")
    for gateway in (release / "gateways").glob("*/config.yaml"):
        text = gateway.read_text(encoding="utf-8")
        text = re.sub(r"command: /Users/xiong/\.agents/venvs/chives/bin/python",
                      lambda _: "command: " + json.dumps(str(python), ensure_ascii=False), text)
        text = re.sub(r"command: /Users/xiong/\.chives/(?:[^\r\n]*/)?\.venv/bin/([^\r\n]+)",
                      lambda m: "command: " + json.dumps(str(python.with_name(m[1] + (".exe" if WINDOWS else ""))), ensure_ascii=False), text)
        text = re.sub(r"(cwd: |\[)/Users/xiong/\.chives/([^\r\n\]]+)",
                      lambda m: m[1] + json.dumps(str(release / m[2]), ensure_ascii=False), text)
        gateway.write_text(text, encoding="utf-8")
    dsh = release / "apps/server/src/harness/dsh.ts"
    patch_once(dsh, "command: '/bin/sh',\n        args: ['-c', 'cd \"$0\" && exec \"$@\"', overlay.cwd, overlay.command, ...args],",
               "command: process.env.CALENDAR_PYTHON!,\n        args: [join(repoRoot, 'mcp-cwd.py'), overlay.cwd, overlay.command, ...args],")
    if direct_dsh:
        pinned = json.dumps(json.loads((release/"runtime-paths.json").read_text()).get("dsh_version") or (release/"config/dsh-version").read_text().strip())
        patch_once(dsh, "    command: 'npx',\n    args: [\n      '-y',\n      '@deepseek-ai/dsh@'+selectedVersion(options.dataDir),",
                   "    command: process.execPath,\n    args: [\n      ...(selectedVersion(options.dataDir) === "+pinned+
                   " ? [process.env.CHIVES_DSH_JS!] : [process.env.CHIVES_NPX_JS!, '-y', '@deepseek-ai/dsh@'+selectedVersion(options.dataDir)]),")
    else:
        patch_once(dsh, "    command: 'npx',\n    args: [\n      '-y',",
                   "    command: process.execPath,\n    args: [\n      process.env.CHIVES_NPX_JS!,\n      '-y',")
        version = (release / "config/dsh-version").read_text().strip()
        patch_once(dsh, "      process.env.CHIVES_NPX_JS!,\n      '-y',",
                   "      process.env.CHIVES_NPX_JS!,\n      ...(selectedVersion(options.dataDir) === " +
                   json.dumps(version) + " ? ['--offline'] : []),\n      '-y',")
    for name in ("app.ts", "settings/channels.ts", "settings/profile-excerpt.ts"):
        file = release / "apps/server/src" / name
        text = file.read_text(encoding="utf-8")
        text, changed = re.subn(
            r"(join(?:Path)?\((?:userHome|homedir)\(\),\s*'\.agents/venvs/chives/bin/python'\))",
            r"(process.env.CALENDAR_PYTHON ?? \1)",
            text,
        )
        if not changed and "CALENDAR_PYTHON" not in text:
            raise RuntimeError(f"最新版的 Python 路径适配需要更新: {name}")
        file.write_text(text, encoding="utf-8")
    if WINDOWS:
        site_packages = release / ".venv/Lib/site-packages"
        (site_packages / "fcntl.py").write_text(
            """import errno
import msvcrt
import os
import time

LOCK_EX, LOCK_NB, LOCK_UN = 2, 4, 8

def flock(file, operation):
    fd = file if isinstance(file, int) else file.fileno()
    position = os.lseek(fd, 0, os.SEEK_CUR)
    try:
        os.lseek(fd, 0, os.SEEK_SET)
        if operation == LOCK_UN:
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            return
        while True:
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                return
            except OSError as exc:
                if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                    raise
                if operation & LOCK_NB:
                    raise BlockingIOError(errno.EAGAIN, "file lock busy") from exc
                time.sleep(0.1)
    finally:
        os.lseek(fd, position, os.SEEK_SET)
""",
            encoding="utf-8",
        )
        for name in ("holdings.ts", "portfolio.ts"):
            path = release / "apps/server/src/dashboard" / name
            path.write_text(re.sub(r"'\.venv',\s*'bin',\s*'python'", "'.venv', 'Scripts', 'python.exe'",
                                   path.read_text(encoding="utf-8")), encoding="utf-8")
        browser = release / "packages/scrape-mcp/src/scrape_mcp/private_browser.py"
        patch_once(browser, 'python_dir / "playwright/driver/node"', 'python_dir / "playwright/driver/node.exe"')


def healthy(name):
    path = {"web": "/", "server": "/api/health"}.get(name, "/health")
    try:
        with HTTP.open(f"http://127.0.0.1:{PORTS[name]}{path}", timeout=1) as response:
            return response.status == 200
    except OSError:
        return False


def service_specs(release, node, python, user):
    packages = release / "packages"
    apps = release / "apps"
    specs = {
        "gateway": (packages / "chives-data", [python, "-m", "chives_data", "serve", "--host", "127.0.0.1", "--port", "8868"]),
        "strategy": (packages / "chives-strategy", [python, "-m", "chives_strategy", "--host", "127.0.0.1", "--port", "8869"]),
        # Load TypeScript directly so the tsx CLI does not need an IPC socket
        # under the installation path (macOS limits Unix socket path length).
        "server": (apps / "server", [node, "--import", "tsx", "src/main.ts"]),
        "web": (apps / "web", [node, apps / "web/node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", "8888", "--strictPort"]),
    }
    for name, package, module, config in (
        ("watch", "chives-radar", "chives_radar", release / "config/watch.yaml"),
        ("market", "chives-compass", "chives_compass", packages / "chives-compass/config.example.yaml"),
        ("hub", "chives-signals", "chives_signals", packages / "chives-signals/config.example.yaml"),
    ):
        output = user / "watch-engine" if name == "watch" else release / "runtime" / name
        args = [python, "-m", module, "--config", config, "--out-dir", output]
        if name == "hub":
            args += ["--db-path", user / "hub/hub.db"]
        if name == "market":
            args += ["--db-path", user.parent / "public-data/mechanical-cache/market/market.db"]
        specs[name] = (packages / package, args)
    return specs


def stop_component(child):
    if WINDOWS:
        subprocess.run(["taskkill", "/pid", str(child.pid), "/t", "/f"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()


def supervise(root, release):
    shutdown = root / "stop"
    restart = root / "restart-request"
    try:
        while not shutdown.exists():
            supervise_cycle(root, release, shutdown, restart)
            restart.unlink(missing_ok=True)
    finally:
        restart.unlink(missing_ok=True)
        (root / "running").unlink(missing_ok=True)


def startup_error(log, offset=0):
    """Only read this launch. Do not dump full logs or environment values."""
    try:
        with log.open("rb") as stream:
            stream.seek(max(offset, stream.seek(0, os.SEEK_END) - 16384))
            lines = stream.read().decode("utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    for line in reversed(lines):
        if "EPERM" in line and "symlink" in line:
            return "Windows 拒绝创建符号链接（EPERM symlink），请更新 Chives 或检查目录权限。"
        if re.match(r"^(?:[\w.]*Error|[\w.]*Exception):", line):
            return line[:400]
    return ""


def supervise_cycle(root, release, shutdown, restart):
    node, python, env = runtime(root, release)
    logs = root / "logs"
    data = Path(env["CHIVES_DATA_DIR"])
    if (data.parent / (".chives-backup-" + data.name) / "pending").is_dir():
        subprocess.run([str(python), str(release / "scripts/workbench-backup.py"),
                        str(release), str(data), "apply"], env=env, check=True)
    specs = service_specs(release, node, python, data)
    children = {}
    failures = dict.fromkeys(specs, 0)
    offsets = {}

    def start_component(name):
        cwd, args = specs[name]
        component_env = {**env, "CHIVES_SUPERVISOR_RESTART_FILE": str(restart)} if name == "server" else env
        with (logs / f"{name}.log").open("ab") as stream:
            offsets[name] = stream.tell()
            children[name] = subprocess.Popen(
                [str(arg) for arg in args], cwd=cwd, env=component_env,
                stdin=subprocess.DEVNULL, stdout=stream, stderr=stream,
                start_new_session=not WINDOWS,
            )

    try:
        for name in specs:
            start_component(name)
            for _ in range(330 if name == "server" and market_configured(release) else 120):
                if children[name].poll() is not None or shutdown.exists():
                    log = logs / (name + ".log")
                    reason = startup_error(log, offsets[name])
                    raise RuntimeError(f"{name} 启动失败（退出码 {children[name].returncode}） {reason} 日志 {log}")
                if healthy(name):
                    break
                time.sleep(1)
            else:
                raise RuntimeError(f"{name} 健康检查超时")
        (root / "ready").write_text(release.name)
        while not shutdown.exists() and not restart.exists():
            for name in specs:
                if shutdown.exists() or restart.exists():
                    break
                child = children.get(name)
                exit_code = child.poll() if child is not None else None
                if child is not None and exit_code is None and healthy(name):
                    failures[name] = 0
                    continue
                failures[name] += 1
                if child is not None and exit_code is None and failures[name] < 3:
                    continue
                with (logs / f"{name}.log").open("a", encoding="utf-8") as stream:
                    stream.write(f"Chives supervisor restarting {name} (exit={exit_code}).\n")
                if child is not None:
                    stop_component(child)
                    del children[name]
                try:
                    start_component(name)
                except OSError as error:
                    with (logs / f"{name}.log").open("a", encoding="utf-8") as stream:
                        stream.write(f"Chives supervisor could not start {name}: {error}\n")
                failures[name] = 0
            for _ in range(30):
                if shutdown.exists() or restart.exists():
                    break
                time.sleep(1)
    finally:
        (root / "ready").unlink(missing_ok=True)
        for child in reversed(list(children.values())):
            stop_component(child)


@contextmanager
def command_lock(root):
    # The OS releases this lock even when a terminal or installer is interrupted.
    with (root / "service.lock").open("a+b") as handle:
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        try:
            if WINDOWS:
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError("另一个 Chives 启停命令正在执行，请稍后重试") from exc
        yield


def stop_service(root):
    running = root / "running"
    if not running.exists():
        return
    (root / "stop").touch()
    for _ in range(120):
        if not running.exists():
            return
        time.sleep(0.5)
    # A power loss can leave a marker with no supervisor or services left.
    for port in PORTS.values():
        with socket.socket() as stream:
            if stream.connect_ex(("127.0.0.1", port)) == 0:
                raise RuntimeError(f"服务仍在退出，请查看 {root / 'logs/supervisor.log'}")
    running.unlink(missing_ok=True)
    (root / "ready").unlink(missing_ok=True)


def migrate_release_engine_state(root, release, previous):
    marker = root / "runtime/engine-state-migrated"
    if marker.is_file():
        return
    releases = root / "releases"
    if previous and Path(previous).name == previous and previous not in (".", ".."):
        old = releases / previous
    else:
        candidates = [path for path in releases.iterdir()
                      if path != release and (path / ".installed").is_file()
                      and ((path / "runtime/watch").is_dir()
                           or (path / "runtime/hub/hub.db").is_file()
                           or (path / "runtime/market/market.db").is_file())]
        if len(candidates) > 1:
            print("    保留多份旧引擎状态，待核对来源后迁移。", flush=True)
        old = candidates[0] if len(candidates) == 1 else None
    if old is not None and old.is_dir():
        user, _ = storage_directories(root)
        state = user / "watch-engine"
        if (old / "runtime/watch").is_dir():
            state.mkdir(parents=True, exist_ok=True)
            for name in ("alerts.jsonl", "polls.jsonl", "state.json", "plans.runtime.json",
                         "watchlist.runtime.json", "ai-estimates.json", "rules.runtime.json"):
                source, target = old / "runtime/watch" / name, state / name
                if source.is_file() and not source.is_symlink() and not target.exists():
                    temporary = target.with_suffix(target.suffix + ".migrating")
                    shutil.copy2(source, temporary)
                    temporary.replace(target)

        databases = (
            (old / "runtime/hub/hub.db", user / "hub/hub.db"),
            (old / "runtime/market/market.db", root / "public-data/mechanical-cache/market/market.db"),
        )
        for source, target in databases:
            if not source.is_file() or source.is_symlink() or target.exists():
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_suffix(".migrating")
            with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as current:
                with closing(sqlite3.connect(temporary)) as migrated:
                    current.backup(migrated)
            temporary.replace(target)

    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()


def prior_service_release(root):
    for marker in (root / "ready", root / "runtime/last-service-release"):
        if marker.is_file():
            name = marker.read_text(encoding="utf-8").strip()
            if name and Path(name).name == name and name not in (".", ".."):
                return name
    return ""


def remember_service_release(root, name):
    marker = root / "runtime/last-service-release"
    marker.parent.mkdir(parents=True, exist_ok=True)
    temporary = marker.with_suffix(".pending")
    temporary.write_text(name + "\n", encoding="utf-8")
    temporary.replace(marker)


class MarketLoginError(RuntimeError):
    pass


def market_configured(release):
    return bool(os.environ.get("CHIVES_HUB_CONFIG") or (release / "config/official-hub.json").is_file())


def market_preflight(root, release):
    if not market_configured(release):
        return
    message = "    请在系统浏览器完成 Chives 登录，验证后再切换服务。"
    try:
        print(message, flush=True)
    except UnicodeEncodeError:
        print("    Complete Chives sign-in in your browser before switching services.", flush=True)
    try:
        node, _, env = runtime(root, release)
        subprocess.run([str(node), str(release / "market/bootstrap.mjs"), str(release)],
                       cwd=release, env=env, check=True, timeout=300)
    except (OSError, subprocess.SubprocessError, RuntimeError, KeyboardInterrupt) as error:
        raise MarketLoginError("市场登录未完成，未切换工作台") from error


def control(root, release, action):
    with command_lock(root):
        ready = root / "ready"
        if action == "open" and (root / "running").exists() and ready.exists():
            if healthy("server") and healthy("web"):
                return
        if action != "stop":
            market_preflight(root, release)
        previous = prior_service_release(root)
        if previous:
            remember_service_release(root, previous)
        stop_service(root)
        if action != "stop":
            migrate_release_engine_state(root, release, previous)
            cutover = None
            command = None
            old = root / "releases" / previous
            legacy = root / "user-data/funds"
            runner = release / "scripts/cutover-fund-bots.mjs"
            if (previous and Path(previous).name == previous and previous != release.name
                    and (old / "bots").is_dir() and runner.is_file() and legacy.is_dir()
                    and any(not (root / "bots" / entry.parent.name / "identity.json").exists()
                            for entry in legacy.glob("*/account.json"))):
                node, _, env = runtime(root, release)
                command = [str(node), str(runner)]
                prepared = subprocess.run([*command, "prepare", str(root), str(old)],
                                          cwd=release, env=env, check=True, text=True, capture_output=True)
                cutover = prepared.stdout.strip()
            try:
                if cutover:
                    subprocess.run([*command, "apply", cutover], cwd=release, env=env, check=True)
                start(root, release)
                remember_service_release(root, release.name)
            except BaseException:
                if cutover:
                    stop_service(root)
                    # Reversal refuses to restore stale balances if the new process wrote any trade.
                    subprocess.run([*command, "revert", cutover], cwd=release, env=env, check=True)
                raise


def start(root, release):
    running = root / "running"
    stop = root / "stop"
    stop.unlink(missing_ok=True)
    for port in PORTS.values():
        with socket.socket() as stream:
            if stream.connect_ex(("127.0.0.1", port)) == 0:
                raise RuntimeError(f"本机端口 {port} 已被占用")
    (root / "restart-request").unlink(missing_ok=True)
    running.touch(exist_ok=False)
    runner = release / "install.py"
    _, python, _ = runtime(root, release)
    options = {"creationflags": 0x00000008 | 0x00000200} if WINDOWS else {"start_new_session": True}
    log = root / "logs/supervisor.log"
    try:
        with log.open("wb") as handle:
            launch_env = {k:v for k,v in os.environ.items() if k not in ("CHIVES_INSTALL_CODE", "CHIVES_SETUP_PROXY")}
            child = subprocess.Popen([str(python), "-X", "utf8", str(runner), str(root), str(release)], cwd=release, env=launch_env,
                                     stdin=subprocess.DEVNULL, stdout=handle, stderr=handle, **options)
    except BaseException:
        running.unlink(missing_ok=True)
        raise
    for elapsed in range(540 if market_configured(release) else 240):
        if elapsed % 8 == 0:
            print(f"    等待本地服务就绪 · {elapsed} 秒",flush=True)
        if child.poll() is not None:
            try:
                with log.open("rb") as stream:
                    stream.seek(max(0, stream.seek(0, os.SEEK_END) - 4096))
                    lines = stream.read().decode("utf-8", errors="replace").strip().splitlines()
            except OSError:
                lines = []
            detail = lines[-1][:700] if lines else f"监控进程退出码 {child.returncode}"
            raise RuntimeError(f"启动失败 · {detail}\n监控日志 {log}")
        if (root / "ready").exists() and all(healthy(name) for name in PORTS):
            return
        time.sleep(1)
    stop.touch()
    raise RuntimeError(f"启动超时，请检查 {log}")



def check_output(*args, env=None):
    try:
        return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=10, env=env).strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def find_node(platform_id):
    node = shutil.which("node")
    npm = shutil.which("npm.cmd" if WINDOWS else "npm")
    if node and npm:
        actual = check_output(node, "-p", "process.versions.node+' '+process.arch")
        # npm can be managed independently of node, especially with nvm and Volta.
        prefix = check_output(npm, "root", "-g")
        if prefix:
            npx = Path(prefix) / "npm/bin/npx-cli.js"
            npm_cli = npx.with_name("npm-cli.js")
            if (re.fullmatch(r"26\.\d+\.\d+ " + platform_id.split("-")[1], actual)
                    and npx.is_file() and check_output(node, npm_cli, "--version")
                    and check_output(node, npx, "--version")):
                print(f"    ✓ 复用 Node.js {actual} 和 npm {check_output(node, npm_cli, '--version')}", flush=True)
                return Path(node).resolve(), npx.resolve()
    print(f"    将补装 Node.js {NODE_VERSION} 和配套 npm/npx（当前 Node 或 npm 缺失或版本不兼容）", flush=True)
    return None


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def get_asset(root, tag, name):
    base = f"https://github.com/xionglaoshi/chives/releases/download/{tag}/{name}"
    proxy = os.environ.get("CHIVES_SETUP_PROXY", "")
    curl = ["curl.exe" if WINDOWS else "curl", "-q", "--proto", "=https", "--proto-redir", "=https",
            "--noproxy", "localhost,127.0.0.1" if proxy else "*", "--connect-timeout", "8",
            "-fsSL", "--retry", "2", "--speed-time", "60", "--speed-limit", "1"]
    if proxy:
        curl += ["--proxy", proxy]
    checksum = subprocess.run([*curl, "--max-time", "45", base + ".sha256"], capture_output=True, text=True)
    match = re.fullmatch(r"([a-f0-9]{64}) ([1-9]\d*)\s*", checksum.stdout)
    if checksum.returncode or not match:
        raise RuntimeError(f"GitHub 缺少 {tag} 的 {name} 或完整校验信息")
    digest, size = match[1], int(match[2])
    folder = root / "cache/installer"
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / f"{digest}-{name}"
    if dest.is_file() and dest.stat().st_size == size and file_hash(dest) == digest:
        print(f"    ✓ 复用已校验的 {name}", flush=True)
        return dest
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        pending = Path(tmp) / name
        print(f"    {name} · {size/1048576:.1f} MiB", flush=True)
        with subprocess.Popen([*curl, "-o", str(pending), base]) as process:
            previous, tick = 0, time.monotonic()
            while process.poll() is None:
                try:
                    process.wait(timeout=0.5 if sys.stdout.isatty() else 5)
                except subprocess.TimeoutExpired:
                    pass
                count = pending.stat().st_size if pending.exists() else 0
                now = time.monotonic()
                fraction = min(20, 20*count//size)
                rate = max(0, count-previous) / max(now-tick, 0.001) / 1048576
                progress = f"    [{'#'*fraction}{'-'*(20-fraction)}] {min(100,count*100//size):3}% · {count/1048576:.1f} MiB · {rate:.2f} MiB/s"
                print(progress, end="\r" if sys.stdout.isatty() and process.poll() is None else "\n", flush=True)
                previous, tick = count, now
            if process.returncode:
                raise RuntimeError(f"{name} 下载中断，可重新运行向导")
        if pending.stat().st_size != size or file_hash(pending) != digest:
            raise RuntimeError(f"{name} 校验不匹配，已丢弃本次下载")
        pending.replace(dest)
    return dest


def assert_blank_application_archive(archive, prefix=None):
    user_roots = {"user", "profile", "data", "user-data", "public-data", "workspace", "credentials", "secrets", "logs"}
    feature_directories = {"chives-cache", "chives-build", "chives-features", "rankings", "stocks", "opportunity-board-data"}
    local_files = {
        ".credentials.yaml", "finance-portfolio.json", "watchlist.json", "market-news.json",
        "investor.json", "finance-profile.json", "finance-profile.md", "legacy-context.json",
        "interview-draft.json", "recent-memory.md", "account-settings.json",
        "plans.runtime.json", "rules.runtime.json", "watchlist.runtime.json", "ai-estimates.json",
    }
    local_suffixes = (".sqlite", ".sqlite3", ".db", ".sqlite-wal", ".sqlite-shm",
                      ".sqlite3-wal", ".sqlite3-shm", ".db-wal", ".db-shm", ".pem", ".key")
    public_files = {}
    published_catalog = None
    for entry in archive:
        parts = PurePosixPath(entry.name).parts
        if prefix is not None:
            if not parts or parts[0] != prefix:
                raise ValueError("源码快照包含应用目录之外的条目")
            parts = parts[1:]
        if not parts:
            continue
        root, name = parts[0].lower(), parts[-1].lower()
        shipped_runtime = root == "runtime" and (len(parts) == 1 or parts[1] == "ms-playwright")
        if (root in user_roots or root == "runtime" and not shipped_runtime
                or name in local_files
                or (root != "featured-data" and feature_directories.intersection(segment.lower() for segment in parts[:-1]))
                or name == ".env" or name.startswith(".env.") and name != ".env.example"
                or name.endswith(local_suffixes)):
            raise ValueError("应用发行包包含本机状态或凭据类型的文件")
        if root == "featured-data" and not entry.isdir():
            key = "/".join(parts[1:])
            if (key.startswith("rankings/") or not entry.isfile() or not re.fullmatch(r"catalog\.json|[a-z][a-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*\.json", key)
                    or entry.size > 32 * 1024 * 1024 or key in public_files):
                raise ValueError("特色数据包含有未授权文件")
            with archive.extractfile(entry) as stream:
                blob = stream.read()
            if key == "catalog.json":
                if published_catalog is not None:
                    raise ValueError("特色数据清单重复")
                published_catalog = json.loads(blob)
            else:
                public_files[key] = hashlib.sha256(blob).hexdigest()
                if key.startswith("stocks/"):
                    obj = json.loads(blob)
                    if (not re.fullmatch(r"stocks/\d{6}\.(SH|SZ|BJ)\.json", key)
                            or not isinstance(obj, dict) or obj.get("code") != key[7:-5]
                            or obj.keys() - {"code", "name", "asOf", "analysis", "strategy"}
                            or any(v is not None and not isinstance(v, str) for v in obj.values())):
                        raise ValueError("公共个股档案不能包含用户测算或其他私有字段")
    if public_files or published_catalog is not None:
        if not isinstance(published_catalog, dict) or published_catalog.get("schema") != 2:
            raise ValueError("特色数据包缺少有效清单")
        files = published_catalog.get("files")
        if (not isinstance(files, list) or len(files) != len(public_files)
                or {e["path"]: e["sha256"] for e in files} != public_files):
            raise ValueError("特色数据清单与发行文件不一致")




def extract_tar(path, target):
    with tarfile.open(path) as archive:
        archive.extractall(target, filter="data")


def unlock(payload, work, release):
    # These two modules come from the verified GitHub bootstrap for this architecture.
    sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
    import pyzipper
    code = os.environ.pop("CHIVES_INSTALL_CODE", None) or getpass.getpass("    Chives 安装码（输入时隐藏）: ")
    plain = work / "chives.tar.gz"
    try:
        with pyzipper.AESZipFile(payload) as sealed, sealed.open("chives.tar.gz", pwd=code.encode()) as src, plain.open("wb") as out:
            shutil.copyfileobj(src, out, 1024*1024)
    except (RuntimeError, ValueError, pyzipper.BadZipFile) as exc:
        raise RuntimeError("安装码不正确，或发行包损坏") from exc
    print("    ✓ 安装码验证通过，正在展开程序、浏览器和离线依赖…", flush=True)
    with tarfile.open(plain) as app:
        assert_blank_application_archive(app)
        app.extractall(release, filter="data")


BROWSER_CHECK = ("from playwright.sync_api import sync_playwright\n"
                 "from pathlib import Path, PurePosixPath\n"
                 "with sync_playwright() as p:\n"
                 " path=Path(p.chromium.executable_path); assert path.is_file(), path\n"
                 " b=p.chromium.launch(); print(b.version); b.close()")


def reuse_browser(release, candidates=()):
    runtime_dir = release / "runtime/ms-playwright"
    home = Path.home()
    default = (Path(os.environ.get("LOCALAPPDATA", home)) / "ms-playwright" if WINDOWS else
               home / "Library/Caches/ms-playwright" if sys.platform == "darwin" else
               Path(os.environ.get("XDG_CACHE_HOME", home / ".cache")) / "ms-playwright")
    candidates = [*candidates, default]
    if os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        candidates.insert(0, Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"]))
    cache = runtime_dir / "browsers"
    descriptors = json.loads((runtime_dir/"python/playwright/driver/package/browsers.json").read_text())
    for folder in candidates:
        if not folder.is_dir():
            continue
        env = dict(os.environ, PYTHONPATH=str(runtime_dir/"python"), PLAYWRIGHT_BROWSERS_PATH=str(folder))
        probe = subprocess.run([sys.executable, "-s", "-c", BROWSER_CHECK], env=env, capture_output=True)
        if probe.returncode:
            continue
        cache.mkdir()
        for item in descriptors["browsers"]:
            if item["name"] not in ("chromium", "chromium-headless-shell", "ffmpeg"):
                continue
            for rev in {item["revision"], *item.get("revisionOverrides", {}).values()}:
                part = folder / (item["name"].replace("-", "_")+"-"+rev)
                if part.is_dir():
                    shutil.copytree(part, cache / part.name, symlinks=not WINDOWS)
        # Recheck from the private path before trusting the copy (platform overrides may differ).
        probe = subprocess.run([sys.executable, "-s", "-c", BROWSER_CHECK],
                               env={**env, "PLAYWRIGHT_BROWSERS_PATH":str(cache)}, capture_output=True)
        if not probe.returncode:
            print("    ✓ 复用本机匹配且可启动的 Chromium", flush=True)
            return True
        shutil.rmtree(cache)
    return False


def prepare_browser(root, release, tag, platform_id):
    if reuse_browser(release):
        return
    runtime_dir = release / "runtime/ms-playwright"
    archive = get_asset(root, tag, f"browser-{platform_id}.tar.gz")
    extract_tar(archive, runtime_dir)


def link_projects(projects, release, env):
    for project in projects:
        link = project / ".venv"
        if WINDOWS:
            run("cmd.exe", "/d", "/c", "mklink", "/J", link, release / ".venv", cwd=release, env=env, label="链接 "+project.name)
        else:
            link.symlink_to(release / ".venv", target_is_directory=True)


def configure(root, release, base_python, node_pair):
    node, npx = node_pair
    (release / "runtime-paths.json").write_text(json.dumps({"node": str(node), "npx": str(npx)}), encoding="utf-8")
    _, python, env = runtime(root, release)
    offline = release / "offline"
    env.update(PIP_CONFIG_FILE=os.devnull, PIP_NO_INDEX="1", PIP_DISABLE_PIP_VERSION_CHECK="1",
               npm_config_offline="true", npm_config_audit="false", npm_config_fund="false",
               npm_config_manage_package_manager_versions="false", COREPACK_ENABLE_NETWORK="0", CI="true")
    run(base_python, "-I", "-m", "venv", release / ".venv", cwd=release, env=env, label="准备项目 Python 环境")
    pip = [python, "-I", "-m", "pip", "--isolated", "install", "--disable-pip-version-check",
           "--no-index", "--find-links", offline / "wheels"]
    projects = sorted(p.parent for p in (release / "packages").glob("*/pyproject.toml"))
    run(*pip, "hatchling", "editables", "setuptools", "wheel", cwd=release, env=env, label="安装离线构建工具")
    run(*pip, "--no-build-isolation", "qrcode[pil]", "cryptography>=42", "websockets>=15,<17",
        *(arg for p in projects for arg in ("-e", p)), cwd=release, env=env, label="安装并链接 Python 组件")
    run(python, "-I", "-m", "pip", "check", cwd=release, env=env, label="核对 Python 依赖")
    link_projects(projects, release, env)
    portable_paths(release, python)
    manager = json.loads((release / "package.json").read_text())["packageManager"].split("@")[1].split("+")[0]
    pnpm = shutil.which("pnpm.cmd" if WINDOWS else "pnpm")
    if pnpm and check_output(pnpm, "--version", env=env) == manager:
        command = [pnpm]
        print(f"    ✓ 复用本机 pnpm {manager}", flush=True)
    else:
        command = [node, offline / "pnpm/bin/pnpm.cjs"]
        print(f"    ✓ 使用随包 pnpm {manager}", flush=True)
    run(*command, "install", "--offline", "--ignore-scripts", "--frozen-lockfile", "--store-dir", offline / "store",
        cwd=release, env=env, label="从本地依赖库配置工作台")
    dsh = (release / "config/dsh-version").read_text().strip()
    run(node, npx, "--offline", "-y", f"@deepseek-ai/dsh@{dsh}", "--version", cwd=release, env=env, label="检查 DSH")
    browser_env = {**env, "PYTHONPATH": str(release / "runtime/ms-playwright/python")}
    try:
        run(python, "-s", "-c", BROWSER_CHECK, cwd=release, env=browser_env, label="启动 Chromium 自检")
    except RuntimeError:
        libs = release / "runtime/ms-playwright/browser-libs"
        if not sys.platform.startswith("linux") or not libs.is_dir():
            raise
        browser_env["LD_LIBRARY_PATH"] = os.pathsep.join(filter(None, [str(libs), env.get("LD_LIBRARY_PATH")]))
        run(python, "-s", "-c", BROWSER_CHECK, cwd=release, env=browser_env, label="使用随包 Linux 浏览器动态库复查")
        (libs.parent / "use-private-libs").touch()
    if (release / "scripts/user_archive.py").is_file():
        run(python, "scripts/user_archive.py", "--data", env["CHIVES_DATA_DIR"], "init", cwd=release, env=env, label="初始化共享用户档案")


def product_version(release):
    import runpy
    rules = runpy.run_path(str(release / "scripts/version.py"))
    version = rules["check"](release)
    print("    ✓ Chives "+version, flush=True)
    return rules["number"](version)


def activate(root, release):
    stage(6, "启动服务，检查工作台并注册 chives")
    target = product_version(release)
    prior = prior_service_release(root)
    if prior and Path(prior).name == prior and prior not in (".",".."):
        old = root / "releases" / prior / "VERSION"
        if old.is_file() and tuple(map(int,old.read_text().strip().split("."))) > target:
            raise ValueError("本机版本领先，禁止降级")
    previous = prior
    try:
        user, _ = storage_directories(root)
        (user / "dsh").mkdir(parents=True, exist_ok=True)
        control(root, release, "restart")
        _, python, _ = runtime(root, release)
        subprocess.run([python, release / "scripts/chives_cli.py", "release", "--register"], check=True)
    except MarketLoginError:
        raise
    except BaseException:
        # An upgrade may have stopped a working version. Use its own supervisor to restore it.
        if previous and Path(previous).name == previous and previous != release.name:
            old = root / "releases" / previous
            old_py = old / (".venv/Scripts/python.exe" if WINDOWS else ".venv/bin/python")
            if old_py.is_file():
                stop_code = "import runpy,sys,pathlib; r,p=map(pathlib.Path,sys.argv[1:]); runpy.run_path(str(p/'install.py'))['control'](r,p,'restart')"
                subprocess.run([old_py, "-c", stop_code, root, old], check=True)
        raise
    print("    ✓ [######] 100%  Chives 已启动 · http://127.0.0.1:8888/", flush=True)
    if not WINDOWS:
        print("    新终端输入 chives 或 chives web 打开工作台，在设置中停止服务。", flush=True)


def install(root, tag, platform_id):
    if (not re.fullmatch(r"installer-\d+(?:\.\d+)+", tag) or
            not re.fullmatch(r"(?:linux|windows|macos)-(?:x64|arm64)", platform_id)):
        raise RuntimeError("发行版或平台名称无效")
    global LOG
    (root / "logs").mkdir(parents=True, exist_ok=True)
    LOG = root / "logs/install.log"
    (root / "releases").mkdir(exist_ok=True)
    release = root / "releases" / f"{tag}-{platform_id}"
    if (root / ".git").exists() or (root / "package.json").exists():
        raise RuntimeError("安装目录已有源码检出")
    lock = root / ".installing"
    try:
        lock.mkdir()
    except FileExistsError:
        raise RuntimeError(f"已有安装正在运行。如上次被强制终止，请确认进程已退出再移走 {lock}") from None
    try:
        if (release / ".installed").is_file():
            _, python, _ = runtime(root, release)
            if not python.is_file() or not check_output(python, "-V"):
                raise RuntimeError(f"现有版本的 Python 无法启动，请检查 {release}")
            print("    ✓ 复用已验证的发行版")
            stage(4, "已复用本机解包结果")
            print("    ✓ 本版本已经安装")
            stage(5, "检查已有环境")
            node, _, _ = runtime(root, release)
            if not check_output(node, "-v"):
                raise RuntimeError(f"现有版本的 Node.js 无法启动，请检查 {node}")
            print("    ✓ 复用已配置的运行环境")
        else:
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                work = Path(tmp)
                node_pair = find_node(platform_id)
                node_archive = None if node_pair else get_asset(root, tag, f"node-{platform_id}.tar.gz")
                payload = get_asset(root, tag, f"chives-{platform_id}.zip")
                print("    ✓ 平台文件已校验", flush=True)
                stage(4, "验证安装码并解开 Chives")
                staging = work / "app"
                staging.mkdir()
                unlock(payload, work, staging)
                if release.exists():
                    raise RuntimeError(f"已有未完成的同名目录，请先移走 {release} 再重试")
                staging.rename(release)
                try:
                    if node_archive:
                        extract_tar(node_archive, release)
                        node_pair = (release / "tools/node" / ("node.exe" if WINDOWS else "node"),
                                     release / "tools/npm/bin/npx-cli.js")
                    base_python = Path(sys.executable)
                    bundled = Path(__file__).resolve().parent / "python"
                    if bundled.is_dir() and base_python.resolve().is_relative_to(bundled.resolve()):
                        shutil.copytree(bundled, release / "python", symlinks=not WINDOWS)
                        base_python = release / "python" / ("python.exe" if WINDOWS else "bin/python3")
                    shutil.copyfile(__file__, release / "install.py")
                    print("    ✓ 发行包已展开", flush=True)
                    stage(5, "配置依赖并检查浏览器")
                    prepare_browser(root, release, tag, platform_id)
                    configure(root, release, base_python, node_pair)
                    (release / ".installed").touch()
                except BaseException:
                    shutil.rmtree(release)
                    raise
        product_version(release)
        if os.environ.get("CHIVES_INSTALL_BUILD_ONLY") == "1":
            print("    ✓ 环境检查通过（5/6）；本次仅验收安装包。")
            return
        activate(root, release)
    finally:
        lock.rmdir()


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3:
            CURRENT = "启动本地服务"
            supervise(Path(sys.argv[1]), Path(sys.argv[2]))
        elif len(sys.argv) == 5 and sys.argv[1] == "install":
            install(Path(sys.argv[2]).resolve(), sys.argv[3], sys.argv[4])
        else:
            sys.exit("请使用 GitHub 安装入口。")
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, tarfile.TarError) as exc:
        sys.exit(f"安装未完成 · {CURRENT}\n{exc}" + (f"\n日志 {LOG}" if LOG else ""))
