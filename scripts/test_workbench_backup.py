import hashlib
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
