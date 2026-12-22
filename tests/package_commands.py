"""Check installer command construction without executing any Windows shell."""
from pathlib import Path
import shutil,subprocess,sys,tempfile,unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import install

class Commands(unittest.TestCase):
    def test_windows(self):
        with tempfile.TemporaryDirectory(prefix="中文 & %TMP% ! ") as tmp:
            base=Path(tmp).resolve()
            real_node=install.node()
            node=base/"node.exe"
            for name,entry in [('npm','npm-cli.js'),('pnpm','pnpm.cjs'),('pnpm','pnpm.mjs')]:
                with self.subTest(entry=entry),patch.object(shutil,'which',return_value=str(base/(name+'.cmd'))):
                    self.assertEqual(install.package_command(str(node),name,True),[])
                    js=base/'node_modules'/name/'bin'/entry
                    js.parent.mkdir(parents=True,exist_ok=True)
                    js.write_text('console.log(JSON.stringify(process.argv.slice(2)))',encoding='utf8')
                    cmd=install.package_command(str(node),name,True)
                    self.assertEqual(cmd,[str(node),str(js)])
                    import json
                    payload=[str(base),'--prefix',str(base/'目录&100%')]
                    result=subprocess.check_output([real_node,*cmd[1:],*payload])
                    self.assertEqual(json.loads(result),payload)
                    js.unlink()

    def test_native(self):
        with patch.object(shutil,'which',return_value='pnpm.exe'):
            self.assertEqual(install.package_command('node.exe','pnpm',True),['pnpm.exe'])
        with patch.object(shutil,'which',return_value='/opt/bin/pnpm'):
            self.assertEqual(install.package_command('node','pnpm',False),['/opt/bin/pnpm'])

    def test_staged_upgrade_reuses_pinned_builder_and_store(self):
        import os
        with tempfile.TemporaryDirectory(prefix="用户 100% & ") as tmp:
            root=Path(tmp).resolve()/"chivesmcp"
            stage=root/".update-test"
            stage.mkdir(parents=True)
            cli=root/"runtime/builder/node_modules/pnpm/bin/pnpm.cjs"
            cli.parent.mkdir(parents=True)
            cli.write_text("console.log('10.33.0')",encoding='utf8')
            (root/".pnpm-store").mkdir()
            node=install.node()
            with patch.multiple(install,ROOT=stage,RUNTIME=stage/"runtime"),patch.dict(os.environ,CHIVESMCP_UPDATING="1"),patch.object(install,'ensure_dependencies'),patch.object(install,'node',return_value=node),patch.object(install,'package_command',return_value=[]),patch.object(install,'run') as run:
                install.prepare()
                deps,build=[item.args[0] for item in run.call_args_list]
                self.assertEqual(deps[:2],[node,cli])
                self.assertEqual(build[:2],[node,cli])
                self.assertEqual(deps[deps.index("--store-dir")+1],root/".pnpm-store")
                cli.write_text("console.log('9.9.9')",encoding='utf8')
                with self.assertRaises(SystemExit):
                    install.prepare()

    def test_fallback(self):
        with patch.object(install,'ensure_dependencies'),patch.object(install,'node',return_value='node'), \
             patch.object(install,'package_command',side_effect=[['bad'],['node','npm-cli.js']]), \
             patch.object(subprocess,'check_output',side_effect=subprocess.TimeoutExpired('bad',30)), \
             patch.object(install,'run') as run:
            install.prepare()
            install_cmd,dependencies,build=[item.args[0] for item in run.call_args_list]
            self.assertEqual(install_cmd[:3],['node','npm-cli.js','install'])
            self.assertIn('pnpm@10.33.0',install_cmd)
            self.assertEqual(dependencies[:2],build[:2])
            self.assertEqual(build[:2],['node',install.RUNTIME/'builder/node_modules/pnpm/bin/pnpm.cjs'])

if __name__=='__main__':
    unittest.main()
