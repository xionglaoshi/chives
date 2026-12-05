import importlib.util, json, os, runpy, shutil, subprocess, sys, tarfile, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
SRC=Path(__file__).resolve().parents[2]
mod=runpy.run_path(str(SRC/'scripts/repository_update.py'))
Repository=mod['Repository']
def git(root,*a):
    return subprocess.check_output(['git','-c','user.email=fixture@localhost','-c','user.name=Fixture',*a],cwd=root,stderr=subprocess.DEVNULL).decode().strip()
def put(p,value):
    p.parent.mkdir(parents=True,exist_ok=True);p.write_text(value)
class Tests(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.tmp=Path(t.name)
        self.origin=self.tmp/'source';self.origin.mkdir();git(self.origin,'init','-b','main')
        for p in ('docs/delete.md','apps/web/meeting.ts','presets/demo.md','README.md'):put(self.origin/p,'one')
        self.v1=self.publish('initial');self.client=self.tmp/'client';git(self.tmp,'clone',str(self.origin),str(self.client));self.repo=Repository(self.client,str(self.origin))
    def publish(self,msg):git(self.origin,'add','.');git(self.origin,'commit','-m',msg);return git(self.origin,'rev-parse','HEAD')
    def release(self):
        (self.origin/'docs/delete.md').unlink();put(self.origin/'apps/web/meeting.ts','two');put(self.origin/'new-directory/strategy.md','new')
        return self.publish('新增会议纪要与策略')
    def test_apply_repairs_and_preserves_private_files_and_index(self):
        priv=self.client/'user-data/user/profile.json';put(priv,'private');put(self.client/'apps/web/meeting.ts','local override')
        self.release();index=(self.client/'.git/index').read_bytes()
        result=self.repo.apply(lambda *_:None);self.assertTrue(result['applied']);self.assertEqual((self.client/'new-directory/strategy.md').read_text(),'new')
        self.assertFalse((self.client/'docs/delete.md').exists());self.assertEqual(priv.read_text(),'private');self.assertEqual((self.client/'.git/index').read_bytes(),index)
        self.assertFalse(self.repo.diff()[0]['changedRevision']);self.assertEqual(self.repo.diff()[0]['count'],0)
        put(self.client/'README.md','locally changed');self.repo.apply(lambda *_:None);self.assertEqual((self.client/'README.md').read_text(),'one')
    def test_developer_keeps_unpublished_edits_on_manual_and_auto(self):
        git(self.client,'config','chives.development','true');put(self.client/'README.md','unpublished');put(self.client/'new-local.md','untracked');git(self.client,'add','README.md')
        self.assertTrue(self.repo.diff()[0]['protected']);self.release();self.repo.apply(lambda *_:None)
        self.assertEqual((self.client/'README.md').read_text(),'unpublished');self.assertEqual(git(self.client,'show',':README.md'),'unpublished');self.assertEqual(git(self.client,'rev-parse','HEAD'),git(self.origin,'rev-parse','HEAD'));self.assertEqual((self.client/'apps/web/meeting.ts').read_text(),'two')
        put(self.origin/'README.md','remote conflict');self.publish('more');self.assertTrue(self.repo.apply(lambda *_:self.fail())['protected'])
        self.assertEqual((self.client/'README.md').read_text(),'unpublished')
    def test_failed_build_and_forbidden_archive_leave_original(self):
        self.release()
        def nope(*_):raise RuntimeError('build failed')
        with self.assertRaisesRegex(RuntimeError,'build failed'):self.repo.apply(nope)
        self.assertEqual((self.client/'apps/web/meeting.ts').read_text(),'one');self.assertTrue((self.client/'docs/delete.md').exists())
        put(self.origin/'user-data/holdings.json','bad');self.publish('bad')
        with self.assertRaises(ValueError):self.repo.apply(lambda *_:self.fail())
        self.assertFalse((self.client/'user-data/holdings.json').exists())
    def test_directory_transition_never_removes_private_extras(self):
        shutil.rmtree(self.origin/'apps/web');put(self.origin/'apps/web','single');self.publish('layout')
        put(self.client/'apps/web/private.txt','private')
        with self.assertRaisesRegex(ValueError,'独有文件'):self.repo.apply(lambda *_:None)
        self.assertEqual((self.client/'apps/web/private.txt').read_text(),'private')
        self.assertEqual((self.client/'apps/web/meeting.ts').read_text(),'one')
        (self.client/'apps/web/private.txt').unlink()
        self.repo.apply(lambda *_:None);self.assertEqual((self.client/'apps/web').read_text(),'single')
    def test_product_version_cross_update_and_downgrade_protection(self):
        import argparse
        rules = runpy.run_path(str(SRC / "scripts/version.py"))
        for filename in rules["FILES"]:
            shutil.copy2(SRC / filename, self.origin / filename)
        self.publish("baseline product version")
        self.assertTrue(self.repo.apply(lambda *_: None)["applied"])
        baseline = rules["check"](self.origin)

        def bump(root, expected, change):
            rules["bump"](root, argparse.Namespace(
                kind="patch", expected=expected, change=change,
                migration="无需迁移", verify="回归测试", owner_approved=None))
            return rules["check"](root)

        intermediate = bump(self.origin, baseline, "修复甲")
        latest = bump(self.origin, intermediate, "修复乙")
        self.publish("two batches in one release")
        report, _, _ = self.repo.diff()
        self.assertEqual((report["currentVersion"], report["latestVersion"]), (baseline, latest))
        for version, change in ((intermediate, "修复甲"), (latest, "修复乙")):
            self.assertTrue(any(line.startswith(f"{version} {change}") for line in report["summary"]))
        self.assertTrue(self.repo.apply(lambda *_: None)["applied"])
        local = bump(self.client, latest, "本机修复")
        report = self.repo.apply(lambda *_: self.fail("downgrade must not activate"))
        self.assertTrue(report["protected"])
        self.assertEqual(rules["check"](self.client), local)

    def test_archive_rebuilds_entire_release_and_preserves_user_data(self):
        from unittest.mock import Mock
        import importlib
        sys.path.insert(0,str(SRC/'deploy/installer'));self.addCleanup(sys.path.pop,0)
        source=importlib.import_module('source')
        for p in ('pnpm-lock.yaml','package.json','scripts/chives_cli.py'):put(self.origin/p,'{}')
        for f in ("VERSION","CHANGELOG.md","package.json","scripts/version.py"):put(self.origin/f,(SRC/f).read_text())
        self.v1=self.publish('installable');platform='macos-arm64';home=self.tmp/'home';home.mkdir()
        def tar(sha):
            d=self.tmp/sha;d.mkdir(exist_ok=True);p=d/'source.tgz';git(self.origin,'archive','--format=tar.gz','--prefix=chives-'+sha+'/','--output='+str(p),sha);return p
        def configure(h,r,*_):put(r/'README.md','adapted for machine');put(r/'apps/web/dist/index.html','built')
        def activate(h,r):put(h/'ready',r.name)
        with patch.object(source,'get_node',return_value=('node','npm','npx')),patch.object(source,'configure',side_effect=configure),patch.object(source.core,'activate',side_effect=activate):
            source.install(home,tar(self.v1),platform,expected=self.v1)
            root=home/'releases'/(home/'ready').read_text();put(home/'user-data/harness/dsh/version','1.0.0');put(home/'user-data/private','private')
            v2=self.release();tar(v2);repo=Repository(root)
            from io import BytesIO
            with patch.object(repo,'request',side_effect=lambda _:BytesIO(json.dumps({'sha':v2,'commit':{'message':'next','tree':{'sha':git(self.origin,'rev-parse',v2+'^{tree}')}}}).encode())),patch.object(repo,'cached_bundle',side_effect=tar):
                report,delta,_=repo.diff();self.assertNotIn('README.md',delta);self.assertIn('new-directory/strategy.md',delta)
                # The installer module in an unpacked release comes from exactly that source tree.
                (root/'deploy/installer').mkdir(parents=True);put(root/'deploy/installer/source.py','from source import NODE_HASHES, install\n')
                self.assertTrue(repo.apply(lambda *_:None)['applied'])
                new=home/'releases'/(home/'ready').read_text()
                self.assertNotEqual(root,new);self.assertEqual((new/'new-directory/strategy.md').read_text(),'new')
                self.assertEqual((new/'apps/web/dist/index.html').read_text(),'built');self.assertEqual((home/'user-data/private').read_text(),'private')
                self.assertEqual((home/'user-data/harness/dsh/version').read_text(),'1.0.0')
                self.assertTrue((root/'.installed').exists())
if __name__=='__main__':unittest.main()
