"""Exercise Windows copy fallback without changing any real host configuration."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import install


class SkillCopies(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name).resolve()
        user=self.base/"用户 甲"
        root=user/".chives"
        self.src=root/"skills/chivesmcp/SKILL.md"
        self.src.parent.mkdir(parents=True)
        self.src.write_bytes(b"original")
        self.folders=[user/"Agent A/skills",user/"Agent B/skills"]
        self.files=[p/"chivesmcp/SKILL.md" for p in self.folders]
        self.enterContext(patch.multiple(install,ROOT=root,USER=user,RUNTIME=root/"runtime"))

    def fallback(self):
        with patch.object(sys,"platform","win32"),patch.object(Path,"symlink_to",side_effect=PermissionError()):
            install.link_skills(self.folders)

    def test_update_and_rollback(self):
        self.fallback()
        self.fallback()
        self.assertEqual(len(install.skill_copies()),2)
        self.src.write_bytes(b"new")
        with patch.object(install,"prepare"),patch.object(sys,"argv",["install.py","build"]):
            install.main()
        self.assertTrue(all(p.read_bytes()==b"new" for p in self.files))
        saved=install.RUNTIME/"skill-backups"/(hashlib.sha256(b"original").hexdigest()+".md")
        self.assertEqual(saved.read_bytes(),b"original")
        self.src.write_bytes(b"original")
        install.refresh_copies()
        self.assertTrue(all(p.read_bytes()==b"original" for p in self.files))

    def test_user_edits_and_uninstall(self):
        self.fallback()
        a,b=self.files
        a.write_bytes(b"personal")
        b.unlink()
        self.src.write_bytes(b"new")
        install.refresh_copies()
        self.assertEqual(a.read_bytes(),b"personal")
        self.assertFalse(b.exists())
        with self.assertRaises(SystemExit):
            install.link_skills([self.folders[0]])

    def test_preexisting_file(self):
        file=self.files[0]
        file.parent.mkdir(parents=True)
        file.write_bytes(b"original")
        self.fallback()
        self.src.write_bytes(b"new")
        install.refresh_copies()
        self.assertEqual(file.read_bytes(),b"original")
        self.assertEqual(self.files[1].read_bytes(),b"new")

    def test_redirect(self):
        self.fallback()
        file=self.files[0]
        outsider=self.base/"external.md"
        file.rename(outsider)
        try:
            file.symlink_to(outsider)
        except OSError:
            self.skipTest("cannot create symbolic links")
        self.src.write_bytes(b"new")
        install.refresh_copies()
        self.assertEqual(outsider.read_bytes(),b"original")
        self.assertEqual(self.files[1].read_bytes(),b"new")


if __name__=="__main__":
    unittest.main()
