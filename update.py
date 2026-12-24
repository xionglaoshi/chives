"""Verify, stage and roll back a local Chives source update. Private state stays in place."""
from __future__ import annotations
from pathlib import Path
import shutil
from contextlib import nullcontext
import argparse,hashlib,json,os,re,sys,subprocess,tempfile,zipfile
from scripts.release import target,portable_names
from start import ROOT,RUNTIME,exclusive,HOME,VERSION
from urllib.request import build_opener,HTTPRedirectHandler
from urllib.error import HTTPError


RELEASES="https://150.158.11.154/chivesmcp/releases/"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None


def artifact(name,limit):
    with build_opener(NoRedirect).open(RELEASES+name,timeout=45) as response:
        if response.status!=200:
            raise ValueError("发行文件响应异常")
        body=response.read(limit+1)
        if len(body)>limit:
            raise ValueError("发行文件超出大小限制")
        return body


def latest(destination=None):
    result=dict(current=VERSION)
    if (ROOT/".git").exists() and destination is None and RELEASES.startswith("https://150.158.11.154/"):
        url="https://raw.githubusercontent.com/xionglaoshi/chives/main/VERSION"
        with build_opener(NoRedirect).open(url,timeout=12) as reply:
            version=reply.read(64).decode("ascii").strip()
        if not re.fullmatch(r"[0-9]{1,9}(?:\.[0-9]{1,9}){2}",version):
            raise ValueError("GitHub 版本信息无效")
        return dict(result,latest=version,status="available" if read_version(version)>read_version(VERSION) else "current")
    try:
        raw=artifact("latest.json",4096)
    except HTTPError as error:
        if error.code!=404:
            raise
        error.close()
        return dict(result,status="unpublished")
    info=json.loads(raw)
    name="ChivesMCP-latest.zip"
    if (not isinstance(info,dict) or info.get("filename")!=name or
            type(info.get("size")) is not int or not 0<info["size"]<=120_000_000 or
            not isinstance(info.get("version"),str) or not re.fullmatch(r"[0-9]{1,9}(?:\.[0-9]{1,9}){2}",info["version"]) or
            not isinstance(info.get("sha256"),str) or not re.fullmatch("[0-9a-f]{64}",info["sha256"])):
        raise ValueError("发行清单格式不正确")
    version=info["version"]
    digest=info["sha256"]
    result.update(latest=version,sha256=digest,size=info["size"])
    if read_version(version)<=read_version(VERSION):
        return dict(result,status="current")
    if destination is None:
        return dict(result,status="available")
    parent=destination.expanduser().resolve(strict=True)
    if not parent.is_dir() or parent.is_relative_to(ROOT):
        raise ValueError("请选择安装目录之外的已有下载目录")
    if artifact(name+".sha256",256).decode("ascii").strip()!=digest+"  "+name:
        raise ValueError("清单与校验文件不一致，请稍后重试")
    body=artifact(name,info["size"])
    if len(body)!=info["size"] or sha(body)!=digest:
        raise ValueError("下载文件与清单不一致，请稍后重试")
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        staged=Path(temp)/"ChivesMCP.zip"
        staged.write_bytes(body)
        spec=verify(staged,digest,Path(temp)/"verified")
        if spec["version"]!=version:
            raise ValueError("包内版本与清单不符")
        output=Path(tempfile.mkdtemp(prefix="ChivesMCP-"+version+"-",dir=parent))
        final=output/("ChivesMCP-"+version+".zip")
        os.replace(staged,final)
        final.with_suffix(".zip.sha256").write_bytes((digest+"  "+final.name+"\n").encode())
    return dict(result,status="downloaded",archive=str(final))


def read_version(v):
    if not re.fullmatch(r"\d+\.\d+\.\d+",v):
        raise ValueError("必须是三段式版本")
    return tuple(map(int,v.split(".")))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify(path,expected,stage):
    if path.stat().st_size>120_000_000 or sha(path.read_bytes())!=expected.lower():
        raise ValueError("压缩包大小或 SHA-256 不符")
    with zipfile.ZipFile(path) as z:
        if len(z.infolist())>10000 or sum(x.file_size for x in z.infolist())>300_000_000:
            raise ValueError("解包大小超限")
        manifest=z.read("chivesmcp/FILES.json")
        spec=json.loads(manifest)
        files=spec["files"]
        portable_names(files)
        if len(z.infolist())!=len(files)+1:
            raise ValueError("包内清单数量不符")
        for name,digest in files.items():
            dest=target(stage,name)
            content=z.read("chivesmcp/"+name)
            if sha(content)!=digest:
                raise ValueError("文件校验失败 "+name)
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(content)
        (stage/"FILES.json").write_bytes(manifest)
        if (stage/"VERSION").read_text(encoding="utf-8").strip()!=spec["version"]:
            raise ValueError("版本标记不一致")
        return spec


PENDING=RUNTIME/"update-pending.json"


def build(cwd):
    subprocess.run([sys.executable,"-B","install.py","build"],cwd=cwd,check=True,
                   env=dict(os.environ,CHIVESMCP_HOME=str(cwd),CHIVESMCP_UPDATING="1"))


def restore():
    info=json.loads(PENDING.read_bytes())
    if not re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+-[a-z0-9_]+",info["backup"]):
        raise ValueError("备份名称异常")
    backup=ROOT/"backups"/info["backup"]
    if backup.resolve()!=backup:
        raise ValueError("备份路径异常")
    def manifest(name):
        path=backup/name
        data=path.read_bytes()
        if path.resolve()!=path or sha(data)!=info[name]:
            raise ValueError("清单异常 "+name)
        files=json.loads(data)["files"]
        return {**files,"FILES.json":sha(data)}
    old=manifest("FILES.json")
    new=manifest("incoming.json")
    def checked(base,name):
        if name!="FILES.json":
            return target(base,name)
        p=base/name
        if p.resolve()!=p:
            raise ValueError("清单路径异常")
        return p
    for name,digest in old.items():
        if sha(checked(backup,name).read_bytes())!=digest:
            raise ValueError("备份损坏 "+name)
    for name in old.keys()|new.keys():
        p=checked(ROOT,name)
        if p.exists() and sha(p.read_bytes()) not in (old.get(name),new.get(name)):
            raise ValueError("已保护中断后的本机修改 "+name)
    with tempfile.TemporaryDirectory(dir=ROOT,prefix=".restore-") as tmp:
        for name in old:
            dest=checked(ROOT,name)
            dest.parent.mkdir(parents=True,exist_ok=True)
            copy=Path(tmp)/"source"
            shutil.copy2(backup/name,copy)
            os.replace(copy,dest)
        for name in new.keys()-old.keys():
            checked(ROOT,name).unlink(missing_ok=True)
    build(ROOT)
    PENDING.unlink()
    print("已恢复",backup.name)


def upgrade(path,checksum,supervised=False):
    if HOME!=ROOT or (ROOT/".git").exists() or not (ROOT/"FILES.json").is_file():
        raise SystemExit("只在 ZIP 安装目录执行。开发仓库请通过 Git 检查后更新。")
    RUNTIME.mkdir(exist_ok=True)
    with (nullcontext() if supervised else exclusive()),tempfile.TemporaryDirectory(dir=ROOT,prefix=".update-") as work:
        if PENDING.exists():
            raise SystemExit("请先运行 python update.py --recover")
        work=Path(work)
        old=json.loads((ROOT/"FILES.json").read_bytes())
        new=verify(path,checksum,work)
        if read_version(new["version"])<=read_version(old["version"]):
            raise ValueError("没有更高版本")
        for name,digest in old["files"].items():
            if sha(target(ROOT,name).read_bytes())!=digest:
                raise ValueError("已保护本机修改 "+name)
        for name in set(new["files"])-set(old["files"]):
            if target(ROOT,name).exists():
                raise ValueError("已有同名文件 "+name)
        build(work)
        history=ROOT/"backups"
        if history.resolve()!=history:
            raise ValueError("备份目录异常")
        history.mkdir(exist_ok=True)
        backup=Path(tempfile.mkdtemp(prefix=old["version"]+"-",dir=history))
        for name in [*old["files"],"FILES.json"]:
            dest=backup/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(ROOT/name,dest)
            if name!="FILES.json" and sha(dest.read_bytes())!=old["files"][name]:
                raise ValueError("备份校验失败 "+name)
        shutil.copy2(work/"FILES.json",backup/"incoming.json")
        info={name:sha((backup/name).read_bytes()) for name in ("FILES.json","incoming.json")}
        info["backup"]=backup.name
        marker=backup/"pending"
        marker.write_text(json.dumps(info),encoding="utf8")
        os.replace(marker,PENDING)
        try:
            for name in [*new["files"],"FILES.json"]:
                dest=ROOT/name
                dest.parent.mkdir(parents=True,exist_ok=True)
                os.replace(work/name,dest)
            for name in old["files"].keys()-new["files"].keys():
                target(ROOT,name).unlink()
            build(ROOT)
            PENDING.unlink()
        except BaseException:
            restore()
            raise
        print("已更新至",new["version"],"原文件保留于",backup)


def upgrade_latest():
    if (ROOT/".git").exists():
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()
        if git("branch", "--show-current") != "main" or git("status", "--porcelain"):
            raise ValueError("请先处理本机未提交的改动，并切换到 main 分支。")
        previous = git("rev-parse", "HEAD")
        git("fetch", "--no-tags", "https://github.com/xionglaoshi/chives.git", "refs/heads/main")
        incoming = git("rev-parse", "FETCH_HEAD")
        if read_version(git("show", incoming+":VERSION")) <= read_version(VERSION):
            return
        if git("status", "--porcelain") or git("rev-parse", "HEAD") != previous:
            raise ValueError("更新期间本机源码有改动，请重试。")
        git("merge", "--ff-only", incoming)
        try:
            build(ROOT)
        except BaseException:
            git("reset", "--keep", previous)
            build(ROOT)
            raise
    else:
        with tempfile.TemporaryDirectory() as temp:
            release = latest(Path(temp))
            if release["status"] == "downloaded":
                upgrade(Path(release["archive"]), release["sha256"], supervised=True)


if __name__=="__main__":
    # Local Agent and Node pipes exchange UTF-8 independently of the console code page.
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if hasattr(stream,"reconfigure") and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser=argparse.ArgumentParser()
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument("--recover",action="store_true")
    modes.add_argument("--apply-latest",action="store_true")
    modes.add_argument("--check",action="store_true")
    modes.add_argument("--download",type=Path)
    parser.add_argument("zip",type=Path,nargs="?")
    parser.add_argument("sha256",nargs="?")
    args=parser.parse_args()
    if args.recover:
        if args.zip or args.sha256 or HOME!=ROOT or (ROOT/".git").exists() or not PENDING.exists():
            parser.error("当前 ZIP 安装目录没有待恢复升级，或参数不正确")
        with exclusive():
            restore()
    elif args.apply_latest:
        if args.zip or args.sha256:
            parser.error("自动更新不接受本地安装参数")
        lock=RUNTIME/"sidebar-update"
        lock.mkdir(exist_ok=True)
        with exclusive(lock):
            upgrade_latest()
    elif args.check or args.download:
        if args.zip or args.sha256:
            parser.error("检查或下载时请勿混用本地安装参数")
        print(json.dumps(latest(args.download),ensure_ascii=False))
    elif args.zip and args.sha256:
        upgrade(args.zip,args.sha256)
    else:
        parser.error("请选择 --check、--download 目录，或提供本地 ZIP 路径与 SHA256")
