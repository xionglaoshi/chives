"""Exercise the interpreter's bundled pip without using a registry or the real user site."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='测试 Python ') as tmp:
    home=Path(tmp).resolve()
    for name in ('install.py','start.py','VERSION'):
        shutil.copyfile(ROOT/name,home/name)
    (home/'requirements.txt').write_text('chives-probe==1.0\n',encoding='utf8')
    with zipfile.ZipFile(home/'chives_probe-1.0-py3-none-any.whl','w') as wheel:
        meta='chives_probe-1.0.dist-info/'
        wheel.writestr('chives_probe.py','ok=True\n')
        wheel.writestr(meta+'METADATA','Metadata-Version: 2.1\nName: chives-probe\nVersion: 1.0\n')
        wheel.writestr(meta+'WHEEL','Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
        wheel.writestr(meta+'RECORD','')
    env={k:v for k,v in os.environ.items() if not k.upper().startswith(('PYTHON','PIP_','CHIVESMCP_'))}
    env.update(HOME=tmp,USERPROFILE=tmp,PYTHONUSERBASE=str(home/'user'),PYTHONUTF8='1',
               PIP_CONFIG_FILE=os.devnull,PIP_NO_INDEX='1',PIP_FIND_LINKS=home.as_uri(),PIP_NO_CACHE_DIR='1')
    def probe(code):
        subprocess.run([sys.executable,'-B','-S','-c',code],env=env,cwd=home,check=True)
    probe("""
import install,site,sysconfig
from unittest.mock import patch
with patch.object(sysconfig,'get_path',return_value='.'):
    try: install.ensure_dependencies()
    except SystemExit as exc: assert 'pip' in str(exc)
    else: raise AssertionError('missing installer not reported')
""")
    env.pop('CHIVESMCP_HOME',None)
    import sysconfig
    if not list((Path(sysconfig.get_path('stdlib'))/'ensurepip'/'_bundled').glob('pip-*-py3-none-any.whl')):
        print('No bundled wheel in this distribution. Missing-pip diagnostic verified.')
    else:
        probe("""
import install,site,sys
from importlib.util import find_spec
from pathlib import Path
assert find_spec('pip') is None and find_spec('packaging') is None
site.ENABLE_USER_SITE=True
target=Path(site.getusersitepackages())
assert target.resolve().is_relative_to(Path.cwd()) and not target.exists()
before=sys.path.copy()
install.ensure_dependencies()
assert before==sys.path and (target/'chives_probe.py').is_file()
assert not (target/'pip').exists()
sys.path.insert(0,str(target))
install.ensure_dependencies(verify_only=True)
import chives_probe
assert chives_probe.ok
install.RUNTIME.mkdir()
install.remember_user_site()
assert (install.RUNTIME/'python-user.json').exists()
print('Verified missing pip and packaging, local wheel installation and user-site readback')
""")
        env.pop("PYTHONUSERBASE")
        probe("""
import site,sys,start
site.ENABLE_USER_SITE=True
start.restore_user_site()
import chives_probe
assert chives_probe.ok
assert site.getusersitepackages() in sys.path
print('Restored custom user site after the host removed PYTHONUSERBASE')
""")
        probe("""
import install,site,sys
from pathlib import Path
from unittest.mock import patch
site.ENABLE_USER_SITE=True
sys.argv=['install.py','enable']
with patch.object(install,'refresh_copies'), patch.object(install,'service') as service:
    install.main()
    service.assert_called_once_with('enable')
assert install.login_python_env()=={'PYTHONUSERBASE':str(Path.cwd()/'user')}
import chives_probe
assert chives_probe.ok
print('Re-enabled service with the saved Python package directory')
""")
