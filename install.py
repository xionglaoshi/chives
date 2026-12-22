"""Install in the current user's directory. No bundled interpreter or model service."""
from __future__ import annotations
from pathlib import Path
import argparse
import hashlib
import tempfile
import importlib.metadata
import json
import os
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import time
from start import ROOT, HOME, VERSION, RUNTIME, load_address, LOCAL, resolve_node

LABEL="local.chivesmcp.workbench"
PYTHON=sys.executable
USER=Path.home()
PLIST=USER/"Library/LaunchAgents"/(LABEL+".plist")
UNIT=USER/".config/systemd/user"/(LABEL+".service")
CMD=Path(os.environ.get("APPDATA") or USER/"AppData/Roaming")/"Microsoft/Windows/Start Menu/Programs/Startup/Chives.cmd"
PIP_SOURCES=["https://pypi.org/simple","https://pypi.tuna.tsinghua.edu.cn/simple",
             "https://mirrors.aliyun.com/pypi/simple","https://mirrors.cloud.tencent.com/pypi/simple"]
NPM_SOURCES=["https://registry.npmjs.org","https://registry.npmmirror.com",
             "https://mirrors.cloud.tencent.com/npm/","https://repo.huaweicloud.com/repository/npm/"]


def run(args,**kwargs):
    subprocess.run(list(map(str,args)),check=True,cwd=ROOT,**kwargs)


def retry(cmd, mirrors):
    for i,registry in enumerate(mirrors):
        try:
            run(cmd(registry))
            return
        except subprocess.CalledProcessError:
            if i==len(mirrors)-1:
                raise
            print("下载失败，重试下一个软件源。",flush=True)


def bundled_pip():
    """Borrow only the wheel shipped with this interpreter, without installing pip."""
    import sysconfig
    wheel_dir=Path(sysconfig.get_path("stdlib"))/"ensurepip"/"_bundled"
    candidates=sorted(wheel_dir.glob("pip-*-py3-none-any.whl"))
    if len(candidates)!=1:
        raise SystemExit("当前 Python 缺少可用的 pip 和内置安装包。请为该解释器安装 pip，或选择已有 pip 的 Python 3.12 及以上版本。")
    return str(candidates[0])


def pip_cli():
    from importlib.machinery import PathFinder
    # A previous requirements check may already have imported pip from a temporary wheel path.
    if PathFinder.find_spec("pip") is not None:
        return [PYTHON,"-m","pip"]
    return [PYTHON,"-B","-c",
            "import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module('pip',run_name='__main__',alter_sys=True)",
            bundled_pip()]


def ensure_dependencies(*, verify_only=False):
    import site
    if sys.version_info<(3,12):
        raise SystemExit("需要已有的 Python 3.12 或更高版本。")
    try:
        from packaging.requirements import Requirement
    except ImportError:
        try:
            from pip._vendor.packaging.requirements import Requirement
        except ImportError:
            sys.path.insert(0,bundled_pip())
            try:
                from pip._vendor.packaging.requirements import Requirement
            finally:
                sys.path.pop(0)
    missing=[]
    for raw in (ROOT/"requirements.txt").read_text(encoding="utf8").splitlines():
        raw=raw.strip()
        if not raw or raw.startswith("#"):
            continue
        item=Requirement(raw)
        if item.marker and not item.marker.evaluate():
            continue
        try:
            version=importlib.metadata.version(item.name)
        except importlib.metadata.PackageNotFoundError:
            missing.append(raw)
            continue
        if not item.specifier.contains(version,prereleases=True):
            raise SystemExit(f"现有 {item.name} {version} 与要求 {item.specifier} 冲突。请换用已有的兼容解释器。")
    if not missing:
        return
    if verify_only:
        raise SystemExit("安装后仍未检测到依赖，请检查 Python 用户目录和 pip 输出：" + ", ".join(missing))
    if not site.ENABLE_USER_SITE:
        raise SystemExit("当前解释器未启用用户安装目录，请选用支持用户安装的 Python。")
    user=Path(site.getusersitepackages())
    if not user.resolve().is_relative_to(USER.resolve()):
        raise SystemExit("请核对 Python 用户安装目录。")
    command=pip_cli()
    retry(lambda mirror:[*command,"install","--target",user,"--prefer-binary","--timeout","15",
                         "--retries","1","--index-url",mirror,*missing],PIP_SOURCES)
    run([PYTHON,"-B","-c","import install; install.ensure_dependencies(verify_only=True)"])


def node():
    binary=resolve_node()
    if not binary:
        raise SystemExit("请用主机的 Node.js 24 或更新版本，并确认可加载 node:sqlite。")
    return binary


def package_command(binary, name, windows=None):
    """Keep user paths out of cmd.exe, including npm's standard Windows shims."""
    found=shutil.which(name)
    if windows is None:
        windows=os.name=="nt"
    if not windows:
        return [found] if found else []
    if found and Path(found).suffix.lower() in {".exe",".com"}:
        return [found]
    dirs=[Path(binary).parent]
    if found:
        dirs.insert(0,Path(found).parent)
    entries={"npm":["npm/bin/npm-cli.js"],"pnpm":["pnpm/bin/pnpm.cjs","pnpm/bin/pnpm.mjs"]}
    for directory in dirs:
        for entry in entries[name]:
            cli=directory/"node_modules"/entry
            if cli.is_file():
                return [binary,str(cli)]
    return []


def remember_user_site():
    import site
    if ROOT!=HOME or not os.environ.get("PYTHONUSERBASE") or not site.ENABLE_USER_SITE:
        return
    base=Path(site.getuserbase())
    if not base.is_absolute() or not base.resolve().is_relative_to(USER.resolve()):
        raise SystemExit("请核对 Python 用户安装目录。")
    record=dict(home=str(USER.resolve()),base=str(base),version=sys.implementation.cache_tag)
    atomic_write(RUNTIME/"python-user.json",json.dumps(record).encode())


def prepare():
    ensure_dependencies()
    binary=node()
    staged=os.getenv("CHIVESMCP_UPDATING")=="1" and ROOT.name.startswith(".update-")
    source=ROOT.parent if staged else ROOT
    store=source/".pnpm-store"
    if store.resolve()!=store:
        raise SystemExit("依赖缓存目录已重定向，请核对路径。")
    candidates=[package_command(binary,"pnpm")]
    for directory in dict.fromkeys([RUNTIME,source/"runtime"]):
        cli=directory/"builder/node_modules/pnpm/bin/pnpm.cjs"
        if cli.is_file() and cli.resolve()==cli:
            candidates.append([binary,cli])
    cmd=[]
    for candidate in candidates:
        if not candidate:
            continue
        try:
            if subprocess.check_output([*candidate,"--version"],text=True,cwd=ROOT,timeout=30).strip()=="10.33.0":
                cmd=candidate
                break
        except (OSError,subprocess.SubprocessError):
            continue
    if not cmd:
        npm=package_command(binary,"npm")
        if not npm:
            raise SystemExit("需要 pnpm 10.33.0 或带 npm 的 Node.js。")
        retry(lambda mirror:[*npm,"install","--ignore-scripts","--no-audit","--no-fund","--prefix",RUNTIME/"builder",
                             "pnpm@10.33.0","--registry",mirror],NPM_SOURCES)
        cmd=[binary,RUNTIME/"builder/node_modules/pnpm/bin/pnpm.cjs"]
    retry(lambda mirror:[*cmd,"install","--ignore-scripts","--frozen-lockfile","--store-dir",store,
                         "--fetch-retries=1","--registry",mirror],NPM_SOURCES)
    run([*cmd,"-r","--filter","./apps/*","--filter","./packages/acp-client","--filter","./packages/chives-mcp","run","build"])


def atomic_write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as out:
        temp=Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        except BaseException:
            out.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)


def skill_copies():
    path=RUNTIME/"skill-copies.json"
    if not path.exists():
        return {}
    if path.is_symlink() or not path.is_file():
        raise ValueError("技能副本登记异常")
    data=json.loads(path.read_text(encoding="utf8"))
    if not isinstance(data,dict) or not all(isinstance(k,str) and isinstance(v,str) for k,v in data.items()):
        raise ValueError("技能副本登记异常")
    return data


def save_copies(copies):
    RUNTIME.mkdir(parents=True,exist_ok=True)
    atomic_write(RUNTIME/"skill-copies.json",json.dumps(copies,ensure_ascii=False).encode())


def refresh_copies():
    copies=skill_copies()
    if not copies:
        return
    src=ROOT/"skills/chivesmcp/SKILL.md"
    fresh=src.read_bytes()
    digest=hashlib.sha256(fresh).hexdigest()
    for key,old in list(copies.items()):
        dest=Path(key)
        path=dest/"SKILL.md"
        if (not dest.is_absolute() or dest.name!="chivesmcp" or dest.resolve()!=dest
                or not dest.is_relative_to(USER.resolve()) or dest==src.parent
                or not path.is_file() or path.is_symlink()):
            print("技能目录已移除或改为链接，跳过",dest,file=sys.stderr)
            continue
        data=path.read_bytes()
        if data!=fresh:
            if hashlib.sha256(data).hexdigest()!=old:
                print("保留本机修改，未更新技能",path,file=sys.stderr)
                continue
            backup=RUNTIME/"skill-backups"/(old+".md")
            backup.parent.mkdir(parents=True,exist_ok=True)
            if not backup.exists():
                atomic_write(backup,data)
            if backup.read_bytes()!=data or path.is_symlink() or path.read_bytes()!=data:
                raise ValueError("技能副本在更新时发生变化")
            atomic_write(path,fresh)
            if path.read_bytes()!=fresh:
                raise ValueError("技能副本更新未通过校验")
        if old!=digest:
            copies[key]=digest
            save_copies(copies)


def link_skills(targets):
    src=ROOT/"skills/chivesmcp"
    refresh_copies()
    for folder in targets:
        folder=Path(folder).expanduser().resolve()
        if not folder.is_relative_to(USER.resolve()):
            raise SystemExit("Skill 目录必须在当前用户目录下。")
        folder.mkdir(parents=True,exist_ok=True)
        dest=folder/"chivesmcp"
        if dest.resolve()==src:
            continue
        if dest.exists() or dest.is_symlink():
            if (dest/"SKILL.md").is_file() and (dest/"SKILL.md").read_bytes()==(src/"SKILL.md").read_bytes():
                continue
            raise SystemExit(f"{dest} 已有内容，保留原文件。")
        try:
            dest.symlink_to(src,target_is_directory=True)
        except OSError:
            if sys.platform!="win32":
                raise
            copies=skill_copies()
            shutil.copytree(src,dest)
            copies[str(dest)]=hashlib.sha256((dest/"SKILL.md").read_bytes()).hexdigest()
            save_copies(copies)
        else:
            receipt("skill",dest,"link")


def hostdirs():
    # resolve_node can promote a compatible Node directory. Preserve the resulting
    # search order so another CLI next to Python or Node cannot take precedence.
    required=[Path(node()).parent,Path(PYTHON).parent]
    ordered=[]
    for raw in os.environ.get("PATH","").split(os.pathsep):
        folder=Path(raw.strip().strip('"') if os.name=="nt" else raw)
        if folder.is_absolute():
            ordered.append(folder)
    for key,child in (("PNPM_HOME",""),("PNPM_HOME","bin"),("VOLTA_HOME","bin")):
        base=Path(os.environ.get(key,""))
        if base.is_absolute() and os.pathsep not in str(base):
            ordered.append(base/child)
    ordered=list(dict.fromkeys(ordered))
    for name in ("codex","claude","opencode","dsh","hermes","codebuddy","pnpm","pdftotext"):
        for folder in ordered:
            if shutil.which(str(folder/name)) or (os.name=="nt" and (folder/(name+".ps1")).is_file()):
                required.append(folder)
                break
    result=[str(folder) for folder in dict.fromkeys(ordered+required) if folder in required]
    # A GUI installer may not inherit pip --user's Scripts directory.
    import sysconfig
    scripts=Path(sysconfig.get_path("scripts",scheme=sysconfig.get_preferred_scheme("user")))
    if scripts.is_absolute() and os.pathsep not in str(scripts) and str(scripts) not in result:
        for name in ("hermes","dsh"):
            if shutil.which(str(scripts/name)) and not any(shutil.which(str(Path(folder)/name)) for folder in result):
                result.append(str(scripts))
                break
    return result


def hostpath():
    return os.pathsep.join(dict.fromkeys(hostdirs()+os.defpath.split(os.pathsep)+
        [str(USER/".local/bin"),"/usr/local/bin"]+(["/opt/homebrew/bin"] if sys.platform=="darwin" else [])))


def start_windows_now(exe,target,dirs):
    # Match the next logon even when invoked from an Agent with redirected pipes.
    env=dict(os.environ,PYTHONUTF8="1",CHIVES_LOGIN_PATH=";".join(map(str,dirs)))
    logs=ROOT/"logs"
    with (logs/"stdout.log").open("ab") as out, (logs/"stderr.log").open("ab") as err:
        return subprocess.Popen([exe,str(target)],cwd=ROOT,env=env,stdin=subprocess.DEVNULL,
                                stdout=out,stderr=err,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))


def login_python_env():
    value=os.environ.get("PYTHONUSERBASE")
    if not value:
        return {}
    if not Path(value).is_absolute() or any(c in value for c in '"\r\n\0'):
        raise SystemExit("保活服务需要绝对路径形式的 PYTHONUSERBASE")
    return {"PYTHONUSERBASE":value}


def windows_login(exe,target,dirs):
    # Never expand the inherited PATH in cmd.exe. The supervisor merges the
    # install-time tool directories in Python, after the shell has exited.
    def esc(value):
        text=str(value)
        if any(c in text for c in '"\r\n\0'):
            raise SystemExit("启动路径含有不支持的字符")
        return text.replace("%","%%")
    python_env="".join(f'set "{k}={esc(v)}"\r\n' for k,v in login_python_env().items())
    prefix=";".join(esc(d) for d in dirs)
    return ("@echo off\r\nchcp 65001 >nul\r\nsetlocal DisableDelayedExpansion\r\n"
            f'{python_env}set "CHIVES_LOGIN_PATH={prefix}"\r\nset "PYTHONUTF8=1"\r\n'
            f'start "" "{esc(exe)}" "{esc(target)}"\r\n').encode("utf8")


def owned(path):
    if path.is_symlink() or not path.is_file():
        return False
    data=path.read_bytes()
    if path==CMD:
        target=str(ROOT/"start.py").replace("%","%%").encode()
        if not data.startswith(b"@echo off\r\nchcp 65001 >nul\r\n") or not data.endswith(b"\r\n"):
            return False
        return bool(re.fullmatch(rb'start "" "[^"]+" "' + re.escape(target) + b'"',data.splitlines()[-1]))
    if path==UNIT:
        target=json.dumps(str(ROOT/"start.py"),ensure_ascii=False).replace("%","%%").encode()
        commands=[line.strip() for line in data.splitlines() if line.lstrip().startswith(b"ExecStart=")]
        return len(commands)==1 and bool(re.fullmatch(
            rb'ExecStart=(?:"(?:[^"\\]|\\.)+"|[^"\s]+) ' + re.escape(target),commands[0]))
    if path==PLIST:
        try:
            return plistlib.loads(data).get("ProgramArguments",[])[1:]==[str(ROOT/"start.py")]
        except (ValueError,AttributeError,plistlib.InvalidFileException):
            return False
    return False


def own_file(path,data):
    if path.is_symlink() or (path.exists() and not owned(path)):
        raise SystemExit("启动项已有其他来源，请先检查 "+str(path))
    path.parent.mkdir(parents=True,exist_ok=True)
    if path.exists():
        if path.read_bytes()==data:
            return
        shutil.copyfile(path,RUNTIME/(path.name+".before"))
    path.write_bytes(data)


def pending_services(addr):
    pending=[]
    for name in ("radar","compass","signals","strategy","gateway"):
        try:
            port=int(addr["gateway"] if name=="gateway" else addr["engines"][name])
            with LOCAL.open(f"http://127.0.0.1:{port}/health",timeout=.6) as reply:
                if reply.status==200:
                    continue
        except (OSError,KeyError,TypeError,ValueError):
            pass
        pending.append(name)
    return pending


def drain_supervisor(timeout=45):
    """Wait for the supervisor and engines, even without a working HTTP endpoint."""
    from start import exclusive
    if not (RUNTIME/"service.lock").is_file():
        return
    stop=RUNTIME/"stop.request"
    requested=False
    deadline=time.monotonic()+timeout
    while True:
        try:
            with exclusive(RUNTIME):
                if requested:
                    stop.unlink(missing_ok=True)
                return
        except (BlockingIOError,PermissionError):
            if time.monotonic()>=deadline:
                raise SystemExit("工作台仍在退出，保留当前启动项，请检查日志后再试。")
            # Startup can clear an earlier request before launching the web process.
            if not stop.exists():
                stop.touch(exist_ok=True)
                requested=True
            time.sleep(.2)


def service(action):
    if HOME!=ROOT or os.environ.get("CHIVESMCP_HUB") or ROOT!=USER.resolve()/".chives":
        raise SystemExit("仅在当前用户的 ~/.chives 正式目录注册启动项。")
    (HOME/"logs").mkdir(exist_ok=True)
    target=ROOT/"start.py"
    enable=action=="enable"
    startup=PLIST if sys.platform=="darwin" else UNIT if sys.platform.startswith("linux") else CMD if os.name=="nt" else None
    if not enable and startup is not None and not owned(startup):
        if startup.exists() or startup.is_symlink():
            raise SystemExit("启动项不属于当前安装，保留原文件和服务")
        if os.name!="nt":
            if load_address():
                raise SystemExit("未找到本安装的登录启动项，请停止前台实例。")
            print("没有登记的登录启动项")
            return
    if sys.platform=="darwin":
        domain=f"gui/{os.getuid()}"
        label=domain+"/"+LABEL
        loaded=subprocess.run(["launchctl","print",label],capture_output=True).returncode==0
        if enable:
            conf=dict(Label=LABEL,ProgramArguments=[PYTHON,str(target)],WorkingDirectory=str(ROOT),
                EnvironmentVariables=dict(PATH=hostpath(),PYTHONUTF8="1",**login_python_env()),
                RunAtLoad=True,KeepAlive={"SuccessfulExit":False},ThrottleInterval=15,ExitTimeOut=45,
                StandardOutPath=str(HOME/"logs/service.log"),StandardErrorPath=str(HOME/"logs/service.err.log"))
            own_file(PLIST,plistlib.dumps(conf))
        if loaded and (not enable or not load_address()):
            drain_supervisor()
            run(["launchctl","bootout",label])
            loaded=False
        if enable and not loaded:
            run(["launchctl","bootstrap",domain,PLIST])
        path=PLIST
    elif sys.platform.startswith("linux"):
        path=UNIT
        if enable:
            def quoted(value):
                return json.dumps(str(value),ensure_ascii=False).replace("%","%%")
            own_file(UNIT,("[Unit]\nDescription=Chives\nAfter=network.target\n[Service]\n"+
                "WorkingDirectory=%h/.chives\nExecStart="+quoted(PYTHON)+" "+quoted(target)+
                "\nEnvironment="+quoted("PATH="+hostpath())+
                "".join("\nEnvironment="+quoted(k+"="+v) for k,v in login_python_env().items())+
                "\nRestart=on-failure\nRestartSec=10\nUMask=0077\n"+
                "[Install]\nWantedBy=default.target\n").encode())
        run(["systemctl","--user","daemon-reload"])
        run(["systemctl","--user","enable" if enable else "disable","--now",UNIT.name])
    elif os.name=="nt":
        path=CMD
        if enable:
            win=Path(PYTHON).with_name("pythonw.exe")
            exe=win if win.exists() else PYTHON
            dirs=hostdirs()
            own_file(CMD,windows_login(exe,target,dirs))
            if not load_address():
                start_windows_now(exe,target,dirs)
        else:
            drain_supervisor()
            if load_address():
                raise SystemExit("仍有本机实例运行，保留启动项，请先停止该实例。")
    else:
        raise SystemExit("请使用前台 python start.py")
    if not enable:
        if owned(path):
            path.unlink()
        return
    deadline=time.monotonic()+60
    while time.monotonic()<deadline:
        addr=load_address()
        pending=pending_services(addr) if addr else ["工作台"]
        if not pending:
            print("Chives",addr["version"],addr["url"])
            return
        time.sleep(.5)
    raise SystemExit("以下服务未就绪，请检查 logs 目录中的日志。"+"、".join(pending))


def receipt_path(kind,path):
    name=hashlib.sha256((kind+str(path)).encode()).hexdigest()+".json"
    return RUNTIME/"integrations"/name


def receipt(kind,path,digest):
    folder=RUNTIME/"integrations"
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    if folder.is_symlink():
        raise SystemExit("入口登记目录异常")
    atomic_write(receipt_path(kind,path),json.dumps(dict(kind=kind,path=str(path),digest=digest),ensure_ascii=False).encode())


def entry_hash(entry):
    return hashlib.sha256(json.dumps(entry,sort_keys=True,ensure_ascii=False).encode()).hexdigest()


def unique(items):
    result={}
    for key,value in items:
        if key in result:
            raise ValueError("配置存在重复键")
        result[key]=value
    return result


def detach_json(path,digest,apply):
    if path.suffix.lower()!=".json" or path.is_symlink() or not path.is_file() or path.resolve()!=path:
        return False
    previous=path.read_bytes()
    data=json.loads(previous.decode("utf-8-sig"),object_pairs_hook=unique)
    if not isinstance(data,dict) or ("mcpServers" in data and "mcp" in data):
        return False
    native="mcp" in data
    servers=data.get("mcp" if native else "mcpServers")
    if not isinstance(servers,dict):
        return False
    entry=servers.get("chivesmcp")
    if not isinstance(entry,dict) or entry_hash(entry)!=digest:
        return False
    if native:
        command=entry.get("command")
        if entry.get("type")!="local" or not isinstance(command,list):
            return False
        args=command[1:]
    else:
        args=entry.get("args")
    if not isinstance(args,list) or not args or args[0]!=str(ROOT/"scripts/chives_mcp.py"):
        return False
    del servers["chivesmcp"]
    encoded=(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+"\n").encode()
    if apply:
        replace_json(path,previous,encoded)
    return True


def detach_skill(dest,digest,apply):
    src=ROOT/"skills/chivesmcp"
    if (dest.name!="chivesmcp" or not dest.is_absolute() or dest.parent.resolve()!=dest.parent
            or not dest.is_relative_to(USER.resolve()) or dest==src):
        return False
    if digest=="link":
        if not dest.is_symlink() or dest.readlink()!=src:
            return False
        if apply:
            dest.unlink()
        return True
    file=dest/"SKILL.md"
    if (dest.resolve()!=dest or not dest.is_dir() or file.is_symlink()
            or not file.is_file() or list(dest.iterdir())!=[file]):
        return False
    data=file.read_bytes()
    if hashlib.sha256(data).hexdigest()!=digest:
        return False
    if apply:
        backup=RUNTIME/"skill-backups"/(digest+".md")
        backup.parent.mkdir(parents=True,exist_ok=True)
        if not backup.exists():
            atomic_write(backup,data)
        if backup.read_bytes()!=data or file.is_symlink() or file.read_bytes()!=data:
            raise ValueError("技能副本已变化")
        file.unlink()
        dest.rmdir()
    return True


def uninstall(apply=False):
    from start import exclusive
    if apply:
        if HOME!=ROOT or RUNTIME.resolve()!=RUNTIME:
            raise SystemExit("请在原安装目录移除接入，不使用重定向的运行目录。")
        if load_address() or any(owned(p) for p in (CMD,PLIST,UNIT)):
            raise SystemExit("请先执行 disable 并确认工作台停止，再移除接入。")
    print("正在移除已登记入口" if apply else "仅预览。执行 uninstall --apply 才会移除已登记入口。")
    folder=RUNTIME/"integrations"
    if folder.is_symlink():
        raise SystemExit("入口登记目录异常")
    import contextlib
    with exclusive() if apply else contextlib.nullcontext():
        for record in sorted(folder.glob("*.json")):
            if record.is_symlink() or not record.is_file():
                print("保留异常登记",record)
                continue
            spec=json.loads(record.read_text(encoding="utf8"),object_pairs_hook=unique)
            path=Path(spec["path"])
            kind=spec["kind"]
            if not path.is_absolute() or kind not in ("json","skill"):
                raise SystemExit("入口登记异常")
            gone=not path.exists() and not path.is_symlink()
            try:
                matched=not gone and (detach_json if kind=="json" else detach_skill)(path,spec["digest"],apply)
            except (ValueError,OSError,RuntimeError):
                matched=False
            print("已不存在" if gone else ("匹配" if matched else "保留，请复核"),path)
            if apply and (gone or matched):
                record.unlink()
        copies=skill_copies()
        for key,digest in list(copies.items()):
            dest=Path(key)
            gone=not dest.exists() and not dest.is_symlink()
            matched=not gone and detach_skill(dest,digest,apply)
            print("已不存在" if gone else ("匹配技能副本" if matched else "保留，请复核"),dest)
            if apply and (gone or matched):
                del copies[key]
                save_copies(copies)
        connector=RUNTIME/"http-connector.json"
        if connector.is_file() and not connector.is_symlink():
            print("撤销本机 HTTP 连接器",connector)
            if apply:
                connector.unlink()
    print("保留程序、用户资料、身份、模拟账本及共享依赖。请在宿主中另行清理手动配置。")


def standard_entry(path,entry):
    # CodeBuddy adds the transport on first read. Record the final shape up front.
    if path.name==".mcp.json" and path.parent.name==".codebuddy":
        return dict(type="stdio",**entry)
    return entry


def owned_permission_entry(path,entry,native):
    record=receipt_path("json",path)
    if record.is_symlink() or record.parent.is_symlink() or not record.is_file():
        return False
    try:
        saved=json.loads(record.read_text(encoding="utf8"),object_pairs_hook=unique)
    except (ValueError,OSError):
        return False
    if saved!=dict(kind="json",path=str(path),digest=entry_hash(entry)):
        return False
    for agent in (None,*AGENTS):
        args=[str(ROOT/"scripts/chives_mcp.py")]
        if agent:
            args.extend(["--assist",agent])
        expected=(dict(type="local",command=[PYTHON,*args],enabled=True) if native
                  else standard_entry(path,dict(command=PYTHON,args=args)))
        if entry==expected:
            return True
    return False


def register_json(path, entry, native=False, update_owned=False):
    key="mcp" if native else "mcpServers"
    if native:
        entry=dict(type="local",command=[entry["command"],*entry["args"]],enabled=True)
    path=path.expanduser()
    if (not path.is_absolute() or path.suffix.lower()!=".json" or path.is_symlink()
            or not path.parent.is_dir() or (path.exists() and not path.is_file())):
        raise SystemExit("请指定已有目录中的普通 JSON 文件绝对路径")
    path=path.resolve()
    if not native:
        entry=standard_entry(path,entry)
    if not native and path.name.lower()=="opencode.json":
        raise SystemExit("OpenCode 请使用 --format opencode，原文件未修改")
    previous=path.read_bytes() if path.exists() else None
    try:
        data=json.loads(previous.decode("utf-8-sig"),object_pairs_hook=unique) if previous is not None else {}
        if not isinstance(data,dict) or ("mcpServers" if native else "mcp") in data:
            raise ValueError
        if data and key not in data and not (native and path.name=="opencode.json"):
            raise ValueError
        servers=data.setdefault(key,{})
        if not isinstance(servers,dict):
            raise ValueError
        if "chivesmcp" in servers:
            if servers["chivesmcp"]==entry:
                print("MCP 配置已一致")
                return
            if not update_owned:
                raise SystemExit("已有不同的 chivesmcp 配置，保留原文件。切换本安装器登记的权限请先核对 --update-owned 说明。")
            if not owned_permission_entry(path,servers["chivesmcp"],native):
                raise SystemExit("入口未由当前安装器登记或已有改动，保留原文件")
        elif update_owned:
            raise SystemExit("没有可切换的已登记入口，原文件未修改")
        servers["chivesmcp"]=entry
        encoded=(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+"\n").encode()
    except ValueError:
        raise SystemExit("请选择对应宿主格式并使用无重复键的标准 JSON，原文件未修改") from None
    replace_json(path,previous,encoded)
    receipt("json",path,entry_hash(entry))
    print("已登记，请重连宿主并验证工具发现")


def replace_json(path,previous,encoded):
    if previous is not None:
        with tempfile.NamedTemporaryFile(dir=path.parent,prefix=".chivesmcp-",suffix=".bak",delete=False) as backup:
            backup.write(previous)
            backup.flush()
            os.fsync(backup.fileno())
        print("原配置备份",backup.name)
        if path.is_symlink() or path.read_bytes()!=previous:
            raise SystemExit("配置已变动，停止写入")
        atomic_write(path,encoded)
    else:
        with path.open("xb") as new:
            new.write(encoded)
    if path.read_bytes()!=encoded:
        raise SystemExit("配置回读失败")


AGENTS="codex claude opencode hermes dsh codebuddy workbuddy doubao trae mcp".split()


def initial_agent(home,agent):
    if agent not in AGENTS:
        raise ValueError("未知 Agent")
    data=home/"user-data"
    data.mkdir(mode=0o700,exist_ok=True)
    path=data/"agent.json"
    if data.resolve()!=data or path.is_symlink():
        raise SystemExit("请核对用户数据目录和 Agent 配置路径")
    if (data/"chives.sqlite").exists() or path.exists():
        print("已保留现有实例的 Agent 选择。需要切换请使用工作台设置。")
        return False
    with tempfile.NamedTemporaryFile(dir=data,delete=False) as out:
        temp=Path(out.name)
    try:
        temp.write_bytes(json.dumps(dict(agent=agent)).encode())
        try:
            # On Windows rename is exclusive, including on volumes without hard links.
            if sys.platform=="win32":
                os.rename(temp,path)
            else:
                os.link(temp,path)
        except FileExistsError:
            print("已有 Agent 选择，保留原设置。")
            return False
        except OSError as exc:
            raise SystemExit("无法安全保存首次 Agent 选择，请不带 --agent 安装并在工作台设置中选择。") from exc
    finally:
        temp.unlink(missing_ok=True)
    print("首次工作台宿主已设为",agent,"。仍须验证连接和任务执行。")
    return True


def host_state(info):
    if info.get("pull") is False:
        return "cli_detected"
    activity=info.get("activity") or {}
    if activity.get("claimed"):
        return "busy"
    if activity.get("waiting"):
        return "waiting"
    return "recent_poll" if info.get("linked") else "not_connected"


QUERY_TOOLS=frozenset("""
    chives_bot chives_market chives_rankings company_announcements company_consensus company_earnings
    company_financials company_holders company_profile company_reports company_risk company_search
    company_valuation convertible_bonds market_bars market_fund_flow market_global market_intraday
    market_limit_pool market_macro market_movers market_northbound market_overview market_quote
    market_sectors market_trading_activity news policy_events public_market_data
""".split())
TASK_TOOLS=frozenset(("chives_next_task","chives_task_tool","chives_answer"))


def check_tool_list(tools, report, assist=False):
    key="assist_tools" if assist else "tools"
    report[key]=len(tools)
    expected=QUERY_TOOLS | TASK_TOOLS if assist else QUERY_TOOLS
    names={tool.name for tool in tools}
    missing=expected-names
    if missing:
        report[key+"_missing"]=sorted(missing)
    if names-expected:
        report[key+"_unexpected"]=len(names-expected)
    if len(names)!=len(tools):
        report[key+"_duplicates"]=len(tools)-len(names)
    flags=sum(getattr(tool.annotations,"readOnlyHint",None) is not (tool.name in QUERY_TOOLS)
              for tool in tools)
    if flags:
        report[key+"_permission_errors"]=flags
    return names==expected and len(names)==len(tools) and not flags


async def probe_tools(report):
    import asyncio
    from mcp import ClientSession,StdioServerParameters
    from mcp.client.stdio import stdio_client
    params=StdioServerParameters(command=sys.executable,args=[str(ROOT/"scripts/chives_mcp.py")],
                                 env={"CHIVESMCP_HOME":str(HOME)})
    with open(os.devnull,"w") as errors:
        async with asyncio.timeout(60),stdio_client(params,errlog=errors) as streams,ClientSession(*streams) as client:
            await client.initialize()
            if not check_tool_list((await client.list_tools()).tools,report):
                return
            report["mcp"]=True
            result=await client.call_tool("chives_market",{})
            if not result.isError:
                page=json.loads(result.content[0].text)
                report["market"]=not page.get("offline") and isinstance(page.get("bots"),list) and type(page.get("cursor")) is int
            result=await client.call_tool("market_bars",dict(code="600519.SH",interval="1d",adjust="none",
                                                          start="2025-04-01",end="2025-04-03",limit=3))
            if not result.isError:
                data=json.loads(result.content[0].text)
                report["quote"]=data.get("status")=="ok" and [row["close"] for row in data["data"]["bars"]]==[1556.02,1549.02,1568.88]


        if report.get("hermes_required"):
            params=StdioServerParameters(command=sys.executable,
                args=[str(ROOT/"scripts/chives_mcp.py"),"--hermes-assets"],
                env={"CHIVESMCP_HOME":str(HOME)})
            async with asyncio.timeout(20),stdio_client(params,errlog=errors) as streams,ClientSession(*streams) as client:
                await client.initialize()
                tools=(await client.list_tools()).tools
                report["hermes_assets_mcp"]=(len(tools)==1 and tools[0].name=="chives_task_tool"
                    and "lease" not in tools[0].inputSchema["properties"]
                    and "id" in tools[0].inputSchema["required"])

        if report.get("assist_required"):
            # Discover the collaboration entry without polling, taking a lease or
            # advancing host readiness. The user may already have work queued.
            params=StdioServerParameters(command=sys.executable,
                args=[str(ROOT/"scripts/chives_mcp.py"),"--assist",report["agent"]],
                env={"CHIVESMCP_HOME":str(HOME)})
            async with asyncio.timeout(20),stdio_client(params,errlog=errors) as streams,ClientSession(*streams) as client:
                await client.initialize()
                report["assist_mcp"]=check_tool_list((await client.list_tools()).tools,report,True)


def hermes_registration():
    """Read the selected Hermes config without running commands from YAML."""
    try:
        folder=Path(os.environ.get("HERMES_HOME") or USER/".hermes").expanduser()
        path=folder/"config.yaml"
        if not folder.is_absolute() or folder.is_symlink() or path.is_symlink():
            return "redirected"
        if not path.exists():
            return "missing"
        if not path.is_file() or path.stat().st_size>2**20:
            return "unreadable"
        import yaml
        class Strict(yaml.SafeLoader):
            def construct_mapping(self,node,deep=False):
                return unique(self.construct_pairs(node,deep=deep))
        with path.open("rb") as stream:
            raw=stream.read(2**20+1)
        if len(raw)>2**20:
            return "unreadable"
        try:
            config=yaml.load(raw.decode("utf-8-sig"),Loader=Strict)
        except yaml.YAMLError:
            return "unreadable"
        if not isinstance(config,dict) or not isinstance(config.get("mcp_servers",{}),dict):
            return "unreadable"
        servers=config.get("mcp_servers",{})
        expected=yaml.safe_load(host_config("hermes",hermes_assets=True))["mcp_servers"]
        for name,spec in expected.items():
            if name not in servers:
                return "missing" if name=="chives" else "query_only"
            entry=servers[name]
            if not isinstance(entry,dict) or entry.get("enabled",True) is not True or entry.get("disabled",False) is not False:
                return "disabled_or_invalid"
            if entry.get("args")!=spec["args"] or entry.get("command")!=spec["command"] or "url" in entry or entry.get("env"):
                return "custom"
        return "matched"
    except (ImportError,OSError,ValueError,TypeError,RecursionError,RuntimeError):
        return "unreadable"


def workbuddy_registration(*, detailed=False):
    """Inspect only the default user entry. Never execute profile commands."""
    folder=USER/".workbuddy"
    path=folder/"mcp.json"
    try:
        if folder.is_symlink() or path.is_symlink() or folder.resolve()!=USER.resolve()/".workbuddy":
            return "redirected"
        if not path.exists():
            return "missing"
        if not path.is_file() or path.stat().st_size>2**20:
            return "unreadable"
        with path.open("rb") as stream:
            raw=stream.read(2**20+1)
        if len(raw)>2**20:
            return "unreadable"
        config=json.loads(raw.decode("utf-8-sig"),object_pairs_hook=unique)
        if (not isinstance(config,dict) or not isinstance(config.get("mcpServers",{}),dict)
                or "mcp" in config or (config and "mcpServers" not in config)):
            return "unreadable"
        servers=config.get("mcpServers",{})
        if "chivesmcp" not in servers:
            return "missing"
        entry=servers["chivesmcp"]
        args=[str(ROOT/"scripts/chives_mcp.py")]
        if entry==dict(command=PYTHON,args=args):
            return "query_owned" if owned_permission_entry(path.resolve(),entry,False) else "query"
        if entry==dict(command=PYTHON,args=[*args,"--assist","workbuddy"]):
            if detailed and owned_permission_entry(path.resolve(),entry,False):
                return "assist_owned"
            return "assist"
        return "different"
    except (OSError,ValueError,RuntimeError):
        return "unreadable"


def hermes_native_probe(executable):
    if not executable.is_absolute() or not executable.is_file():
        return "invalid_python"
    try:
        result=subprocess.run([str(executable),"-B",str(ROOT/"tests/hermes_native.py"),PYTHON],
                              stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL,timeout=75)
    except subprocess.TimeoutExpired:
        return "timeout"
    except OSError:
        return "invalid_python"
    if result.returncode==0 and b"Hermes 29+1 mcp__chives__market_bars " in result.stdout:
        return "quote_verified"
    return {41:"import_failed",42:"tools_mismatch",43:"sdk_incompatible",
            44:"dispatch_failed",45:"quote_unavailable"}.get(result.returncode,"probe_failed")


def diagnose():
    import asyncio
    state=load_address()
    report=dict(workbench=bool(state),agent_e2e="not_tested")
    if not state:
        return report,2
    url=f"http://127.0.0.1:{int(state['port'])}"
    report.update(url=url,settings=url+"/#/settings?tab=models")
    report.update(pending_services=pending_services(state),host="unknown",market=False,
                  quote=False,mcp=False,sync="unknown")
    def get(route):
        with LOCAL.open(f"http://127.0.0.1:{int(state['port'])}/api/chivesmcp/{route}",timeout=5) as reply:
            return json.load(reply)
    try:
        info=get("availability")
        report.update(agent=info["selected"] if info["selected"] in AGENTS else "other",host=host_state(info))
        report["assist_required"]=info.get("pull") is True and report["agent"] in AGENTS
        if report["agent"]=="hermes" and info.get("pull") is False:
            report["hermes_required"]=True
            report["hermes_registration"]=hermes_registration()
            if report["hermes_registration"]!="matched":
                report["next_step"]="check_hermes_mcp_servers"
        if report["agent"]=="workbuddy":
            report["workbuddy_registration"]=workbuddy_registration()
        if report["host"]=="not_connected":
            report["next_step"]="connect_and_poll_in_host"
            report["detected_alternatives"]=[item["id"] for item in info.get("alternatives",[])
                if isinstance(item,dict) and item.get("id") in AGENTS]
        status=get("market/status")
        report.update(sync="error" if status["problem"] else "pending" if status["pending"] else "idle")
    except (OSError,ValueError,TypeError,KeyError):
        pass
    try:
        asyncio.run(probe_tools(report))
    except Exception as exc:
        report["probe_error"]="missing_dependency" if isinstance(exc,ImportError) else "probe_failed"
    ok=(all(report[k] for k in ("mcp","market","quote")) and not report["pending_services"]
        and report["host"] not in ("unknown","not_connected") and report["sync"] in ("idle","pending")
        and (not report.get("assist_required") or report.get("assist_mcp") is True)
        and (not report.get("hermes_required") or (report.get("hermes_assets_mcp") is True
             and report.get("hermes_registration")=="matched"))
        and "probe_error" not in report)
    return report,0 if ok else 1


def host_config(agent,assist=None,trae_cli=False,hermes_assets=False):
    """Return an insertion snippet only, without reading or changing a host profile."""
    if hermes_assets and (agent!="hermes" or assist):
        raise ValueError("Hermes 原生岗位工具与接单模式分开配置")
    if agent not in AGENTS or (assist and assist!=agent) or (trae_cli and agent!="trae"):
        raise ValueError("宿主与接单标识不匹配")
    args=[str(ROOT/"scripts/chives_mcp.py")]
    if assist:
        args.extend(["--assist",assist])
    entry=dict(command=PYTHON,args=args)
    def quote(value):
        return json.dumps(value,ensure_ascii=False).replace(chr(127),chr(92)+"u007f")
    if agent=="codex" or trae_cli:
        return "\n".join(["[mcp_servers.chivesmcp]","command = "+quote(PYTHON),"args = "+quote(args)])
    if agent=="hermes":
        lines=["mcp_servers:","  chives:","    command: "+quote(PYTHON),"    args: "+quote(args)]
        if hermes_assets:
            lines.extend(["  chivesassets:","    command: "+quote(PYTHON),
                          "    args: "+quote([*args,"--hermes-assets"])])
        return "\n".join(lines)
    if agent=="opencode":
        config=dict(mcp=dict(chivesmcp=dict(type="local",command=[PYTHON,*args],enabled=True)))
    elif agent=="dsh":
        config=[dict(insert=[dict(id="chivesmcp-local",name="@deepseek-ai/dsh-mcp-client",
                    config=dict(serverName="chivesmcp",transport="stdio",failOnStartupError=True,**entry))])]
    else:
        if agent=="codebuddy":
            entry["type"]="stdio"
        config=dict(mcpServers=dict(chivesmcp=entry))
    return json.dumps(config,ensure_ascii=False,indent=2)


def main():
    if (RUNTIME/"update-pending.json").exists() and not (sys.argv[1:]==["build"] and os.getenv("CHIVESMCP_UPDATING")=="1"):
        raise SystemExit("升级中断，请先运行 python update.py --recover")
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=["install","check","build","enable","disable","status","doctor","config","link","register","uninstall"],default="install",nargs="?")
    p.add_argument("--skills",action="append",type=Path)
    p.add_argument("--mcp-json",type=Path)
    p.add_argument("--format",choices=["standard","opencode"])
    p.add_argument("--assist",choices=AGENTS)
    p.add_argument("--update-owned",action="store_true",help="切换当前安装已登记的 JSON 入口权限。省略 --assist 恢复仅查询。")
    p.add_argument("--agent",choices=AGENTS,help="首次安装时指定工作台宿主、选择 config 格式或 register --agent workbuddy")
    p.add_argument("--apply",action="store_true")
    p.add_argument("--trae-cli",action="store_true",help="为 TRAE CLI 输出 TOML")
    p.add_argument("--hermes-assets",action="store_true",help="同时输出 Hermes 原生岗位工具入口")
    p.add_argument("--hermes-python",type=Path,help="doctor 使用指定的 Hermes Python 经宿主注册表查询日线")
    opt=p.parse_args()
    if opt.hermes_python and opt.action!="doctor":
        p.error("--hermes-python 仅用于 doctor")
    if opt.hermes_assets and (opt.action not in ("config","install") or opt.agent!="hermes" or opt.assist):
        p.error("--hermes-assets 仅用于 Hermes 原生安装或配置，不能同时使用 --assist")
    if opt.action=="config":
        if not opt.agent or opt.skills or opt.apply or opt.update_owned or opt.mcp_json or opt.format:
            p.error("config 需要 --agent，可另选同名 --assist、Trae 的 --trae-cli 或 Hermes 的 --hermes-assets")
        if opt.assist and opt.assist!=opt.agent or opt.trae_cli and opt.agent!="trae":
            p.error("请核对宿主与接单标识，--trae-cli 仅适用于 trae")
        if hasattr(sys.stdout,"reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        print(host_config(opt.agent,opt.assist,opt.trae_cli,opt.hermes_assets))
        return
    if opt.trae_cli and (opt.action!="install" or opt.agent!="trae"):
        p.error("--trae-cli 仅用于安装或输出 trae 的配置")
    if opt.agent and opt.action=="register":
        if opt.agent!="workbuddy" or opt.assist not in (None,"workbuddy") or opt.format or opt.mcp_json:
            p.error("自动登记仅支持 --agent workbuddy，可另加 --assist workbuddy。指定配置文件时请去掉 --agent")
        folder=USER/".workbuddy"
        if folder.is_symlink() or folder.resolve()!=USER.resolve()/".workbuddy":
            p.error("WorkBuddy 配置目录已重定向，请核对后显式指定 --mcp-json")
        opt.mcp_json=folder/"mcp.json"
    elif opt.agent and opt.action!="install":
        p.error("--agent 仅用于 install、config 或 register")
    if opt.action=="uninstall" and opt.skills:
        p.error("卸载仅使用本次安装登记，不能指定其他技能目录")
    if opt.apply and opt.action!="uninstall":
        p.error("--apply 仅用于 uninstall")
    if opt.action=="register" and not opt.mcp_json:
        p.error("register 需要 --mcp-json")
    if opt.update_owned and opt.action!="register":
        p.error("--update-owned 仅用于 register")
    if opt.action!="register" and (opt.mcp_json or opt.assist or opt.format):
        p.error("--mcp-json、--format 和 --assist 仅用于 register")
    if os.name!="nt":
        os.umask(0o077)
    if opt.action in ("install","build","check","doctor","enable"):
        from start import restore_user_site
        restore_user_site()
    if opt.action=="doctor":
        report,code=diagnose()
        if opt.hermes_python and report["workbench"]:
            report["hermes_native"]=hermes_native_probe(opt.hermes_python)
            if report["hermes_native"]!="quote_verified":
                code=1
        print(json.dumps(report,ensure_ascii=True))
        raise SystemExit(code)
    if opt.action=="uninstall":
        if opt.apply:
            RUNTIME.mkdir(parents=True,exist_ok=True)
        uninstall(opt.apply)
        return
    if opt.action=="register":
        if opt.agent=="workbuddy":
            if opt.update_owned and not opt.mcp_json.is_file():
                p.error("尚未登记 WorkBuddy，请先去掉 --update-owned")
            opt.mcp_json.parent.mkdir(mode=0o700,exist_ok=True)
        args=[str(ROOT/"scripts/chives_mcp.py")]
        if opt.assist:
            args.extend(["--assist",opt.assist])
        if opt.format=="opencode" and opt.assist not in (None,"opencode"):
            p.error("OpenCode 配置不能领取其他宿主的任务")
        register_json(opt.mcp_json,dict(command=PYTHON,args=args),opt.format=="opencode",opt.update_owned)
        return
    if opt.action=="status":
        print(json.dumps(load_address(),ensure_ascii=False))
        return
    RUNTIME.mkdir(parents=True,exist_ok=True)
    if opt.action=="check":
        ensure_dependencies()
        node()
        print("Chives",VERSION,platform.system(),sys.version.split()[0],"依赖已核对")
        binary=os.environ.get("CN_MARKET_GATEWAY_PDFTOTEXT") or shutil.which("pdftotext")
        if not binary or not os.path.isfile(binary) or not os.access(binary,os.X_OK):
            if os.environ.get("CN_MARKET_GATEWAY_PDFTOTEXT"):
                raise SystemExit("指定的 CN_MARKET_GATEWAY_PDFTOTEXT 不可执行，请修正路径或清除该变量。")
            run([PYTHON,"-B","-c","import pypdf; print('PDF: pypdf',pypdf.__version__)"])
    if opt.action in ("install","build"):
        prepare()
        remember_user_site()
    if opt.action in ("build","enable"):
        refresh_copies()
    if opt.action in ("install","link"):
        link_skills(opt.skills or [USER/".agents/skills"])
    if opt.agent:
        initial_agent(HOME,opt.agent)
    if opt.action in ("install","enable","disable"):
        service("disable" if opt.action=="disable" else "enable")
    if opt.action=="install":
        from scripts.desktop_shortcut import create
        try:
            print("桌面快捷方式",create(load_address()["port"]))
        except (OSError,subprocess.SubprocessError,KeyError,ValueError):
            print("桌面快捷方式未完成。请检查桌面权限或同名文件，在设置 → 本地服务中重新创建。",file=sys.stderr)
    if opt.action=="install" and opt.agent:
        print(host_config(opt.agent,None,opt.trae_cli,opt.hermes_assets))
    elif opt.action in ("install","link"):
        print(json.dumps(dict(mcpServers=dict(chivesmcp=dict(command=PYTHON,args=[str(ROOT/"scripts/chives_mcp.py")]))),ensure_ascii=False))


if __name__=="__main__":
    # Local Agent and Node pipes exchange UTF-8 independently of the console code page.
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if hasattr(stream,"reconfigure") and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    main()
