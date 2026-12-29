"""Exercise the release editor against a disposable copy of the public files."""
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from scripts import version


class ReadmeVersion(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        for name in version.FILES:
            shutil.copy2(ROOT/name,self.root/name)
        shutil.copytree(ROOT/'docs/readme',self.root/'docs/readme')
        self.path=self.root/'README.md'
        self.old=self.path.read_text('utf8')
        self.args=SimpleNamespace(kind='minor',expected=version.check(self.root),
                                  change='示例调整',migration='保留数据',verify='已验证')

    def draft(self):
        self.args.readme_draft=self.root/'draft.json'
        self.args.readme_draft.write_text(json.dumps(dict(base=version.readme_brief(self.root)['base'],
                                                          markdown='新介绍\n'+self.old)),'utf8')

    def test_readme_navigation(self):
        # The top navigation uses simple section titles as GitHub fragments.
        sections={title.lower().replace(' ', '-') for title in re.findall(r'^## (.+)$',self.old,re.M)}
        targets=re.findall(r'(?:\]\(|href="|src=")([^")]+)',self.old)
        self.assertIn('#最近更新',targets)
        for target in targets:
            with self.subTest(target=target):
                if target.startswith('#'):
                    self.assertIn(target[1:],sections)
                elif not target.startswith(('http://','https://')):
                    self.assertTrue((ROOT/target.split('#')[0]).is_file(),target)

    def test_agent_and_history(self):
        self.draft()
        version.bump(self.root,self.args)
        new=self.path.read_text('utf8')
        self.assertTrue(new.startswith('新介绍\n'))
        self.assertIn('示例调整',new)
        self.assertIn('本地版 '+version.advance(self.args.expected,'minor'),new)
        self.assertEqual(new.split(version.START)[1].split(version.END)[0].count('- `'),3)
        self.assertEqual(self.old.split(version.END)[1],new.split(version.END)[1])

    def test_stale_draft(self):
        self.draft()
        self.path.write_text('后续人工编辑\n'+self.old,'utf8')
        with self.assertRaisesRegex(ValueError,'已被修改'):
            version.bump(self.root,self.args)
        self.assertEqual(version.check(self.root),self.args.expected)

    def test_repair(self):
        self.path.write_text(self.old.replace('## 最近更新','## 旧摘要'),'utf8')
        with self.assertRaisesRegex(ValueError,'sync-readme'):
            version.check(self.root)
        version.sync_readme(self.root)
        self.assertEqual(self.old,self.path.read_text('utf8'))

    def test_malformed_marker(self):
        self.path.write_text(self.old+version.END,'utf8')
        with self.assertRaisesRegex(ValueError,'标记'):
            version.bump(self.root,self.args)
        self.assertEqual(self.path.read_text('utf8'),self.old+version.END)

    def test_missing_chart(self):
        (self.root/version.readme_brief(self.root)['diagrams'][0]).unlink()
        with self.assertRaises(FileNotFoundError):
            version.bump(self.root,self.args)
        self.assertEqual(self.path.read_text('utf8'),self.old)

    def test_rollback(self):
        original=version.write
        def write(path,text):
            if path.name=='package.json':
                raise OSError('模拟写入失败')
            original(path,text)
        with patch.object(version,'write',write),self.assertRaises(OSError):
            version.bump(self.root,self.args)
        for name in version.FILES:
            self.assertEqual((self.root/name).read_bytes(),(ROOT/name).read_bytes())
        self.assertFalse((self.root/'.version-lock').exists())


if __name__=='__main__':
    unittest.main()
