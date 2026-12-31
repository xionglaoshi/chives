"""Start a per-user Chives instance with the local interpreter."""
from __future__ import annotations

import argparse
import hashlib
import platform
import re
import getpass
import contextlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time
from urllib.request import build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parent
HOME = Path(os.environ.get("CHIVESMCP_HOME", ROOT)).expanduser().resolve()
RUNTIME = HOME / "runtime"
STOP = RUNTIME / 'stop.request'
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
ADDRESS = RUNTIME / "instance.json"
LOCAL = build_opener(ProxyHandler({}))


def restore_user_site():
    """Desktop hosts may filter PYTHONUSERBASE before launching a local tool."""
    import site
    record=ROOT/"runtime/python-user.json"
    if not site.ENABLE_USER_SITE or os.environ.get("PYTHONUSERBASE") or not record.is_file():
        return
    info=json.loads(record.read_bytes())
    if info.get("home")!=str(Path.home().resolve()) or info.get("version")!=sys.implementation.cache_tag:
        return
    base=Path(info["base"])
    if not base.is_absolute() or not base.resolve().is_relative_to(Path.home().resolve()):
        raise SystemExit("Python 用户目录超出当前用户主目录，请重新安装。")
    os.environ["PYTHONUSERBASE"]=str(base)
    site.USER_BASE=site.USER_SITE=None
    directory=Path(site.getusersitepackages())
    if not directory.resolve().is_relative_to(Path.home().resolve()):
        raise SystemExit("请核对 Python 用户包目录。")
    if directory.is_dir() and str(directory) not in sys.path:
        sys.path.insert(0,str(directory))


def compatible_node(candidate):
    probe = "if(+process.versions.node.split('.')[0]<24)process.exit(1);require('node:sqlite');process.stdout.write('ok')"
    try:
        result = subprocess.run([str(candidate), "-e", probe], timeout=6,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        return result.returncode == 0 and result.stdout == b"ok"
    except (OSError, subprocess.TimeoutExpired):
        return False


def resolve_node(system=None):
    """GUI agents can inherit a shorter PATH than an interactive shell."""
    system=system or sys.platform
    windows=system=="win32"
    name="node.exe" if windows else "node"
    dirs=[]
    for raw in os.environ.get("PATH","").split(os.pathsep):
        value=raw.strip('"') if windows else raw
        if value and Path(value).is_absolute():
            dirs.append(Path(value))
    inherited=set(dirs)
    if windows:
        for key,relative in (("ProgramFiles","nodejs"),("ProgramW6432","nodejs"),
                             ("LOCALAPPDATA","Programs/nodejs"),("NVM_SYMLINK",".")):
            base=os.environ.get(key)
            if base and Path(base).is_absolute():
                dirs.append(Path(base)/relative)
    else:
        dirs.append(Path.home()/".local/bin")
        if system=="darwin":
            dirs.append(Path("/opt/homebrew/bin"))
        dirs.extend([Path("/usr/local/bin"),Path("/usr/bin")])
    volta=os.environ.get("VOLTA_HOME")
    if volta and Path(volta).is_absolute():
        dirs.append(Path(volta)/"bin")
    if windows:
        base=os.environ.get("LOCALAPPDATA")
        if base and Path(base).is_absolute():
            dirs.append(Path(base)/"Volta/bin")
    else:
        dirs.append(Path.home()/".volta/bin")
        nvm=Path(os.environ.get("NVM_DIR") or Path.home()/".nvm")
        if nvm.is_absolute():
            try:
                available=[p for p in (nvm/"versions/node").iterdir()
                           if re.fullmatch(r"v[0-9]{2,4}[.][0-9]{1,5}[.][0-9]{1,5}",p.name)]
            except OSError:
                available=[]
            for version in sorted(available,key=lambda p:tuple(map(int,p.name[1:].split("."))),reverse=True):
                if int(version.name[1:].split(".")[0])>=24:
                    dirs.append(version/"bin")
    skipped=False
    for directory in dict.fromkeys(dirs):
        candidate=directory/name
        if candidate.is_file() and os.access(candidate,os.X_OK):
            if not compatible_node(candidate):
                skipped=True
                continue
            if skipped or directory not in inherited:
                entries=[value for value in os.environ.get("PATH","").split(os.pathsep)
                         if value and Path(value.strip('"')) != directory]
                os.environ["PATH"]=os.pathsep.join([str(directory),*entries])
            return str(candidate)
    return None


def bind(port: int) -> socket.socket:
    sock = socket.socket()
    try:
        if os.name!="nt":
            sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        sock.bind(("127.0.0.1", port))
        return sock
    except OSError:
        sock.close()
        raise


def wait_for_instance_file(location: Path) -> bool:
    """Allow the launcher to publish its atomic address after HTTP becomes ready."""
    if location.is_file():
        return True
    if not location.with_name("service.lock").is_file():
        return False
    for _ in range(20):
        time.sleep(0.1)
        if location.is_file():
            return True
    return False


def load_address() -> dict:
    try:
        address = json.loads(ADDRESS.read_text(encoding="utf-8"))
        port = int(address["port"])
        with LOCAL.open(f"http://127.0.0.1:{port}/api/health", timeout=1) as response:
            data = json.load(response)
        if data.get("product") == "Chives" and data.get("instance") == address["instance"]:
            return address
    except (OSError, ValueError, KeyError):
        pass
    return {}


def python_paths() -> list[str]:
    packages = sorted(p for p in (ROOT / "packages").iterdir() if p.is_dir())
    return [str(p / "src" if (p / "src").is_dir() else p) for p in packages]


def machine_seed() -> str:
    marker = platform.node()
    try:
        if sys.platform.startswith('linux'):
            marker = Path('/etc/machine-id').read_text(encoding="utf-8").strip() or marker
        elif sys.platform == 'darwin':
            output = subprocess.check_output(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],timeout=4,text=True)
            match = re.search(r'"IOPlatformUUID" = "([^"]+)"',output)
            if match:
                marker = match.group(1)
        elif os.name == 'nt':
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Microsoft\Cryptography') as key:
                marker = winreg.QueryValueEx(key, 'MachineGuid')[0]
    except (OSError, subprocess.SubprocessError):
        pass
    account = str(os.getuid()) if hasattr(os,'getuid') else os.environ.get('USERDOMAIN','')+'\\\\'+getpass.getuser()
    return hashlib.sha256(('chivesmcp/v1/'+marker+'/'+account).encode()).hexdigest()


def identity_environment():
    if (HOME / "user-data/secrets/market/device.json").exists():
        return {}
    return {"CHIVES_MACHINE_SEED": machine_seed()}


def environment(port: int, gateway: int) -> dict[str, str]:
    values = {key: val for key, val in os.environ.items()
              if not key.startswith(("CHIVES_", "CN_DAILY_", "CN_MACRO_", "DSH_", "PYTHONPATH"))}
    for flag in ("CHIVES_DISABLE_IDEAS", "CHIVES_DISABLE_IDEA_WATCH"):
        if os.environ.get(flag) == "1":
            values[flag] = "1"
    for flag in ("CHIVES_TIMINGS","CHIVES_DSH_MINIMAL","CHIVES_BRIEF","CHIVES_DIRECT_READ","CHIVES_DRAFTS","CHIVES_RESEARCH_REUSE"):
        if os.environ.get(flag) in ("0","1"):
            values[flag] = os.environ[flag]
    local_test = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/?", os.environ.get("CHIVESMCP_HUB", ""))
    if (HOME != ROOT and os.environ.get("CHIVESMCP_TEST_MANUAL_TASKS") == "1"
            and local_test and int(local_test[1]) <= 65535):
        values["CHIVES_TEST_MANUAL_TASKS"] = "1"
    # Preserve the host's routing choices while keeping local IPC off proxies.
    bypass = os.environ.get("no_proxy") or os.environ.get("NO_PROXY", "")
    entries = [item.strip() for item in bypass.split(",") if item.strip()]
    bypass = "*" if "*" in entries else ",".join(dict.fromkeys(["127.0.0.1", "localhost", "::1", *entries]))
    values.update({
        "CHIVES_HARNESS": "host",
        "CHIVES_TRADING_CALENDAR": str(RUNTIME/"trade_calendar.json"),
        "CHIVES_PUBLIC_SAMPLES": str(RUNTIME / "marketdata/public-samples.sqlite"),
        "CHIVES_SUPERVISOR_RESTART_FILE": str(RUNTIME/"restart.request"),
        "CHIVES_PORT": str(port),
        "CHIVES_DATA_DIR": str(HOME / "user-data"),
        "CHIVES_GATEWAY_URL": f"http://127.0.0.1:{gateway}",
        "CHIVES_MCP_DATA_PORT": str(gateway),
        "CHIVES_CLASSIFIER": "rules",
        "CALENDAR_PYTHON": str(Path(sys.executable).with_name("python.exe")) if Path(sys.executable).name.lower()=="pythonw.exe" else sys.executable,
        "PYTHONUTF8":"1",
        "PYTHONIOENCODING":"utf-8",
        "PYTHONPATH": os.pathsep.join(python_paths()),
        "CN_DAILY_STORE_DB": str(RUNTIME / "marketdata/daily.sqlite"),
        "CN_MACRO_STORE_DB": str(RUNTIME / "marketdata/macro.sqlite"),
        "NO_PROXY": bypass,
        "no_proxy": bypass,
        "CHIVES_INSTANCE": os.urandom(16).hex(),
    })
    return values


@contextlib.contextmanager
def exclusive(runtime=None):
    with ((runtime or RUNTIME) / "service.lock").open("a+b") as f:
        if os.name == "nt":
            import msvcrt
            if f.tell() == 0:
                f.write(b"0")
                f.flush()
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def stop_windows_tree(process):
    if process.poll() is not None:
        return
    utility=Path(os.environ.get("SystemRoot",r"C:\Windows"))/"System32"/"taskkill.exe"
    try:
        subprocess.run([str(utility),"/PID",str(process.pid),"/T","/F"],timeout=5,
                       check=True,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
    except (OSError,subprocess.SubprocessError):
        if process.poll() is None:
            process.terminate()


def stop_workbench(process,timeout):
    if process.poll() is not None:
        return
    if os.name=="nt":
        stop_windows_tree(process)
    else:
        process.terminate()
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


class Engines:
    """Supervise loopback engines without reading another installation's state."""
    def __init__(self, gateway):
        import yaml
        from scripts.session_calendar import prepare_calendar
        prepare_calendar(ROOT/"config/trade_calendar.json",RUNTIME/"trade_calendar.json")
        reserved = {}
        for name, base in dict(radar=18975,compass=18976,signals=18977,strategy=18979).items():
            try:
                reserved[name] = bind(base if HOME == ROOT else 0)
            except OSError:
                reserved[name] = bind(0)
        self.ports = {k:s.getsockname()[1] for k,s in reserved.items()}
        self.env = {}
        urls = {k:f"http://127.0.0.1:{p}" for k,p in self.ports.items()}
        for k,p in self.ports.items():
            self.env[f"CHIVES_{k.upper()}_PORT"] = str(p)
            self.env[f"CHIVES_{k.upper()}_URL"] = urls[k]
        self.env.update({
            "STRATEGY_HUB_DB":str(RUNTIME/"strategy-hub/strategy.sqlite"),
            "STRATEGY_HUB_FRESH_START":"1",
            "SURGE_ENGINE_DB":str(RUNTIME/"surge/surge.sqlite"),
            "SURGE_ENGINE_STATE":str(RUNTIME/"surge/state.json"),
            "STRATEGY_HUB_HOST":"127.0.0.1",
            "DSH_FINANCE_PROFILE_DIR":str(HOME/"user-data/profile"),
        })
        self.calendar=RUNTIME/"trade_calendar.json"
        self.calendar_stamp=self.calendar.stat().st_mtime_ns
        calendar = str(self.calendar)
        self.commands = {}
        self.children = {}
        self.retry = {}
        try:
            for name,folder in dict(radar="watch",compass="market",signals="hub").items():
                out = RUNTIME/folder
                out.mkdir(parents=True,exist_ok=True)
                template = ROOT/"config/watch.yaml" if name=="radar" else ROOT/f"packages/chives-{name}/config.example.yaml"
                cfg = yaml.safe_load(template.read_text(encoding="utf-8"))
                cfg["api"] = {"host":"127.0.0.1","port":self.ports[name]}
                if name in ("radar","compass"):
                    cfg["calendar"]["file"] = calendar
                if name!="radar":
                    cfg["watchlist_file"] = str(ROOT/"config/watch.yaml")
                    cfg["runtime"] = dict(db_path=str(out/(folder+".db")),out_dir=str(out))
                if name=="radar":
                    cfg.update(market_watch_url=urls["compass"],gateway_url=gateway)
                elif name=="compass":
                    cfg["gateway"]["url"] = gateway
                else:
                    cfg.update(analyses_dir=str(RUNTIME/"watch/analyses"),calendar_file=calendar,
                               portfolio={"profile_dir":self.env["DSH_FINANCE_PROFILE_DIR"]},
                               upstreams={"cn_watch":urls["radar"],"market_watch":urls["compass"]})
                target = RUNTIME/(name+".yaml")
                target.write_text(yaml.safe_dump(cfg,allow_unicode=True,width=1_000_000),encoding="utf-8")
                self.commands[name] = ["--config",str(target),"--out-dir",str(out)]
            self.commands["strategy"] = ["--port",str(self.ports["strategy"])]
            schedule = os.environ.get("CHIVESMCP_SCHEDULER", "1" if HOME == ROOT else "0")
            if schedule not in {"0", "1"}:
                raise ValueError("CHIVESMCP_SCHEDULER 仅接受 0 或 1")
            if schedule == "0":
                self.commands["strategy"].append("--no-scheduler")
        finally:
            for s in reserved.values():
                s.close()

    def tick(self):
        # Only these readers hold a frozen calendar. Never interrupt the
        # strategy database writer, host sessions or the local web service.
        try:
            stamp=self.calendar.stat().st_mtime_ns
        except OSError:
            stamp=self.calendar_stamp
        if stamp!=self.calendar_stamp:
            self.calendar_stamp=stamp
            reload_names=("radar","compass","signals")
            self.stop(reload_names)
            for name in reload_names:
                self.retry.pop(name,None)
        for name,args in self.commands.items():
            p = self.children.get(name)
            if p and p.poll() is None:
                continue
            if self.retry.get(name,0)>time.monotonic():
                continue
            self.retry[name]=time.monotonic()+20
            try:
                bind(self.ports[name]).close()
            except OSError:
                continue
            path = HOME/"logs"/(name+".log")
            if path.exists() and path.stat().st_size>2**21:
                os.replace(path,path.with_suffix(".old"))
            with path.open("ab") as log:
                python=os.environ.get("CALENDAR_PYTHON",sys.executable)
                self.children[name]=subprocess.Popen([python,"-B",str(ROOT/"scripts/engine_guard.py"),"chives_"+name,*args],
                    cwd=ROOT,env={**os.environ,**self.env},stdin=subprocess.PIPE,stdout=log,stderr=log,
                    start_new_session=os.name=="posix",
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0)

    def stop(self,names=None):
        processes=[p for name,p in self.children.items() if names is None or name in names]
        for p in processes:
            if p.poll() is not None:
                continue
            # Engines may be running an update subprocess against the same database.
            if os.name == "posix":
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(p.pid, signal.SIGTERM)
            elif os.name == "nt":
                stop_windows_tree(p)
            else:
                p.terminate()
        for p in processes:
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()


def prepare_windows_login():
    # pythonw has no console. Capture even preflight errors, before checking
    # update state, Python version, Node or the workbench build.
    for name in ("stdout", "stderr"):
        if getattr(sys, name) is None:
            (HOME / "logs").mkdir(parents=True, exist_ok=True)
            stream = (HOME / "logs" / (name + ".log")).open("a", encoding="utf8", buffering=1)
            setattr(sys, name, stream)
    prefix = os.environ.pop("CHIVES_LOGIN_PATH", "")
    if prefix:
        inherited = os.environ.get("PATH", "")
        os.environ["PATH"] = prefix + (";" + inherited if inherited else "")


def run(args: argparse.Namespace) -> int:
    if (RUNTIME/"update-pending.json").exists():
        raise SystemExit("升级中断，请先运行 python update.py --recover")
    if sys.version_info < (3,12):
        raise SystemExit("请选择本机 Python 3.12 或更高版本")
    node = resolve_node()
    main = ROOT / "apps/server/dist/main.js"
    if not node or not main.is_file() or not (ROOT / "apps/web/dist/index.html").is_file():
        raise SystemExit("请先按 INSTALL.md 准备 Node.js 和工作台构建文件")
    if os.name != "nt":
        os.umask(0o077)
    for path in (HOME, RUNTIME, HOME/"user-data", RUNTIME/"marketdata", HOME/"logs"):
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
    existing = load_address()
    if existing:
        # A dying HTTP child may answer health briefly after its parent vanished.
        try:
            with exclusive():
                pass
        except (BlockingIOError, PermissionError):
            print(existing["url"], flush=True)
            return 0
        deadline=time.monotonic()+10
        while load_address().get("instance")==existing["instance"]:
            if time.monotonic()>=deadline:
                raise SystemExit("旧工作台仍在退出，暂不重复启动。")
            time.sleep(.2)
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    with exclusive():
        if (RUNTIME/"update-pending.json").exists():
            raise SystemExit("升级中断，请先运行 python update.py --recover")
        if (HOME/"user-data/secrets/market/transfer.json").exists():
            print("身份迁移尚未完成，请用原恢复文件及原换机包重试 identity.py restore。",file=sys.stderr,flush=True)
            return 1
        ADDRESS.unlink(missing_ok=True)
        STOP.unlink(missing_ok=True)
        try:
            sock = bind(args.port)
        except OSError:
            sock = bind(0)
        port = sock.getsockname()[1]
        restore_user_site()
        sys.path[:0] = python_paths()
        os.environ.pop("CHIVES_MACHINE_SEED", None)
        os.environ.update(environment(port, args.data_port))
        from chives_data.daemon import GatewayDaemon
        try:
            gateway = GatewayDaemon(port=args.data_port)
        except OSError:
            gateway = GatewayDaemon(port=0)
        os.environ["CHIVES_MCP_DATA_PORT"] = str(gateway.port)
        os.environ["CHIVES_GATEWAY_URL"] = f"http://127.0.0.1:{gateway.port}"
        engines = Engines(os.environ["CHIVES_GATEWAY_URL"])
        gateway.start()
        url = f"http://127.0.0.1:{port}"
        temp = RUNTIME/"instance.tmp"
        from scripts.trading_guard import TradingGuard
        guard = TradingGuard(RUNTIME) if HOME == ROOT else None
        server = None
        try:
            sock.close()
            failures = []
            while not stopping:
                start = time.monotonic()
                env = {**environment(port, gateway.port),**engines.env,**identity_environment(),"CHIVES_SUPERVISOR_PIPE":"1"}
                if guard:
                    env["CHIVES_TRADING_GUARD"] = str(RUNTIME)
                engines.tick()
                if os.name=="nt":
                    with (HOME/"logs/service.log").open("ab") as log:
                        server=subprocess.Popen([node,str(main)],cwd=ROOT,env=env,
                            creationflags=subprocess.CREATE_NO_WINDOW,stdin=subprocess.PIPE,
                            stdout=log,stderr=log)
                else:
                    server = subprocess.Popen([node, str(main)], cwd=ROOT, env=env, stdin=subprocess.PIPE)
                ready = False
                requested = False
                restart = RUNTIME/"restart.request"
                restart.unlink(missing_ok=True)
                while server.poll() is None and not stopping:
                    if STOP.exists():
                        STOP.unlink(missing_ok=True)
                        stopping=True
                        break
                    engines.tick()
                    if ready and restart.exists():
                        restart.unlink(missing_ok=True)
                        requested = True
                        stop_workbench(server,12)
                        ADDRESS.unlink(missing_ok=True)
                        break
                    if ready and guard and guard.tick(server.pid):
                        requested = True
                        stop_workbench(server, 15)
                        ADDRESS.unlink(missing_ok=True)
                        break
                    if not ready:
                        try:
                            with LOCAL.open(url+"/api/health", timeout=1) as res:
                                result = json.load(res)
                            if result.get("instance") != env["CHIVES_INSTANCE"] or result.get("version") != VERSION:
                                raise RuntimeError("本机端口被其他程序占用")
                            address = {"url":url, "port":port, "gateway":gateway.port,"engines":engines.ports,
                                       "version":VERSION, "pid":os.getpid(), "instance":env["CHIVES_INSTANCE"]}
                            temp.write_text(json.dumps(address), encoding="utf-8")
                            os.replace(temp, ADDRESS)
                            print(url, flush=True)
                            ready = True
                        except (OSError, ValueError):
                            if time.monotonic()-start > 45:
                                raise RuntimeError("工作台启动超时，请检查本机日志")
                    time.sleep(0.4)
                if requested and (ROOT/"VERSION").read_text(encoding="utf-8").strip()!=VERSION:
                    return 75
                if not stopping:
                    ADDRESS.unlink(missing_ok=True)
                    if not requested:
                        failed_at = time.monotonic()
                        failures = [t for t in failures if failed_at-t < 60] + [failed_at]
                        if len(failures) >= 3:
                            return 1
                        time.sleep(1)
        finally:
            if guard:
                guard.close()
            if server and server.poll() is None:
                stop_workbench(server,8)
            engines.stop()
            gateway.stop()
            ADDRESS.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    if os.name == "nt":
        prepare_windows_login()
    # Local Agent and Node pipes exchange UTF-8 independently of the console code page.
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if hasattr(stream,"reconfigure") and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8888)
    parser.add_argument("--data-port", type=int, default=18972)
    status=run(parser.parse_args())
    if status==75:
        os.execv(sys.executable,[sys.executable,str(Path(__file__).resolve()),*sys.argv[1:]])
    raise SystemExit(status)
