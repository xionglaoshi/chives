"""Exercise startup commands in a temporary home without installing system services."""
import base64, importlib.util, json, os, plistlib, re, subprocess, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
path=Path(__file__).resolve().parents[2]/'scripts/private-entry-boot.py'
spec=importlib.util.spec_from_file_location('entry_boot',path);boot=importlib.util.module_from_spec(spec);spec.loader.exec_module(boot)
class BootTests(unittest.TestCase):
    def test_release_selector_follows_upgrades(self):
        if os.name=='nt':self.skipTest('POSIX launcher')
        with tempfile.TemporaryDirectory() as temp:
            home=Path(temp);stable=home/'runtime';stable.mkdir()
            for tag in ('v1','v2'):
                p=home/'releases'/tag/'.venv/bin/python';p.parent.mkdir(parents=True);p.write_text('#!/bin/sh\necho '+tag+'\n');p.chmod(0o700)
            repo=home/'releases/v1';launcher=boot.install_release_launcher(stable,home,repo)
            self.assertEqual(subprocess.check_output([launcher],text=True).strip(),'v1')
            (home/'ready').write_text('v2');self.assertEqual(subprocess.check_output([launcher],text=True).strip(),'v2')
            self.assertIn(str(home/'releases/v2/.venv'),boot.command(repo,home)[0])
    def test_mac_daemon_starts_before_login_under_install_user(self):
        if os.name=='nt':self.skipTest('macOS launchd fixture')
        with tempfile.TemporaryDirectory() as temp,patch.object(boot.sys,'platform','darwin'),patch.object(boot.subprocess,'run') as run:
            home=Path(temp);boot.install(home,home);command=run.call_args.args[0][-1];encoded=re.search(r'echo ([A-Za-z0-9+/=]+) ',command)[1]
            spec=plistlib.loads(base64.b64decode(encoded));self.assertTrue(spec['RunAtLoad'] and spec['KeepAlive']);self.assertIn('UserName',spec)
            self.assertIn(str(home/'runtime/public-start/supervisor.py'),spec['ProgramArguments']);self.assertIn('bootstrap system',command)
    def test_linux_linger_and_windows_trigger(self):
        if os.name=='nt':self.skipTest('Linux unit fixture')
        with tempfile.TemporaryDirectory() as temp,patch.object(boot.sys,'platform','linux'),patch.object(boot.Path,'home',return_value=Path(temp)),patch.dict(os.environ,{'WSL_DISTRO_NAME':''}),patch.object(boot.shutil,'which',return_value='/usr/bin/loginctl'),patch.object(boot.subprocess,'run') as run:
            root=Path(temp);boot.install(root,root);self.assertIn('enable-linger',[arg for c in run.call_args_list for arg in c.args[0]])
            self.assertIn('Restart=always',(root/'.config/systemd/user/chives-public-start.service').read_text())
            boot.remove(root,root);self.assertFalse((root/'.config/systemd/user/chives-public-start.service').exists())
        with patch.object(boot.subprocess,'check_output',return_value='S-1-5-21-101'),patch.object(boot.subprocess,'run') as run:
            boot.windows_task('powershell',['python.exe','test fixture.py'],Path('fixture'))
            b=re.search(r'-EncodedCommand ([A-Za-z0-9+/=]+)',run.call_args.args[0][-1])[1]
            task=base64.b64decode(b).decode('utf-16le');self.assertIn('-AtStartup',task);self.assertIn('-RunLevel Limited',task);self.assertIn('S-1-5-21-101',task);self.assertNotIn('SYSTEM',task)
    def test_supervisor_recovers_without_starting_a_second_healthy_workbench(self):
        with patch.object(boot,'healthy',side_effect=[True,True,False]),patch.object(boot,'command',return_value=['fixture']),patch.object(boot.subprocess,'run') as run,patch.object(boot.time,'sleep',side_effect=[None,KeyboardInterrupt]):
            with self.assertRaises(KeyboardInterrupt):boot.supervise(Path('.'),Path('.'))
            run.assert_called_once_with(['fixture'],timeout=420)
if __name__=='__main__':unittest.main()
