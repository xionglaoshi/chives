"""Build and test the shipped source ZIP outside the Git checkout."""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib,json,os,subprocess,sys,zipfile
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from scripts.release import pack

def main():
    if not __debug__:
        raise SystemExit('Run without -O')
    with TemporaryDirectory(prefix='安装 100% & ') as tmp:
        base=Path(tmp).resolve()
        archive=pack(base)
        with zipfile.ZipFile(archive) as z:
            z.extractall(base)
        work=base/'chivesmcp'
        assert work.resolve()==work and not work.is_relative_to(ROOT)
        assert not (work/'.git').exists() and not (work/'node_modules').exists()
        spec=json.loads((work/'FILES.json').read_bytes())
        def verify():
            for name,digest in spec['files'].items():
                assert hashlib.sha256((work/name).read_bytes()).hexdigest()==digest,name
        verify()
        env={k:v for k,v in os.environ.items() if not k.upper().startswith(
            ('CHIVES','WEIXIN_','DSH_','CN_','PYTHONPATH','STRATEGY_','SURGE_','GIT_'))}
        env['CHIVES_TEST_BROWSER_PYTHON']=os.environ.get('CHIVES_TEST_BROWSER_PYTHON',sys.executable)
        if os.environ.get('CHIVES_TEST_BROWSER'):
            env['CHIVES_TEST_BROWSER']=os.environ['CHIVES_TEST_BROWSER']
        for command in (['install.py','build'],['install.py','check'],['tests/platform_instance.py'],
                        ['tests/browser_library.py'],['tests/market_recovery.py']):
            print('ZIP',sys.platform,spec['version'],*command,flush=True)
            subprocess.run([sys.executable,'-Bu',*command],cwd=work,env=env,timeout=700,check=True)
        verify()
        assert not (work/'user-data/secrets/market/device.json').exists()
        print('ZIP passed: sources unchanged, disposable accounts isolated')

if __name__=='__main__':
    main()
