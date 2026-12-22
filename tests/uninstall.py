"""Exercise the real installer in a disposable home without touching login services."""
from pathlib import Path
import os,sys,json,shutil,subprocess,tempfile

source=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='重装 验收 ') as tmp:
    user=Path(tmp).resolve()
    root=user/'.chives'
    root.mkdir()
    for name in ('VERSION','install.py','start.py'):
        shutil.copyfile(source/name,root/name)
    skill=root/'skills/chivesmcp'
    shutil.copytree(source/'skills/chivesmcp',skill)
    env=dict(os.environ,HOME=str(user),USERPROFILE=str(user),APPDATA=str(user/'AppData'),CHIVESMCP_HOME=str(root))
    def run(*args,ok=True):
        r=subprocess.run([sys.executable,'-B','install.py',*args],cwd=root,env=env,capture_output=True)
        assert (r.returncode==0)==ok,(args,r.stderr)
        return r.stdout.decode()
    files=[user/(name+'.json') for name in ['agent','modified','older','broken']]
    main,modified,older,broken=files
    original={'mcpServers':{'other':{'command':'existing'}},'theme':'个人'}
    main.write_text(json.dumps(original),encoding='utf8')
    def register(path):
        run('register','--mcp-json',path,'--assist','trae')
    oc=user/"opencode.json"
    run("register","--mcp-json",oc,ok=False)
    assert not oc.exists()
    native={"model":"local/demo","mcp":{"other":{"enabled":False}}}
    oc.write_text(json.dumps(native),encoding="utf8")
    command=("register","--format","opencode","--mcp-json",oc)
    run(*command,"--assist","trae",ok=False)
    run(*command)
    after=oc.read_bytes()
    entry=json.loads(after)["mcp"]["chivesmcp"]
    assert entry=={"type":"local","enabled":True,"command":[sys.executable,str(root/"scripts/chives_mcp.py")]}
    run(*command)
    run(*command,"--assist","opencode",ok=False)
    run("register","--mcp-json",oc,ok=False)
    run("register","--format","opencode","--mcp-json",main,ok=False)
    assert after==oc.read_bytes() and json.loads(main.read_bytes())==original
    run(*command,"--update-owned","--assist","opencode")
    assert json.loads(oc.read_bytes())["mcp"]["chivesmcp"]["command"][-2:]==["--assist","opencode"]
    register(main)
    older.write_bytes(main.read_bytes())
    for f in files:
        register(f)
    changed=json.loads(modified.read_bytes())
    changed['mcpServers']['chivesmcp']['extra']='keep'
    modified.write_text(json.dumps(changed),encoding='utf8')
    broken.write_bytes(b'{bad json')
    protected={p:p.read_bytes() for p in [modified,older,broken]}
    data=json.loads(main.read_bytes())
    data['theme']='changed after install'
    main.write_text(json.dumps(data),encoding='utf8')
    old=user/'old/skills'
    shutil.copytree(skill,old/'chivesmcp')
    new=user/'new/skills'
    run('link','--skills',old,'--skills',new)
    run('link','--skills',new)
    def simulate_copy():
        subprocess.run([sys.executable,'-B','-c',"""
from unittest.mock import patch
import install,sys
from pathlib import Path
with patch.object(sys,'platform','win32'),patch.object(Path,'symlink_to',side_effect=PermissionError()):
    install.link_skills([Path.home()/k for k in ('copy','mine')])
"""],cwd=root,env=env,check=True)
    simulate_copy()
    mine=user/'mine/chivesmcp/SKILL.md'
    mine.write_bytes(b'custom')
    private=root/'user-data/secrets/market/device.json'
    private.parent.mkdir(parents=True)
    private.write_bytes(b'identity-marker')
    ledger=root/'user-data/ledger.sqlite'
    ledger.write_bytes(b'positions-marker')
    connector=root/'runtime/http-connector.json'
    connector.write_bytes(b'fixture')
    protected.update({p:p.read_bytes() for p in (mine,private,ledger,old/'chivesmcp/SKILL.md')})
    before=main.read_bytes()
    assert '仅预览' in run('uninstall')
    assert before==main.read_bytes() and connector.exists() and (new/'chivesmcp').exists()
    locked=subprocess.run([sys.executable,'-B','-c',"""
import sys,subprocess,start
with start.exclusive():
    assert subprocess.run([sys.executable,'-B','install.py','uninstall','--apply'],capture_output=True).returncode!=0
"""],cwd=root,env=env)
    assert locked.returncode==0 and main.read_bytes()==before
    for _ in range(2):
        assert '保留，请复核' in run('uninstall','--apply')
        assert json.loads(oc.read_bytes())==native
        assert not connector.exists() and not (new/'chivesmcp').exists() and not (user/'copy/chivesmcp').exists()
        assert all(p.read_bytes()==v for p,v in protected.items())
        assert json.loads(main.read_bytes())==dict(original,theme='changed after install')
    assert any(p.read_bytes()==before for p in user.glob('.chivesmcp-*.bak'))
    register(main)
    run('link','--skills',new)
    assert json.loads(main.read_bytes())==data and (new/'chivesmcp/SKILL.md').read_bytes()==(skill/'SKILL.md').read_bytes()
    assert all(p.read_bytes()==v for p,v in protected.items())
    print('preview, lock, conflicts, links, copies, identity, ledger, backup and reinstall OK')
