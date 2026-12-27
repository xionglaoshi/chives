"""Service registration contracts. Never register system services here."""
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import install
from scripts.release import allowed,portable_names


class ServicePaths(unittest.TestCase):
    def test_instance_publication_gap_is_bounded(self):
        import start
        with tempfile.TemporaryDirectory() as tmp, patch.object(start.time, "sleep") as sleep:
            f = Path(tmp) / "instance.json"
            self.assertFalse(start.wait_for_instance_file(f))
            sleep.assert_not_called()
            (f.parent / "service.lock").touch()
            self.assertFalse(start.wait_for_instance_file(f))
            self.assertEqual(sleep.call_count, 20)
            sleep.reset_mock()
            sleep.side_effect = lambda seconds: f.write_text("{}", encoding="utf-8")
            self.assertTrue(start.wait_for_instance_file(f))
            sleep.assert_called_once_with(0.1)
            with patch.object(start, "ADDRESS", f):
                self.assertEqual(start.load_address(), {})
            self.assertTrue(start.wait_for_instance_file(f))
            self.assertEqual(sleep.call_count, 1)

    def test_manual_queue_only_for_disposable_local_profiles(self):
        import os, start
        key = "CHIVES_TEST_MANUAL_TASKS"
        local = "http://127.0.0.1:12345"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, CHIVES_TEST_MANUAL_TASKS="1"):
            for home, endpoint, flag, enabled in [
                (start.ROOT, local, "1", False), (Path(tmp), local, "0", False),
                (Path(tmp), "https://150.158.11.154/chivesmcp", "1", False),
                (Path(tmp), local+"@example.org", "1", False),
                (Path(tmp), local, "1", True),
            ]:
                with patch.object(start,"HOME",home), patch.dict(os.environ, CHIVESMCP_HUB=endpoint,
                        CHIVESMCP_SCHEDULER="0", CHIVESMCP_TEST_MANUAL_TASKS=flag):
                    self.assertEqual(start.environment(1,2).get(key), "1" if enabled else None)

    def test_seed_only_for_first_market_start(self):
        import os, start
        with tempfile.TemporaryDirectory() as tmp, patch.object(start,"HOME",Path(tmp)), \
                patch.object(start,"machine_seed",return_value="fixture") as seed, \
                patch.dict(os.environ,CHIVES_MACHINE_SEED="inherited"):
            self.assertNotIn("CHIVES_MACHINE_SEED",start.environment(1,2))
            self.assertEqual(start.identity_environment(),{"CHIVES_MACHINE_SEED":"fixture"})
            device=Path(tmp)/"user-data/secrets/market/device.json"
            device.parent.mkdir(parents=True)
            device.write_bytes(b"unchanged")
            self.assertEqual(start.identity_environment(),{})
            self.assertEqual(device.read_bytes(),b"unchanged")
            seed.assert_called_once()

    def test_login_python_base(self):
        import os
        base=str(Path.cwd()/"用户 100% & !")
        with patch.dict(os.environ,PYTHONUSERBASE=base):
            self.assertEqual(install.login_python_env(),{"PYTHONUSERBASE":base})
            data=install.windows_login("pythonw.exe","start.py",[]).decode()
            self.assertIn('set "PYTHONUSERBASE='+base.replace("%","%%")+'"\r\n',data)
        for value in ("relative",base+"\nother"):
            with patch.dict(os.environ,PYTHONUSERBASE=value), self.assertRaises(SystemExit):
                install.login_python_env()
        with patch.dict(os.environ,PYTHONUSERBASE=""):
            self.assertEqual(install.login_python_env(),{})

    def test_user_python_cli_without_shell_profile(self):
        import os
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            scripts=root/"用户 Scripts"
            scripts.mkdir()
            suffix=".exe" if os.name=="nt" else ""
            with patch.dict(os.environ,PATH=str(root),PNPM_HOME="",VOLTA_HOME=""), \
                    patch.object(install,"node",return_value=str(root/"node")), \
                    patch.object(install,"PYTHON",str(root/"python")), \
                    patch("sysconfig.get_path",return_value=str(scripts)):
                self.assertEqual(install.hostdirs(),[str(root)])
                for folder in (scripts,root):
                    tool=folder/("hermes"+suffix)
                    tool.touch()
                    tool.chmod(0o755)
                    self.assertEqual(install.hostdirs(),[str(root),str(scripts)] if folder==scripts else [str(root)])

    def test_preserve_proxy_exclusions(self):
        import os, start
        for key,original,expected in [
            ("NO_PROXY", "localhost, example.org ,127.0.0.1", "127.0.0.1,localhost,::1,example.org"),
            ("no_proxy", "example.org:8443,10.0.0.0/8", "127.0.0.1,localhost,::1,example.org:8443,10.0.0.0/8"),
            ("NO_PROXY", "*", "*"), ("no_proxy", "", "127.0.0.1,localhost,::1"),
        ]:
            with patch.dict(os.environ,{key:original},clear=True), patch.object(start,"machine_seed",return_value="fixture"):
                result=start.environment(1,2)
                self.assertEqual(result["NO_PROXY"],expected)
                self.assertEqual(result["no_proxy"],expected)
                self.assertEqual(os.environ[key],original)

    @unittest.skipIf(sys.platform=="win32","POSIX user bin")
    def test_node_in_user_bin(self):
        import start
        import os
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{},clear=True), patch("start.compatible_node",return_value=True):
            home=Path(folder).resolve()/"用户 甲"
            node=home/".local/bin/node"
            node.parent.mkdir(parents=True)
            node.touch(mode=0o755)
            node.chmod(0o755)
            other=home/"selected/node"
            other.parent.mkdir()
            other.touch(mode=0o755)
            other.chmod(0o755)
            for system in ("linux","darwin"):
                os.environ.update(HOME=str(home),PATH="relative")
                self.assertEqual(start.resolve_node(system),str(node))
                self.assertEqual(start.resolve_node(system),str(node))
                self.assertEqual(os.environ["PATH"].split(os.pathsep),[str(node.parent),"relative"])
                os.environ["PATH"]=str(other.parent)
                self.assertEqual(start.resolve_node(system),str(other))

    def test_node_with_short_desktop_path(self):
        import start
        import os
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{},clear=True), patch("start.compatible_node",return_value=True):
            base=Path(folder).resolve()/"用户 甲 & 乙"
            node=base/"Programs/nodejs/node.exe"
            node.parent.mkdir(parents=True)
            node.touch()
            node.chmod(0o755)
            os.environ.update(PATH="relative",LOCALAPPDATA=str(base),ProgramFiles="relative")
            self.assertEqual(start.resolve_node("win32"),str(node))
            self.assertEqual(os.environ["PATH"].split(os.pathsep)[0],str(node.parent))
            self.assertEqual(start.resolve_node("win32"),str(node))
            self.assertEqual(os.environ["PATH"].split(os.pathsep).count(str(node.parent)),1)
            native=base/"node.exe"
            native.touch()
            native.chmod(0o755)
            os.environ["PATH"]=str(base)
            self.assertEqual(start.resolve_node("win32"),str(native))
            native.unlink()
            node.unlink()
            self.assertIsNone(start.resolve_node("win32"))

    def test_volta_after_unusable_windows_node(self):
        import os, start
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{},clear=True):
            home=Path(folder).resolve()
            old=home/"old/node.exe"
            current=home/"Volta/bin/node.exe"
            for file in (old,current):
                file.parent.mkdir(parents=True)
                file.touch()
                file.chmod(0o755)
            os.environ.update(PATH=str(old.parent),LOCALAPPDATA=str(home))
            with patch.object(start,"compatible_node",side_effect=lambda p:p==current):
                self.assertEqual(start.resolve_node("win32"),str(current))
                self.assertEqual(os.environ["PATH"].split(os.pathsep),[str(current.parent),str(old.parent)])
                keep=os.pathsep.join((str(home),str(current.parent)))
                os.environ["PATH"]=keep
                self.assertEqual(start.resolve_node("win32"),str(current))
                self.assertEqual(os.environ["PATH"],keep)

    @unittest.skipIf(sys.platform=="win32","POSIX Node executables")
    def test_old_node_does_not_hide_compatible_node(self):
        import os, shutil, start
        real=shutil.which("node")
        if not real or not start.compatible_node(real):
            self.skipTest("needs working Node 24+")
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{},clear=True):
            home=Path(folder).resolve()/"用户 & node"
            home.mkdir()
            old=home/"node"
            old.write_text("#!/bin/sh\necho v20.0.0\n")
            old.chmod(0o755)
            os.environ.update(HOME=str(home),PATH=str(home))
            for version in ("v24.9.0","v24.10.0","v99.0.0-beta"):
                directory=home/".nvm/versions/node"/version/"bin"
                directory.mkdir(parents=True)
                (directory/"node").symlink_to(real)
            chosen=home/".nvm/versions/node/v24.10.0/bin"
            probe=start.compatible_node
            with patch.object(start,"compatible_node",side_effect=lambda p: probe(p) if p.is_relative_to(home) else False):
                self.assertEqual(install.node(),str(chosen/"node"))
            self.assertEqual(shutil.which("node"),str(chosen/"node"))
            os.environ["PATH"]=os.pathsep.join((str(home),str(chosen)))
            self.assertEqual(start.resolve_node(),str(chosen/"node"))
            self.assertEqual(os.environ["PATH"].split(os.pathsep),[str(chosen),str(home)])

    @unittest.skipIf(sys.platform=="win32","POSIX service lock")
    def test_drain_waits_for_cleanup_not_just_address_removal(self):
        import fcntl
        import threading
        import time
        with tempfile.TemporaryDirectory() as folder, patch.object(install,"RUNTIME",Path(folder)):
            base=Path(folder)
            stop=base/"stop.request"
            install.drain_supervisor()
            self.assertFalse(stop.exists())
            with (base/"service.lock").open("a+b") as handle:
                fcntl.flock(handle,fcntl.LOCK_EX)
                with self.assertRaises(SystemExit):
                    install.drain_supervisor(timeout=0)
                def shutdown():
                    for _ in range(100):
                        if stop.exists():
                            stop.unlink()
                            (base/"reaped").touch()
                            break
                        time.sleep(.01)
                    fcntl.flock(handle,fcntl.LOCK_UN)
                worker=threading.Thread(target=shutdown)
                worker.start()
                install.drain_supervisor(timeout=3)
                self.assertTrue((base/"reaped").exists())
                worker.join()
                self.assertFalse(stop.exists())

    def test_stop_without_http(self):
        import os
        import subprocess
        script="""from start import RUNTIME,exclusive
import time
with exclusive():
    (RUNTIME/"locked").touch()
    stop=RUNTIME/"stop.request"
    for _ in range(2):
        while not stop.exists():
            time.sleep(.02)
        stop.unlink()
    time.sleep(.4)
    (RUNTIME/"finished").touch()
"""
        with tempfile.TemporaryDirectory(prefix="停止 # % ") as d:
            base=Path(d)/"runtime"
            base.mkdir()
            child=subprocess.Popen([sys.executable,"-B","-c",script],cwd=install.ROOT,
                env=dict(os.environ,CHIVESMCP_HOME=d))
            try:
                import time
                for _ in range(200):
                    if (base/"locked").exists():
                        break
                    time.sleep(.05)
                self.assertTrue((base/"locked").exists())
                with patch.object(install,"RUNTIME",base):
                    with self.assertRaises(SystemExit):
                        install.drain_supervisor(timeout=0)
                    install.drain_supervisor(timeout=8)
                self.assertTrue((base/"finished").exists())
                self.assertFalse((base/"stop.request").exists())
                self.assertEqual(child.wait(timeout=5),0)
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()

    def test_windows_tree(self):
        import start
        from unittest.mock import Mock
        proc=Mock(pid=417)
        proc.poll.return_value=None
        with patch.object(start.subprocess,"CREATE_NO_WINDOW",123,create=True), \
             patch.object(start.subprocess,"run") as run, \
             patch.dict(start.os.environ,{"SystemRoot":"Windows 目录"}):
            start.stop_windows_tree(proc)
            run.assert_called_once_with([str(Path("Windows 目录")/"System32"/"taskkill.exe"),"/PID","417","/T","/F"],
                                        timeout=5,check=True,capture_output=True,creationflags=123)
            proc.terminate.assert_not_called()
            run.side_effect=OSError()
            start.stop_windows_tree(proc)
            proc.terminate.assert_called_once()
            proc.poll.return_value=0
            start.stop_windows_tree(proc)
            self.assertEqual(run.call_count,2)

    def test_portable(self):
        for name in ("docs/NUL.md","apps/COM1/a","apps/aux .txt","docs/x.","docs/file ","docs/a?.md"):
            self.assertFalse(allowed(name))
        self.assertTrue(allowed("docs/中文 文档.md"))
        for paths in [("apps/UI/a","apps/ui/b"),("docs/é.md","docs/e\u0301.md")]:
            with self.assertRaises(ValueError):
                portable_names(paths)

    def test_readiness(self):
        state={"gateway":5,"engines":dict(radar=1,compass=2,signals=3,strategy=4)}
        with patch.object(install.LOCAL,"open") as request:
            request.return_value.__enter__.return_value.status=200
            self.assertEqual(install.pending_services(state),[])
            self.assertEqual(request.call_count,5)
            request.side_effect=[request.return_value,ConnectionRefusedError(),request.return_value,
                                 request.return_value,TimeoutError()]
            self.assertEqual(install.pending_services(state),["compass","gateway"])
            self.assertEqual(len(install.pending_services({})),5)

    def test_windows_login_preserves_literal_path_and_preflight_errors(self):
        import os, start
        inherited = r'"C:\用户\A & B";C:\工具\!x!;%PATH%;' + "C:\\long;" * 1200
        prefix = r"C:\工具 100%\Python;C:\用户\Agent & tool"
        with tempfile.TemporaryDirectory() as folder, patch.object(start,"HOME",Path(folder)), \
             patch.dict(os.environ,{"PATH":inherited,"CHIVES_LOGIN_PATH":prefix}), \
             patch.object(sys,"stderr",None), patch.object(sys,"stdout",None):
            start.prepare_windows_login()
            try:
                self.assertEqual(os.environ["PATH"],prefix+";"+inherited)
                self.assertNotIn("CHIVES_LOGIN_PATH",os.environ)
                start.prepare_windows_login()
                self.assertEqual(os.environ["PATH"],prefix+";"+inherited)
            finally:
                sys.stdout.close()
                sys.stderr.close()

    def test_windowless_preflight_reports_without_a_console(self):
        import os, subprocess
        with tempfile.TemporaryDirectory() as folder:
            home=Path(folder)/"无窗口 & 启动"
            (home/"runtime").mkdir(parents=True)
            (home/"runtime/update-pending.json").touch()
            program=("import sys,start;sys.stderr=sys.stdout=None;"
                     "start.prepare_windows_login();raise SystemExit(start.run(None))")
            result=subprocess.run([sys.executable,"-B","-c",program],cwd=install.ROOT,
                                  env=dict(os.environ,CHIVESMCP_HOME=str(home)),
                                  capture_output=True,timeout=10)
            self.assertEqual(result.returncode,1)
            self.assertIn("升级中断",(home/"logs/stderr.log").read_text(encoding="utf8"))
            self.assertFalse((home/"runtime/instance.json").exists())

    def test_first_start_uses_login_paths_and_private_streams(self):
        import os
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ,
                PYTHONUTF8="0",CHIVES_LOGIN_PATH="stale"):
            root=Path(temp).resolve()
            (root/"logs").mkdir()
            target=root/"甲 & 100% !.py"
            target.write_text("import os,sys,json\n"
                "print(json.dumps([sys.flags.utf8_mode,os.environ['CHIVES_LOGIN_PATH'],"
                "os.getcwd(),sys.stdin.read()]))\n"
                "print('启动诊断',file=sys.stderr)\n",encoding="utf8")
            dirs=["甲 & 100%","乙 !"]
            with patch.object(install,"ROOT",root):
                child=install.start_windows_now(sys.executable,target,dirs)
                self.assertEqual(child.wait(timeout=15),0)
            self.assertEqual(json.loads((root/"logs/stdout.log").read_text(encoding="utf8")),
                             [1,";".join(dirs),str(root),""])
            self.assertIn("启动诊断",(root/"logs/stderr.log").read_text(encoding="utf8"))
            self.assertEqual(os.environ["CHIVES_LOGIN_PATH"],"stale")

    def test_service_keeps_agent_precedence_and_custom_bin(self):
        import os, shutil
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve()
            first,second,custom,other=[root/name for name in ("首选 cli","node","自定义 pnpm","unused")]
            for folder in (first,second,custom,other):
                folder.mkdir()
            suffix=".exe" if os.name=="nt" else ""
            for folder,name in ((first,"codex"),(second,"codex"),(custom,"hermes")):
                tool=folder/(name+suffix)
                tool.touch()
                tool.chmod(0o755)
            (custom/"bin").mkdir()
            nested=custom/"bin"/("claude"+suffix)
            nested.touch()
            nested.chmod(0o755)
            path=os.pathsep.join([".",str(first),str(other),str(second)])
            with patch.dict(os.environ,PATH=path,PNPM_HOME=str(custom),VOLTA_HOME="relative"), \
                    patch.object(install,"node",return_value=str(second/("node"+suffix))), \
                    patch.object(install,"PYTHON",str(second/("python"+suffix))):
                dirs=install.hostdirs()
            login=os.pathsep.join(dirs)
            self.assertEqual(Path(shutil.which("codex",path=login)).parent,first)
            self.assertEqual(Path(shutil.which("hermes",path=login)).parent,custom)
            self.assertEqual(Path(shutil.which("claude",path=login)).parent,custom/"bin")
            self.assertNotIn(str(other),dirs)
            self.assertTrue(all(Path(p).is_absolute() for p in dirs))

    def test_login(self):
        exe=r"C:\工具 100%\Python 3.12\pythonw.exe"
        target=r"C:\Users\甲 & 乙!%test%\chivesmcp\start.py"
        data=install.windows_login(exe,target,[r"C:\Program Files\nodejs",r"C:\用户\Agent & tool"])
        script=data.decode("utf8")
        self.assertNotIn("%PATH%",script)
        self.assertIn("DisableDelayedExpansion",script)
        self.assertIn(r'set "CHIVES_LOGIN_PATH=C:\Program Files\nodejs;C:\用户\Agent & tool"',script)
        self.assertEqual(script.splitlines()[-1].replace("%%","%"),f'start "" "{exe}" "{target}"')
        self.assertNotIn("\n",script.replace("\r\n",""))
        for bad in ['a"b','a\nb','a\rb','a\0b']:
            with self.assertRaises(SystemExit):
                install.windows_login(exe,target,[bad])

    @unittest.skipUnless(sys.platform=="win32","Requires cmd.exe and pythonw.exe")
    def test_login_cmd_execution(self):
        import os
        import subprocess
        import time
        exe=Path(sys.executable).with_name("pythonw.exe")
        self.assertTrue(exe.is_file())
        with tempfile.TemporaryDirectory() as d:
            base=Path(d).resolve()
            folder=base/"甲 & 乙!test! %test% 100%"/"chivesmcp"
            folder.mkdir(parents=True)
            script=folder/"start.py"
            script.write_text(
                "import json,os,sys\n"
                "from pathlib import Path\n"
                f"sys.path.insert(0,{str(install.ROOT)!r})\n"
                "from start import prepare_windows_login\n"
                "prepare_windows_login()\n"
                "p=Path(__file__).with_suffix('.tmp')\n"
                "p.write_text(json.dumps([sys.argv,sys.executable,sys.flags.utf8_mode,"
                "os.environ['PATH'].split(';')[:2],os.environ.get('PYTHONUSERBASE')]),encoding='utf8')\n"
                "p.replace(p.with_suffix('.json'))\n",encoding="utf8")
            receipt=script.with_suffix(".json")
            dirs=[str(folder),str(base/"用户工具 &(测试)")]
            userbase=str(folder/"依赖 !test! %test% & 100%")
            with patch.dict(os.environ,PYTHONUSERBASE=userbase):
                (base/"ChivesMCP.cmd").write_bytes(install.windows_login(exe,script,dirs))
            cmd=Path(os.environ["SystemRoot"])/"System32/cmd.exe"
            subprocess.run([cmd,"/d","/v:on","/c","ChivesMCP.cmd"],cwd=base,
                           env=dict(os.environ,test="unexpected",PYTHONUTF8="0",CHIVESMCP_HOME=str(folder),PYTHONUSERBASE=str(base/"stale")),
                           check=True,timeout=15)
            for _ in range(150):
                if receipt.exists():
                    break
                time.sleep(.1)
            self.assertTrue(receipt.exists(),"pythonw did not acknowledge login script")
            argv,actual,utf8,paths,actualbase=json.loads(receipt.read_text(encoding="utf8"))
            self.assertEqual(actualbase,userbase)
            self.assertEqual(argv,[str(script)])
            self.assertTrue(exe.samefile(actual))
            self.assertEqual(utf8,1)
            self.assertEqual(paths,dirs)

            # Run the actual startup entry point, stopping before any port is opened.
            (folder/"runtime").mkdir(exist_ok=True)
            (folder/"runtime/update-pending.json").touch()
            (folder/"VERSION").write_bytes((install.ROOT/"VERSION").read_bytes())
            script.write_bytes((install.ROOT/"start.py").read_bytes())
            subprocess.run([cmd,"/d","/v:on","/c","ChivesMCP.cmd"],cwd=base,
                           env=dict(os.environ,test="unexpected",PYTHONUTF8="0",CHIVESMCP_HOME=str(folder),PYTHONUSERBASE=str(base/"stale")),
                           check=True,timeout=15)
            log=folder/"logs/stderr.log"
            for _ in range(150):
                if log.exists() and "升级中断" in log.read_text(encoding="utf8"):
                    break
                time.sleep(.1)
            self.assertIn("升级中断",log.read_text(encoding="utf8"))
            self.assertFalse((folder/"runtime/instance.json").exists())

    def test_ownership(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)/"甲 %a% & 乙"/"chivesmcp"
            cmd,unit,plist=[Path(d)/name for name in ("example.cmd","example.service","example.plist")]
            with patch.multiple(install,ROOT=root,CMD=cmd,UNIT=unit,PLIST=plist,RUNTIME=Path(d)):
                py="python"
                target=root/"start.py"
                for file,data in [
                    (cmd,install.windows_login(py,target,["dir"])),
                    (unit,("ExecStart=python "+json.dumps(str(target),ensure_ascii=False).replace("%","%%")).encode()),
                    (unit,('[Service]\nExecStart="/opt/用户 甲/python" '+json.dumps(str(target),ensure_ascii=False).replace("%","%%")+'\nRestart=on-failure\n').encode()),
                    (plist,plistlib.dumps(dict(ProgramArguments=[py,str(target)])))]:
                    if file.exists():
                        file.unlink()
                    install.own_file(file,data)
                    self.assertTrue(install.owned(file))
                    install.own_file(file,data)
                    if file!=plist:
                        foreign=(data.replace(b'start "" ',b'rem ') if file==cmd else data.replace(b"ExecStart=",b"# ExecStart="))
                        file.write_bytes(foreign)
                        self.assertFalse(install.owned(file))
                        with self.assertRaises(SystemExit):
                            install.own_file(file,data)
                        self.assertEqual(file.read_bytes(),foreign)
                    file.write_bytes(str(root).encode())
                    self.assertFalse(install.owned(file))
                    with self.assertRaises(SystemExit):
                        install.own_file(file,data)
                    self.assertEqual(file.read_bytes(),str(root).encode())


if __name__=="__main__":
    unittest.main()
