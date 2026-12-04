import json, unittest, tempfile, os, importlib.util, subprocess
from unittest.mock import patch
from pathlib import Path
@unittest.skipIf(os.name=='nt','Linux remote bootstrap')
class HostTests(unittest.TestCase):
    def setUp(self):
        f=Path(__file__).resolve().parents[2]/'scripts/private-entry-host.py';spec=importlib.util.spec_from_file_location('host',f);self.m=importlib.util.module_from_spec(spec);spec.loader.exec_module(self.m)
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.dir=Path(self.tmp.name)
        self.m.BASE=self.dir/'state';self.m.SHARED=self.dir/'Caddyfile';self.m.BASE.mkdir();(self.m.BASE/'demo').mkdir()
        self.orig=b'https://192.0.2.30 {\n    respond /existing "keep"\n}\n';self.m.SHARED.write_bytes(self.orig)
        self.c={'id':'demo','ip':'192.0.2.30','port':20004}
    def test_explicit_site_preserves_original_and_rolls_back_invalid(self):
        # The actual helper runs as root. Point the ownership check at the fixture owner.
        def plan(ip):
            original=self.m.SHARED.read_bytes()
            return original,original.replace(b'{\n',('{\n    '+self.m.IMPORT+'\n').encode(),1)
        if os.getuid()==0:self.assertIsNotNone(self.m.shared_site(self.c['ip']))
        self.assertIsNone(self.m.shared_site('192.0.2.31'))
        def cli(args,**kw):
            if 'validate' in args:raise subprocess.CalledProcessError(1,args)
            return subprocess.CompletedProcess(args,0,b'{}',b'')
        with patch.object(self.m,'shared_site',side_effect=plan),patch.object(self.m,'checked',side_effect=cli):
            with self.assertRaises(subprocess.CalledProcessError):self.m.start_route(self.c,'entry')
            self.assertEqual(self.m.SHARED.read_bytes(),self.orig);self.assertFalse((self.m.BASE/'routes/demo.caddy').exists())
        with patch.object(self.m,'shared_site',side_effect=plan),patch.object(self.m,'checked',return_value=subprocess.CompletedProcess([],0,b'{}',b'')):
            self.m.start_route(self.c,'entry')
            self.assertIn(b'/existing',self.m.SHARED.read_bytes());self.assertIn('192.0.2.30',(self.m.BASE/'routes/demo.caddy').read_text())
    def test_reverse_port_must_only_listen_on_loopback(self):
        port=23456;f=self.dir/'tcp'
        def row(addr):return f'   0: {addr}:{port:04X} 00000000:0000 0A\n'
        import sys
        localhost='0100007F' if sys.byteorder=='little' else '7F000001'
        f.write_text('header\n'+row(localhost));self.assertTrue(self.m.private_listener(port,self.dir))
        f.write_text('header\n'+row(localhost)+row('00000000'));self.assertFalse(self.m.private_listener(port,self.dir))
    def test_never_takes_an_existing_path(self):
        self.m.SHARED.write_text(self.m.IMPORT+'\n')
        active={'routes':[{'match':[{'path':['/already','/already/*']}]}]}
        with patch.object(self.m,'checked',return_value=subprocess.CompletedProcess([],0,json.dumps(active).encode(),b'')):
            with self.assertRaisesRegex(ValueError,'路径已有'):self.m.start_route(self.c,'already')
        self.assertFalse((self.m.BASE/'routes/demo.caddy').exists())
    def test_repair_adds_only_the_entry_loopback_port_and_can_roll_back(self):
        self.m.SSHD_CONFIG=self.dir/'sshd_config'
        self.m.SSHD_CONFIG.write_text('PermitListen 127.0.0.1:22022\n')
        ident='a'*16
        cfg=self.m.BASE/ident
        cfg.mkdir()
        (cfg/'config.json').write_text(json.dumps(dict(id=ident,user='root',port=31229)))
        def fake_checked(args,**kwargs):
            if '-t' in args and broken:raise subprocess.CalledProcessError(1,args)
            if '-T' in args:
                allowed=self.m.SSHD_CONFIG.read_text().split()[1:]
                return subprocess.CompletedProcess(args,0,('allowtcpforwarding yes\ndisableforwarding no\ngatewayports clientspecified\npermitlisten '+' '.join(allowed)).encode(),b'')
            return subprocess.CompletedProcess(args,0,b'',b'')
        with patch.object(self.m.os,'getuid',return_value=0),patch.object(self.m.subprocess,'run',return_value=subprocess.CompletedProcess([],0)),patch.object(self.m,'checked',side_effect=fake_checked):
            # Production also requires root-owned configuration. The test fixture is owned by this runner.
            if self.m.SSHD_CONFIG.stat().st_uid!=0:
                from types import SimpleNamespace
                real=Path.stat
                def stat(path,*args,**kwargs):
                    st=real(path,*args,**kwargs)
                    return SimpleNamespace(st_uid=0,st_gid=st.st_gid,st_mode=st.st_mode) if path==self.m.SSHD_CONFIG else st
            else:
                stat=Path.stat
            def replace(path,before,after):
                assert path.read_bytes()==before
                path.write_bytes(after)
            with patch.object(Path,'stat',stat),patch.object(self.m,'replace_config',side_effect=replace):
                broken=True
                with self.assertRaises(subprocess.CalledProcessError):self.m.repair_forwarding(ident,'192.0.2.2 45321 192.0.2.3 22')
                self.assertEqual(self.m.SSHD_CONFIG.read_text(),'PermitListen 127.0.0.1:22022\n')
                broken=False
                self.assertTrue(self.m.repair_forwarding(ident,'192.0.2.2 45321 192.0.2.3 22')['changed'])
                self.assertEqual(self.m.SSHD_CONFIG.read_text(),'PermitListen 127.0.0.1:22022 127.0.0.1:31229\n')
if __name__=='__main__':unittest.main()
