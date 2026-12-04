#!/usr/bin/env python3
"""Register unattended startup at OS boot under the installing user's identity."""
import argparse, getpass, json, os, plistlib, shlex, shutil, subprocess, sys, time, urllib.request
from pathlib import Path
LABEL='local.chives.public-start'
HTTP=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def healthy(port,path):
    try:
        with HTTP.open(f'http://127.0.0.1:{port}{path}',timeout=4) as r:return r.status==200 and json.load(r).get('ok') is True
    except (OSError,ValueError,TypeError,AttributeError):return False
def command(repo,home):
    if repo.parent.name=='releases':
        ready=home/'ready'
        name=ready.read_text().strip() if ready.exists() else repo.name
        if name in ('','.','..') or Path(name).name!=name:raise ValueError('安装版本标识无效')
        release=home/'releases'/name
        python=release/('.venv/Scripts/python.exe' if os.name=='nt' else '.venv/bin/python')
        code="import runpy,sys,pathlib;r,p=map(pathlib.Path,sys.argv[1:]);runpy.run_path(str(p/'install.py'))['control'](r,p,'open')"
        return [str(python),'-c',code,str(home),str(release)]
    if sys.platform=='darwin':return ['/bin/bash',str(repo/'scripts/serve-chives.sh'),'once']
    return ['/bin/bash',str(repo/'scripts/chives.sh'),'start','--engines']
def supervise(repo,home):
    while True:
        if not (healthy(8880,'/api/health') and healthy(8888,'/api/health')):
            try:subprocess.run(command(repo,home),timeout=420)
            except (OSError,subprocess.SubprocessError):pass
        time.sleep(30)
def install_release_launcher(stable,home,release):
    # Use the OS interpreter when available. On Windows the original installed release is retained during updates.
    if os.name!='nt':
        launcher=stable/'python-current'
        body='#!/bin/sh\nset -eu\nh='+shlex.quote(str(home))+'\nv=$(cat "$h/ready" 2>/dev/null || printf %s '+shlex.quote(release.name)+')\ncase "$v" in ""|.|..|*/*) exit 1;; esac\nexec "$h/releases/$v/.venv/bin/python" "$@"\n'
        launcher.write_text(body);launcher.chmod(0o700);return str(launcher)
    return sys.executable
def windows_task(powershell,args,home,remove=False):
    import base64
    ps=lambda s:"'"+s.replace("'","''")+"'"
    argline=subprocess.list2cmdline(args[1:]);pid=LABEL
    original=subprocess.check_output([powershell,'-NoProfile','-Command','[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],text=True).strip()
    import re
    if not re.fullmatch(r'S-1-[0-9-]+',original):raise ValueError('无法确认当前 Windows 用户')
    code=f"""$ErrorActionPreference='Stop'
$me={ps(original)}
$prior=Get-ScheduledTask -TaskName {ps(pid)} -ErrorAction SilentlyContinue
if ($prior -and $prior.Description -ne {ps('Chives '+str(home))}) {{throw 'Existing startup task belongs to another installation'}}
$a=New-ScheduledTaskAction -Execute {ps(args[0])} -Argument {ps(argline)}
$t=New-ScheduledTaskTrigger -AtStartup
$p=New-ScheduledTaskPrincipal -UserId $me -LogonType S4U -RunLevel Limited
$s=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName {ps(pid)} -Description {ps('Chives '+str(home))} -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null
"""
    if remove:
        code=f"""$ErrorActionPreference='Stop'
$t=Get-ScheduledTask -TaskName {ps(pid)} -ErrorAction SilentlyContinue
if ($t) {{if ($t.Description -ne {ps('Chives '+str(home))}) {{throw 'Task ownership changed'}};Stop-ScheduledTask -TaskName {ps(pid)} -ErrorAction SilentlyContinue;Unregister-ScheduledTask -TaskName {ps(pid)} -Confirm:$false}}
"""
    encoded=base64.b64encode(code.encode('utf-16le')).decode()
    # Elevate registration only. The task itself is never run as SYSTEM.
    elevation=f"$p=Start-Process powershell -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile -EncodedCommand {encoded}';exit $p.ExitCode"
    subprocess.run([powershell,'-NoProfile','-Command',elevation],check=True)
def install(repo,home):
    user=getpass.getuser()
    if sys.platform=='darwin':
        import pwd
        user=pwd.getpwuid(os.getuid()).pw_name
    stable=home/'runtime'/'public-start';stable.mkdir(parents=True,exist_ok=True,mode=0o700)
    script=stable/'supervisor.py';tmp=stable/'supervisor.new';shutil.copyfile(__file__,tmp);os.replace(tmp,script)
    # Stable launcher delegates to the current release after an upgrade.
    py=sys.executable
    if repo.parent.name=='releases':
        # Bundled interpreters belong to releases. Keep a stable selector for future upgrades.
        py=install_release_launcher(stable,home,repo)
    args=[py,str(script),'run','--repo',str(repo),'--home',str(home)]
    if sys.platform=='darwin':
        import tempfile, base64
        path=Path('/Library/LaunchDaemons')/(LABEL+'.plist')
        spec=dict(Label=LABEL,UserName=user,ProgramArguments=args,RunAtLoad=True,KeepAlive=True,ThrottleInterval=15,
                  EnvironmentVariables={'HOME':str(Path.home()),'USER':user,'LOGNAME':user,'PATH':'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'})
        blob=plistlib.dumps(spec)
        if path.is_file() and path.read_bytes()==blob and subprocess.run(['launchctl','print','system/'+LABEL],capture_output=True).returncode==0:
            (stable/'installed').touch();return
        if path.exists():
            old=plistlib.loads(path.read_bytes())
            if old.get('UserName')!=user or old.get('Label')!=LABEL:raise ValueError('已存在其他用户的开机服务')
        # Never install a user-writable plist as root. Embed the inspected, generated bytes.
        payload=base64.b64encode(blob).decode()
        cmd=f"set -eu; t=$(/usr/bin/mktemp /Library/LaunchDaemons/.chives.XXXXXX); /bin/echo {payload} | /usr/bin/base64 -D > \"$t\"; /usr/bin/plutil -lint \"$t\"; /usr/sbin/chown root:wheel \"$t\"; /bin/chmod 644 \"$t\"; /bin/mv \"$t\" {path}; /bin/launchctl bootout system/{LABEL} >/dev/null 2>&1 || true; /bin/launchctl bootstrap system {path}"
        subprocess.run(['/usr/bin/osascript','-e','do shell script '+json.dumps(cmd)+' with administrator privileges'],check=True)
    elif os.environ.get('WSL_DISTRO_NAME') and sys.platform.startswith('linux'):
        import pwd
        user=pwd.getpwuid(os.getuid()).pw_name
        windows_task('powershell.exe',['wsl.exe','--distribution',os.environ['WSL_DISTRO_NAME'],'--user',user,'--exec',*args],home)
    elif sys.platform.startswith('linux'):
        import pwd
        user=pwd.getpwuid(os.getuid()).pw_name
        unit=Path.home()/'.config/systemd/user/chives-public-start.service';unit.parent.mkdir(exist_ok=True,parents=True)
        quote=lambda s:'"'+s.replace('\\','\\\\').replace('"','\\"').replace('%','%%').replace('$','$$')+'"'
        content='[Unit]\nDescription=Chives public entry startup\n[Service]\nExecStart='+ ' '.join(map(quote,args))+'\nRestart=always\nRestartSec=15\n[Install]\nWantedBy=default.target\n'
        if unit.exists() and not unit.read_text().startswith('[Unit]\nDescription=Chives public entry startup\n'):raise ValueError('已有同名服务')
        unit.write_text(content)
        loginctl=shutil.which('loginctl')
        if not loginctl:raise ValueError('未找到 loginctl，无法注册开机服务')
        try:
            subprocess.run([loginctl,'enable-linger',user],check=True)
        except subprocess.CalledProcessError:
            sudo=shutil.which('sudo')
            if sudo and subprocess.run([sudo,'-n',loginctl,'enable-linger',user],check=False).returncode==0:
                pass
            else:
                pkexec=shutil.which('pkexec')
                if not pkexec:raise ValueError('本机没有可用的图形管理员授权服务')
                subprocess.run([pkexec,loginctl,'enable-linger',user],check=True)
        subprocess.run(['systemctl','--user','daemon-reload'],check=True)
        subprocess.run(['systemctl','--user','enable','--now',unit.name],check=True)
    elif os.name=='nt':
        windows_task('powershell',args,home)
    else:raise ValueError('当前系统不支持开机服务')
    (stable/'installed').touch()
def remove(repo,home):
    marker=home/'runtime/public-start/installed'
    if not marker.is_file():return
    if sys.platform=='darwin':
        import pwd
        path=Path('/Library/LaunchDaemons')/(LABEL+'.plist')
        if path.is_file():
            spec=plistlib.loads(path.read_bytes());args=spec.get('ProgramArguments',[])
            if spec.get('UserName')!=pwd.getpwuid(os.getuid()).pw_name or str(home/'runtime/public-start/supervisor.py') not in args:raise ValueError('启动项与此安装不匹配')
            cmd=f'/bin/launchctl bootout system/{LABEL} >/dev/null 2>&1 || true; /usr/bin/unlink {path}'
            subprocess.run(['/usr/bin/osascript','-e','do shell script '+json.dumps(cmd)+' with administrator privileges'],check=True)
    elif os.name=='nt' or os.environ.get('WSL_DISTRO_NAME'):
        windows_task('powershell' if os.name=='nt' else 'powershell.exe',['wsl.exe'],home,True)
    elif sys.platform.startswith('linux'):
        unit=Path.home()/'.config/systemd/user/chives-public-start.service'
        if unit.is_file():
            if 'Description=Chives public entry startup' not in unit.read_text():raise ValueError('启动项与此安装不匹配')
            subprocess.run(['systemctl','--user','disable','--now',unit.name],check=True);unit.unlink()
            subprocess.run(['systemctl','--user','daemon-reload'],check=True)
    marker.unlink(missing_ok=True)
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('action',choices=['install','run','remove']);p.add_argument('--repo',type=Path,required=True);p.add_argument('--home',type=Path,required=True);a=p.parse_args()
    ({'install':install,'run':supervise,'remove':remove}[a.action])(a.repo.resolve(),a.home.resolve())
