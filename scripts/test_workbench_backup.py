import hashlib
import os
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

module = runpy.run_path(str(Path(__file__).resolve().parent / "workbench-backup.py"))
Backup = module["Backup"]
FORMAT = module["FORMAT"]


class WorkbenchBackupTest(unittest.TestCase):
    def test_mixed_outbox_requires_every_unconfirmed_event(self):
        import gzip
        db=sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("CREATE TABLE targets(bot,seq,ack); CREATE TABLE pending(bot,seq,payload); INSERT INTO targets VALUES('demo',4,1);")
        records=module["outbox_records"]
        encode=lambda n:json.dumps(dict(uid="owner",bot="demo",seq=n))
        for n in (4,2,3):
            db.execute("INSERT INTO pending VALUES('demo',?,?)",(n,encode(n) if n==2 else gzip.compress(encode(n).encode())))
        self.assertEqual(records(db,"owner"),{"demo":(4,1)})
        with self.assertRaises(ValueError):
            records(db,"other")
        for query in ("DELETE FROM pending WHERE seq=3","DELETE FROM pending WHERE seq=4",
                      "UPDATE pending SET payload=x'1f8b' WHERE seq=3",
                      "UPDATE targets SET ack=2"):
            db.execute("SAVEPOINT invalid")
            db.execute(query)
            with self.assertRaises(ValueError):
                records(db,"owner")
            db.execute("ROLLBACK TO invalid")
            db.execute("RELEASE invalid")

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.data = self.root / "user-data"
        self.data.mkdir()
        self.backup = Backup(self.root, self.data)

    def write(self, name, body):
        dest = self.root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(body, encoding="utf-8")

    def database(self, value):
        db = sqlite3.connect(self.data / "chives.sqlite")
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS settings (key TEXT, value TEXT);
            CREATE TABLE IF NOT EXISTS messages (id TEXT);
            CREATE TABLE IF NOT EXISTS tasks (id TEXT);
            CREATE TABLE IF NOT EXISTS schema_version (version INTEGER);
            DELETE FROM settings;
        """)
        db.execute("INSERT INTO settings VALUES ('profile',?)", (value,))
        db.commit()
        return db

    def test_both_zip_types_restore_original_files_and_committed_sqlite_wal(self):
        paths = {
            "user-data/secrets/model.json": "user secret",
            "user-data/user/资料.txt": "profile",
            "workspace/bots/ceo/uploads/in.txt": "upload",
            "workspace/bots/ceo/reports/结果.md": "report",
            "user-data/equity-research/valuations/value.json": "valuation",
            "public-data/chives-cache/catalog.json": "market data",
            "runtime/surge/rounds.csv": "strategies",
        }
        for name, value in paths.items():
            self.write(name, value)
        sender = self.database("wal state")
        self.addCleanup(sender.close)
        user_zip, assets_zip = self.root / "user.zip", self.root / "assets.zip"
        self.backup.export("user", user_zip)
        self.backup.export("assets", assets_zip)
        sender.close()
        with ZipFile(user_zip) as user, ZipFile(assets_zip) as assets:
            self.assertIn("user-data/secrets/model.json", user.namelist())
            self.assertNotIn("workspace/bots/ceo/reports/结果.md", user.namelist())
            self.assertIn("workspace/bots/ceo/reports/结果.md", assets.namelist())
            self.assertNotIn("user-data/secrets/model.json", assets.namelist())
            self.assertNotIn("user-data/chives.sqlite-wal", user.namelist())
        for name in paths:
            self.write(name, "changed")
        self.database("changed").close()
        for kind, archive in [("user", user_zip), ("assets", assets_zip)]:
            self.assertEqual(self.backup.prepare(kind, archive)["status"], "pending")
            receipt = self.backup.apply()
            self.assertEqual(receipt["status"], "restored")
            self.assertTrue((self.backup.state / receipt["rollback"]).is_file())
        for name, value in paths.items():
            self.assertEqual((self.root / name).read_text(encoding="utf-8"), value)
        with sqlite3.connect(self.data / "chives.sqlite") as db:
            self.assertEqual(db.execute("SELECT value FROM settings").fetchone(), ("wal state",))

    def test_independent_instance_assets(self):
        other=self.root/"another"
        isolated=Backup(self.root,other/"user-data")
        for part in ("runtime/marketdata/test.txt","featured-data/test.txt"):
            self.write(part,"source-private")
            self.write("another/"+part,"own")
        archive=self.root/"assets.zip"
        isolated.export("assets",archive)
        with ZipFile(archive) as z:
            for part in ("runtime/marketdata/test.txt","featured-data/test.txt"):
                self.assertEqual(z.read(part),b"own")
                self.write("another/"+part,"changed")
        isolated.prepare("assets",archive)
        self.assertEqual(isolated.apply()["status"],"restored")
        for part in ("runtime/marketdata/test.txt","featured-data/test.txt"):
            self.assertEqual((self.root/part).read_bytes(),b"source-private")
            self.assertEqual((other/part).read_bytes(),b"own")

    def test_credential_boundaries(self):
        self.database("user").close()
        private = ("runtime/http-connector.json", "user-data/host-runs/assistant-key",
                   "user-data/secrets/market/device.json", "user-data/secrets/market/transfer.json")
        for name in private:
            self.write(name, json.dumps({"uid":"u_"+"1"*32,"marker":"fixture-secret-75"}))
        self.write("runtime/marketdata/data.txt","ordinary")
        self.write("workspace/notes.txt","notes")
        for kind, portable in [("assets",False),("user",False),("user",True)]:
            path = self.root / (kind+str(portable)+".zip")
            self.backup.export(kind,path,portable=portable)
            with ZipFile(path) as archive:
                self.assertFalse(set(archive.namelist()).intersection(private))
                self.assertFalse(any(b"fixture-secret-75" in archive.read(n) for n in archive.namelist()))
        for sub in (".","..","runtime","user-data","user-data/secrets","USER-DATA/host-runs","backups"):
            with patch.dict(os.environ, {"CHIVES_WORKSPACE_DIR":str(self.root/sub)}):
                backup = Backup(self.root,self.data)
                with self.assertRaisesRegex(ValueError,"重叠"):
                    backup.export("user",self.root/"unsafe.zip",portable=True)
                self.assertFalse((self.root/"unsafe.zip").exists())
                with self.assertRaisesRegex(ValueError,"重叠"):
                    backup.prepare("user",path)
                self.assertFalse(backup.pending.exists())
        with patch.dict(os.environ, {"CHIVES_WORKSPACE_DIR":str(self.root/"自选 工作区")}):
            self.write("自选 工作区/bots/advisor/notes.txt","keep")
            custom=Backup(self.root,self.data)
            custom.export("user",self.root/"custom.zip",portable=True)
            with ZipFile(self.root/"custom.zip") as z:
                self.assertEqual(z.read("workspace/bots/advisor/notes.txt"),b"keep")

    def test_portable_no_machine_files(self):
        self.database("user").close()
        names=["user-data/secrets/mcp-connections.json","user-data/secrets/providers/key",
               "user-data/agent.json","user-data/profile/jobs.lock"]
        for name in names:
            self.write(name,"old-host-marker")
        self.write("user-data/profile/portfolio.json","private")
        dest=self.root/"transfer.zip"
        self.backup.export("user",dest,portable=True)
        with ZipFile(dest) as z:
            self.assertTrue(json.loads(z.read("manifest.json"))["portable"])
            self.assertFalse(set(z.namelist()).intersection(names))
            self.assertIn("user-data/profile/portfolio.json",z.namelist())
        for name in names:
            self.write(name,"new-host-marker")
        self.backup.prepare("user",dest)
        self.assertEqual(self.backup.apply()["status"],"restored")
        self.assertTrue(all((self.root/name).read_bytes()==b"new-host-marker" for name in names))

    def test_portable_rejects_conflicts_and_unsupported_names(self):
        check=module["check_names"]
        for files in [["a/b","A/c"],["a/café","a/cafe\u0301"],["dir/AUX.cfg"],["a/file."],["a/x:1"]]:
            with self.assertRaises(ValueError):
                check(files,windows=True)
        check(["a/甲.md","a/乙.md"],windows=True)

    def test_rejects_wrong_type_and_path_escape(self):
        archive = self.root / "invalid.zip"
        member = "public-data/../private.txt"
        with ZipFile(archive, "w") as file:
            file.writestr(member, "bad")
            file.writestr("manifest.json", json.dumps({"format": FORMAT, "kind": "assets", "entries": [member]}))
        with self.assertRaises(ValueError):
            self.backup.prepare("user", archive)
        with self.assertRaises(ValueError):
            self.backup.prepare("assets", archive)
        self.assertFalse(self.backup.pending.exists())
        self.assertFalse((self.root / "private.txt").exists())

    def test_user_zip_restores_suffixed_fund_and_removes_post_backup_revision_files(self):
        self.database("with fund").close()
        root = "bots/value_fund2/"
        instance = "instance-2"
        package_digest = "a" * 64
        files = {
            "identity.json": json.dumps({"id": "value_fund2", "accountId": "account-1", "ownerId": "registered",
                                         "instanceId": instance, "packageDigest": package_digest}),
            "fund/account.json": json.dumps({"state": {"id": "account-1", "status": "archived", "cash": 4000}}),
            "bot.yaml": "id: value_fund2",
            "strategy/strategy.json": "{}",
            "versions/initial-package.json": "{}",
            "memory/notes.md": "旧策略的模拟经营依据",
            "cards/board.json": json.dumps({"format": 1, "defaultStage": "risk"}),
        }
        files["manifest.json"] = json.dumps({
            "format": 1, "instanceId": instance, "packageDigest": package_digest,
            "files": {"versions/initial-package.json": hashlib.sha256(b"{}").hexdigest()},
            "cards": ["cards/profile.json", "cards/performance.json", "cards/board.json"],
        })
        for member, content in files.items():
            self.write(root + member, content)
        self.write("bots/_fund-install-temporary/reservation.json", "未提交")
        self.write(root + ".owner-binding-transaction.tmp", "未提交")
        self.write("bots/advisor/persona.md", "总顾问源码")
        archive = self.root / "with-fund.zip"
        self.backup.export("user", archive)
        with ZipFile(archive) as zipped:
            expected = {f"fund-bots/value_fund2/{member}" for member in files}
            self.assertEqual({name for name in zipped.namelist() if name.startswith("fund-bots/")}, expected)
        self.write(root + "versions/history.json", "newer revision")
        self.write(root + "fund/account.json", json.dumps({"state": {"id": "account-1", "status": "running"}}))
        self.backup.prepare("user", archive)
        self.assertEqual(self.backup.apply()["status"], "restored")
        for member, original in files.items():
            self.assertEqual((self.root / root / member).read_text(), original)
        self.assertFalse((self.root / root / "versions/history.json").exists())
        self.assertTrue((self.root / "bots/_fund-install-temporary/reservation.json").is_file())
        self.assertEqual((self.root / "bots/advisor/persona.md").read_text(), "总顾问源码")
        self.write(root + "versions/initial-package.json", '{"modified": true}')
        with self.assertRaisesRegex(ValueError, "文件清单与原始资料不一致"):
            self.backup.export("user", self.root / "damaged-fund.zip")

    def test_rejects_an_incomplete_or_mismatched_fund_snapshot(self):
        self.database("with fund").close()
        root = "bots/value_fund2/"
        self.write(root + "identity.json", json.dumps({"id": "value_fund2", "accountId": "account-1"}))
        target = self.root / "bad-fund.zip"
        with self.assertRaisesRegex(ValueError, "缺少已提交"):
            self.backup.export("user", target)
        for member in ["bot.yaml", "strategy/strategy.json", "versions/initial-package.json"]:
            self.write(root + member, "{}")
        self.write(root + "fund/account.json", json.dumps({"state": {"id": "different-account"}}))
        with self.assertRaisesRegex(ValueError, "身份不匹配"):
            self.backup.export("user", target)

    def test_failed_apply_rolls_back_files(self):
        files = ["public-data/a.txt", "public-data/b.txt"]
        for name in files:
            self.write(name, "archived")
        archive = self.root / "assets.zip"
        self.backup.export("assets", archive)
        for name in files:
            self.write(name, "live")
        self.backup.prepare("assets", archive)
        replace = self.backup.replace

        def fail_second(source, dest):
            if source.name == "b.txt" and "files" in source.parts:
                raise OSError("simulated failure")
            replace(source, dest)

        with patch.object(self.backup, "replace", side_effect=fail_second):
            self.assertEqual(self.backup.apply()["status"], "failed")
        for name in files:
            self.assertEqual((self.root / name).read_text(), "live")


if __name__ == "__main__":
    unittest.main()
