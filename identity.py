"""Offline file for transferring ownership. Never logs a bearer or recovery secret."""
from __future__ import annotations
import sys
import argparse
from contextlib import contextmanager
import runpy
import tempfile
import zipfile
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import urllib.request
import urllib.error
from start import HOME, RUNTIME, exclusive

OFFICIAL = "https://150.158.11.154/chivesmcp"
ENDPOINT = os.environ.get("CHIVESMCP_HUB",OFFICIAL).rstrip("/")
PRIVATE = HOME/"user-data/secrets/market"
DEVICE = PRIVATE/"device.json"
STAGED = PRIVATE/"transfer.json"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def send(path, token, body):
    url = urllib.request.urlparse(ENDPOINT)
    if ENDPOINT != "https://150.158.11.154/chivesmcp" and not (
            url.scheme=="http" and url.hostname=="127.0.0.1" and os.environ.get("CHIVESMCP_HOME")):
        raise ValueError("恢复仅支持官方服务或本机隔离测试")
    request=urllib.request.Request(ENDPOINT+"/v1/"+path,data=json.dumps(body).encode(),
        headers={"Content-Type":"application/json","Authorization":"Bearer "+token})
    with urllib.request.build_opener(NoRedirect).open(request,timeout=10) as reply:
        return json.load(reply)


def read(path):
    if path.is_symlink() or path.stat().st_size>2048:
        raise ValueError("文件无效")
    obj=json.loads(path.read_text(encoding="utf8"))
    if not re.fullmatch(r"u_[0-9a-f]{32}",obj.get("uid","")) or not re.fullmatch(r"[0-9a-f]{64}",obj.get("recovery","")):
        raise ValueError("文件不完整")
    if obj.get("endpoint", OFFICIAL) != ENDPOINT:
        raise ValueError("身份绑定的市场地址不一致，请使用原服务地址")
    return obj


def save(path,obj):
    with path.open("x",encoding="utf8") as out:
        json.dump(obj,out)
        out.flush()
        os.fsync(out.fileno())


def register(identity):
    return send("devices",identity["device"],dict(uid=identity["uid"],recoveryHash=digest(identity["recovery"])))["registered"]


def export(path):
    original=read(DEVICE)
    if not register(original):
        raise ValueError("尚未得到服务器确认")
    save(path,dict(format=1,uid=original["uid"],recovery=original["recovery"],endpoint=ENDPOINT))
    return original["uid"]


@contextmanager
def stage_transfer(archive,uid):
    if archive is None:
        yield
        return
    repo=Path(__file__).resolve().parent
    backup_type=runpy.run_path(str(repo/"scripts/workbench-backup.py"))["Backup"]
    backup=backup_type(repo,HOME/"user-data")
    destination=backup.pending
    if destination.exists() or destination.is_symlink():
        raise ValueError("已有待导入的数据，请先检查上次导入状态")
    backup.state.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=backup.state,prefix="identity-") as tmp:
        backup.pending=Path(tmp)/"validated"
        backup.prepare("user",archive,expected_uid=uid)
        queue=backup.pending/"files/user-data/secrets/market/outbox.sqlite"
        heads=[]
        if queue.exists():
            db=sqlite3.connect(queue.as_uri()+"?mode=ro",uri=True)
            try:
                heads=db.execute("SELECT bot,ack FROM targets WHERE ack>0 ORDER BY bot").fetchall()
            finally:
                db.close()
        yield {"headsHash":digest(json.dumps(heads))}
        try:
            if destination.exists() or destination.is_symlink():
                raise FileExistsError
            backup.pending.rename(destination)
        except OSError as err:
            raise ValueError("身份已迁移，换机包未登记。请启动后从备份及导入手动导入原 ZIP，不要再次接管身份。") from err


def restore(path,archive=None):
    original=read(path)
    if original.get("endpoint")!=ENDPOINT or original.get("format")!=1:
        raise ValueError("文件来自其他服务或版本")
    RUNTIME.mkdir(parents=True,exist_ok=True)
    PRIVATE.mkdir(parents=True,exist_ok=True)
    with exclusive(),stage_transfer(archive,original["uid"]) as guard:
        uid=original["uid"]
        if DEVICE.exists() and read(DEVICE)["uid"]!=uid:
            raise ValueError("本机已有其他身份。请先备份，使用新目录迁移。")
        if not DEVICE.exists() and (PRIVATE/"outbox.sqlite").exists():
            with sqlite3.connect(PRIVATE/"outbox.sqlite") as db:
                if db.execute("SELECT count(*) FROM pending").fetchone()[0]:
                    raise ValueError("有尚未核对的上报记录，请先从本地备份恢复设备资料。")
        retry=STAGED.exists()
        if retry:
            replacement=read(STAGED)
            if replacement["uid"]!=uid:
                raise ValueError("上次迁移尚未完成")
            try:
                if register(replacement):
                    if replacement.get("headsHash")!=(guard or {}).get("headsHash"):
                        raise ValueError("请使用上次迁移时的原换机包重试")
                    os.replace(STAGED,DEVICE)
                    return uid
            except urllib.error.HTTPError as err:
                if err.code!=403:
                    raise
            if replacement.get("headsHash")!=(guard or {}).get("headsHash"):
                raise ValueError("请使用上次迁移时的原换机包重试")
        else:
            replacement=dict(uid=uid,endpoint=ENDPOINT,device=secrets.token_hex(32),recovery=secrets.token_hex(32))
            replacement.update(guard or {})
            save(STAGED,replacement)
        try:
            result=send("recovery",original["recovery"],dict(uid=uid,deviceHash=digest(replacement["device"]),
                                                            recoveryHash=digest(replacement["recovery"]),**(guard or {})))
        except urllib.error.HTTPError as err:
            if err.code==409 or (err.code==403 and not retry):
                STAGED.unlink()
            raise
        if not result.get("rotated") or not register(replacement):
            raise ValueError("服务器未确认，请保留原文件并重试")
        os.replace(STAGED,DEVICE)
        return uid


if __name__=="__main__":
    # Local Agent and Node pipes exchange UTF-8 independently of the console code page.
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if hasattr(stream,"reconfigure") and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=["export","restore"])
    parser.add_argument("file",type=Path)
    parser.add_argument("--backup",type=Path,help="与 restore 配合，先校验换机用户数据 ZIP，再迁移身份")
    args=parser.parse_args()
    if args.backup and args.action!="restore":
        parser.error("--backup 仅支持 restore")
    if os.name!="nt":
        os.umask(0o077)
    try:
        uid=export(args.file) if args.action=="export" else restore(args.file,args.backup)
        if args.backup:
            print("换机包校验通过，已登记首次启动导入。启动后请在备份及导入检查结果。")
        print(uid, "恢复文件已生成，请离线妥善保存。" if args.action=="export" else "身份已迁移，旧凭据已失效，请重新导出恢复文件。")
    except urllib.error.HTTPError as err:
        if err.code==409:
            raise SystemExit("换机包与服务器 Bot 记录不一致，原设备仍可使用。请在原机同步并重新导出换机包。") from None
        raise SystemExit(f"身份请求失败 HTTP {err.code}，请检查文件、设备和服务状态。") from None
    except (ValueError,OSError,KeyError,TypeError,sqlite3.Error,zipfile.BadZipFile,RuntimeError) as err:
        raise SystemExit("操作未完成。请检查文件、服务和目录状态。"+(str(err) if isinstance(err,ValueError) else type(err).__name__)) from None
