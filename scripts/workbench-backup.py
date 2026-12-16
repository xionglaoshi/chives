"""Portable ZIP backups for a workbench, with validated offline restoration."""
from __future__ import annotations

import argparse
from contextlib import closing
import datetime
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import stat
import uuid
import zipfile

FORMAT = "chives-workbench-zip-v1"
ASSET_DIRS = {"equity-research"}
WORKSPACE_ASSETS = {"reports", "charts", "data", "scripts", "scratch"}
ENGINE_DIRS = {"surge", "market", "marketdata", "strategy-hub", "watch", "hub", "paper", "hotspots"}
WORKBENCH_DB = "user-data/chives.sqlite"
SQLITE_HEADER = b"SQLite format 3\0"
SIDECARS = ("-wal", "-shm", "-journal")
NOISE = {".DS_Store", "__pycache__", "node_modules", ".git"}
FUND_ID = re.compile(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)*_fund(?:[2-9]|[1-9][0-9]+)?")
FUND_REQUIRED = {"identity.json", "fund/account.json", "strategy/strategy.json", "versions/initial-package.json"}


class Backup:
    def __init__(self, repo: Path, data: Path):
        self.repo, self.data = repo.resolve(), data.resolve()
        self.state = self.data.parent / (".chives-backup-" + self.data.name)
        self.pending = self.state / "pending"
        self.fund_bots = (self.data.parent if self.data.name == "user-data" else self.data) / "bots"
        self.roots = {
            "user-data": self.data,
            "fund-bots": self.fund_bots,
            "workspace": Path(os.environ.get("CHIVES_WORKSPACE_DIR") or self.data.parent / "workspace").absolute(),
            "public-data": self.data.parent / "public-data",
            "runtime": self.repo / "runtime",
            "featured-data": self.repo / "featured-data",
        }

    def target(self, name: str, kind: str) -> Path:
        parts = name.split("/")
        if len(parts) < 2 or any(p in {"", ".", ".."} for p in parts) or any(
            c in name for c in ("\\", "\0", "\n", "\r")
        ) or (os.name == "nt" and any(":" in p for p in parts)):
            raise ValueError("备份含无效路径")
        root, branch = parts[:2]
        if root not in self.roots or any(p in NOISE for p in parts[1:]):
            raise ValueError("备份含范围外文件")
        if root == "fund-bots":
            allowed = (kind == "user" and len(parts) >= 3 and len(branch) <= 32 and FUND_ID.fullmatch(branch)
                       and not any(self.ephemeral(part) or part.endswith(".tmp") for part in parts[2:]))
        elif root in {"workspace", "user-data"}:
            allowed = self.generated(parts) == (kind == "assets")
        else:
            allowed = kind == "assets" and (
                root in {"public-data", "featured-data"} or root == "runtime" and branch in ENGINE_DIRS and not self.ephemeral(parts[-1])
            )
        if not allowed or parts[-1].endswith(SIDECARS):
            raise ValueError("备份含范围外文件")
        base = self.roots[root]
        path = base.joinpath(*parts[1:])
        if root == "user-data" and self.fund_bots == self.data / "bots" and branch == "bots" and len(parts) >= 4:
            fund, member = parts[2], "/".join(parts[3:])
            if fund.startswith("_fund-install-") or FUND_ID.fullmatch(fund) and (
                fund in self.installed_funds() or member in FUND_REQUIRED
            ):
                raise ValueError("基金 Bot 实例必须通过独立备份目录恢复")
        if path == self.fund_bots.parent / ".fund-install.sqlite":
            raise ValueError("本机创建锁不属于备份")
        if path.resolve() != path:
            raise ValueError("备份路径涉及软链接")
        return path

    @staticmethod
    def generated(parts: list[str]) -> bool:
        if parts[0] == "workspace":
            return len(parts) > 4 and parts[1] == "bots" and parts[3] in WORKSPACE_ASSETS
        return parts[1] in ASSET_DIRS or (
            len(parts) > 5 and parts[1] == "bots" and parts[3] == "workspace" and parts[4] in WORKSPACE_ASSETS
        )

    @staticmethod
    def ephemeral(name: str) -> bool:
        return name.endswith((".pid", ".lock", ".log", ".sock")) or name.startswith(".")

    def entries(self, kind: str):
        funds = self.installed_funds()
        roots = (
            [("user-data", self.data), ("workspace", self.roots["workspace"]),
             *[(f"fund-bots/{fund}", self.fund_bots / fund) for fund in funds]]
            if kind == "user"
            else [
                ("public-data", self.roots["public-data"]),
                ("featured-data", self.roots["featured-data"]),
                *[(f"user-data/{n}", self.data / n) for n in sorted(ASSET_DIRS)],
                ("workspace", self.roots["workspace"]),
                ("user-data/bots", self.data / "bots"),
                *[(f"runtime/{n}", self.roots["runtime"] / n) for n in sorted(ENGINE_DIRS)],
            ]
        )
        for prefix, base in roots:
            if not base.exists() or base.is_symlink():
                continue
            for root, dirs, files in os.walk(base, onerror=lambda err: (_ for _ in ()).throw(err)):
                current = Path(root)
                dirs[:] = sorted(d for d in dirs if d not in NOISE and not (current / d).is_symlink()
                                 and not (prefix == "user-data" and current == base and d in ASSET_DIRS)
                                 and not (current == self.fund_bots and (d in funds or d.startswith("_fund-install-")))
                                 and not (prefix.startswith("fund-bots/") and self.ephemeral(d)))
                for name in sorted(files):
                    source = current / name
                    if name in NOISE or name.endswith(SIDECARS) or source.is_symlink():
                        continue
                    if source == self.fund_bots.parent / ".fund-install.sqlite":
                        continue
                    if prefix.startswith("runtime/") and self.ephemeral(name):
                        continue
                    if prefix.startswith("fund-bots/") and (self.ephemeral(name) or name.endswith(".tmp")):
                        continue
                    if not stat.S_ISREG(source.stat().st_mode):
                        continue
                    member = prefix + "/" + source.relative_to(base).as_posix()
                    parts = member.split("/")
                    if parts[0] in {"workspace", "user-data"} and self.generated(parts) != (kind == "assets"):
                        continue
                    yield member, self.target(member, kind)

    def installed_funds(self):
        if not self.fund_bots.is_dir() or self.fund_bots.is_symlink():
            return []
        return sorted(path.name for path in self.fund_bots.iterdir()
                      if path.is_dir() and not path.is_symlink() and len(path.name) <= 32 and FUND_ID.fullmatch(path.name)
                      and (path / "identity.json").is_file() and not (path / "identity.json").is_symlink())

    @staticmethod
    def fund_files(files):
        result = {}
        for name in files:
            if name.startswith("fund-bots/"):
                _, fund, member = name.split("/", 2)
                result.setdefault(fund, set()).add(member)
        return result

    def validate_funds(self, base: Path, files):
        for fund, members in self.fund_files(files).items():
            path = base / fund
            if not FUND_REQUIRED <= members or not {"bot.yaml", "versions/legacy-bot.yaml"} & members:
                raise ValueError("基金 Bot 备份缺少已提交的实例文件 " + fund)
            identity = json.loads((path / "identity.json").read_text(encoding="utf-8"))
            ledger = json.loads((path / "fund/account.json").read_text(encoding="utf-8"))
            if (not isinstance(identity, dict) or identity.get("id") != fund or not identity.get("accountId")
                    or not isinstance(ledger, dict) or not isinstance(ledger.get("state"), dict)
                    or ledger["state"].get("id") != identity["accountId"]):
                raise ValueError("基金 Bot 备份的实例与账本身份不匹配 " + fund)
            if "manifest.json" in members:
                inventory = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
                required = {"versions/initial-package.json"}
                if identity.get("legacy") is True:
                    required.add("versions/legacy-bot.yaml")
                if not isinstance(inventory, dict) or inventory.get("format") != 1:
                    raise ValueError("基金 Bot 文件清单版本无效 " + fund)
                hashes = inventory.get("files")
                if (inventory.get("instanceId") != identity.get("instanceId")
                        or inventory.get("packageDigest") != identity.get("packageDigest")
                        or not isinstance(hashes, dict) or set(hashes) != required or not required <= members
                        or any(hashlib.sha256((path / name).read_bytes()).hexdigest() != value
                               for name, value in hashes.items())):
                    raise ValueError("基金 Bot 文件清单与原始资料不一致 " + fund)

    def fund_snapshot_stamp(self, files):
        def stamp(path):
            if not path.exists():
                return None
            info = path.stat()
            return info.st_ino, info.st_size, info.st_mtime_ns
        return {
            fund: tuple(stamp(self.fund_bots / fund / path) for path in (
                "identity.json", "fund/account.json", "versions/history.json", "manifest.json",
                "cards/profile.json", "cards/performance.json", "cards/board.json"))
            for fund in self.fund_files(files)
        }

    @staticmethod
    def is_sqlite(path: Path) -> bool:
        with path.open("rb") as f:
            return f.read(16) == SQLITE_HEADER

    @staticmethod
    def snapshot(path: Path, target: Path):
        def copy(mode):
            with closing(sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=30)) as src:
                with closing(sqlite3.connect(target)) as dst:
                    src.backup(dst)
                    dst.execute("PRAGMA journal_mode=DELETE")
        try:
            copy("ro")
        except sqlite3.OperationalError as error:
            # Some SQLite builds cannot establish a read-only WAL view after the
            # last writer has removed its sidecars. Reopen the existing database
            # to let SQLite manage the sidecars without modifying its tables.
            code = getattr(error, "sqlite_errorcode", None)
            if (code is not None and (code & 0xFF) != 14) or (
                    code is None and str(error) != "unable to open database file"):
                raise
            target.unlink(missing_ok=True)
            copy("rw")

    def export(self, kind: str, output: Path, *, require_database=True):
        entries = list(self.entries(kind))
        names = [name for name, _ in entries]
        before = self.fund_snapshot_stamp(names)
        self.validate_funds(self.fund_bots, names)
        if require_database and kind == "user" and not any(name == WORKBENCH_DB for name, _ in entries):
            raise ValueError("未找到工作台用户数据库")
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
            snap = output.with_name(output.name + ".sqlite")
            try:
                for name, path in entries:
                    if self.is_sqlite(path):
                        self.snapshot(path, snap)
                        archive.write(snap, name)
                        snap.unlink()
                    else:
                        archive.write(path, name)
                if before != self.fund_snapshot_stamp(names):
                    raise ValueError("基金 Bot 在备份过程中发生结算或身份更新，请重试")
                archive.writestr("manifest.json", json.dumps({
                    "format": FORMAT, "kind": kind, "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "entries": names,
                }, ensure_ascii=False))
            finally:
                snap.unlink(missing_ok=True)
        return {"files": len(entries)}

    def status(self):
        if self.pending.exists():
            return json.loads((self.pending / "receipt.json").read_text(encoding="utf-8"))
        receipt = self.state / "last.json"
        return json.loads(receipt.read_text(encoding="utf-8")) if receipt.exists() else {"status": "idle"}

    @staticmethod
    def save_json(path: Path, value):
        tmp = path.with_name(path.name + "." + uuid.uuid4().hex)
        with os.fdopen(os.open(tmp, os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600), "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False)
        os.replace(tmp, path)

    def prepare(self, kind: str, archive_path: Path):
        self.state.mkdir(mode=0o700, exist_ok=True, parents=True)
        if self.pending.exists():
            raise ValueError("已有等待重启的导入")
        staging = self.state / ("prepare-" + uuid.uuid4().hex)
        staging.mkdir(mode=0o700)
        try:
            with zipfile.ZipFile(archive_path) as archive:
                members = archive.infolist()
                names = [item.filename for item in members]
                if len(set(name.casefold() for name in names)) != len(names) or "manifest.json" not in names:
                    raise ValueError("备份文件缺少清单或文件名冲突")
                with archive.open("manifest.json") as stream:
                    raw = stream.read(32 * 1024 * 1024 + 1)
                if len(raw) > 32 * 1024 * 1024:
                    raise ValueError("ZIP 清单过大")
                manifest = json.loads(raw)
                files = [name for name in names if name != "manifest.json"]
                if (not isinstance(manifest, dict) or manifest.get("format") != FORMAT or manifest.get("kind") != kind
                        or manifest.get("entries") != files or (kind == "user" and WORKBENCH_DB not in files)):
                    raise ValueError("ZIP 类型或文件清单不匹配")
                if sum(i.file_size for i in members) > shutil.disk_usage(self.state).free:
                    raise ValueError("磁盘空间不足，无法暂存导入文件")
                for member in members:
                    name = member.filename
                    if name == "manifest.json":
                        continue
                    if member.is_dir() or stat.S_ISLNK(member.external_attr >> 16):
                        raise ValueError("ZIP 含不支持的目录或链接记录")
                    self.target(name, kind)
                    out = staging / "files" / PurePosixPath(name)
                    out.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    with archive.open(member) as source, out.open("xb") as dest:
                        shutil.copyfileobj(source, dest)
                    out.chmod(0o600)
                    if name == WORKBENCH_DB or self.is_sqlite(out):
                        with sqlite3.connect(out.as_uri() + "?mode=ro", uri=True) as db:
                            db.execute("PRAGMA trusted_schema=OFF")
                            if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                                raise ValueError("备份数据库完整性检查失败")
                            if name == WORKBENCH_DB:
                                required = {"settings", "tasks", "messages", "schema_version"}
                                tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                                if not required <= tables:
                                    raise ValueError("备份缺少工作台数据库表")
            self.validate_funds(staging / "files" / "fund-bots", files)
            self.save_json(staging / "manifest.json", manifest)
            receipt = {"status": "pending", "kind": kind, "files": len(files)}
            self.save_json(staging / "receipt.json", receipt)
            staging.rename(self.pending)
            return receipt
        finally:
            shutil.rmtree(staging, ignore_errors=True)

    @staticmethod
    def replace(source: Path, dest: Path):
        dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temp = dest.with_name(dest.name + ".chives-restore-" + uuid.uuid4().hex)
        try:
            with source.open("rb") as stream, os.fdopen(os.open(temp, os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600), "wb") as out:
                shutil.copyfileobj(stream, out)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, dest)
        finally:
            temp.unlink(missing_ok=True)

    def apply(self):
        if not self.pending.exists():
            return self.status()
        pending = self.pending
        receipt = json.loads((pending / "receipt.json").read_text(encoding="utf-8"))
        if receipt["status"] != "pending":
            self.save_json(self.state / "last.json", receipt)
            shutil.rmtree(pending)
            return receipt
        manifest = json.loads((pending / "manifest.json").read_text(encoding="utf-8"))
        kind = receipt["kind"]
        files = manifest["entries"]
        journal = pending / "journal.json"
        rollback_files = pending / "previous"
        rollback_zip = self.state / ("before-import-" + uuid.uuid4().hex + ".zip")
        try:
            if journal.exists():
                raise RuntimeError("上次导入中断，已回退")
            # The server has not opened SQLite yet. Preserve its existing content before replacement.
            self.export(kind, rollback_zip, require_database=False)
            incoming_funds = self.fund_files(files)
            remove = sorted(name for name, _ in self.entries(kind) if name.startswith("fund-bots/")
                            and name.split("/", 2)[1] in incoming_funds and name not in files)
            existing = []
            for name in [*files, *remove]:
                dest = self.target(name, kind)
                if dest.exists():
                    saved = rollback_files / name
                    saved.parent.mkdir(parents=True, exist_ok=True)
                    if self.is_sqlite(dest):
                        self.snapshot(dest, saved)
                    else:
                        shutil.copyfile(dest, saved)
                    existing.append(name)
            self.save_json(journal, {"existing": existing, "remove": remove})
            for name in files:
                dest = self.target(name, kind)
                source = pending / "files" / name
                if self.is_sqlite(source):
                    for suffix in SIDECARS:
                        Path(str(dest) + suffix).unlink(missing_ok=True)
                self.replace(source, dest)
            for name in remove:
                self.target(name, kind).unlink(missing_ok=True)
            receipt.update(status="restored", rollback=rollback_zip.name)
        except Exception as error:
            if journal.exists():
                operations = json.loads(journal.read_text(encoding="utf-8"))
                existing = set(operations if isinstance(operations, list) else operations["existing"])
                remove = [] if isinstance(operations, list) else operations["remove"]
                for name in [*files, *remove]:
                    dest = self.target(name, kind)
                    if name in existing:
                        previous = rollback_files / name
                        if self.is_sqlite(previous):
                            for suffix in SIDECARS:
                                Path(str(dest) + suffix).unlink(missing_ok=True)
                        self.replace(previous, dest)
                    else:
                        dest.unlink(missing_ok=True)
            if not journal.exists():
                rollback_zip.unlink(missing_ok=True)
            receipt.update(status="failed", error=str(error))
        self.save_json(pending / "receipt.json", receipt)
        self.save_json(self.state / "last.json", receipt)
        shutil.rmtree(pending)
        return receipt


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("repo", type=Path)
    parser.add_argument("data", type=Path)
    parser.add_argument("action", choices=("export", "prepare", "apply", "status"))
    parser.add_argument("kind", nargs="?", choices=("user", "assets"))
    parser.add_argument("path", nargs="?", type=Path)
    opt = parser.parse_args()
    os.umask(0o077)
    backup = Backup(opt.repo, opt.data)
    try:
        if opt.action in ("export", "prepare"):
            result = getattr(backup, opt.action)(opt.kind, opt.path.resolve())
        else:
            result = getattr(backup, opt.action)()
        print(json.dumps(result, ensure_ascii=False))
    except (OSError, ValueError, RuntimeError, sqlite3.Error, zipfile.BadZipFile) as exc:
        parser.exit(1, str(exc) + "\n")
