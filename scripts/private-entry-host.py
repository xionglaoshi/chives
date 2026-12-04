#!/usr/bin/env python3
"""Bootstrap one explicitly requested HTTPS route on a Linux server with systemd and OpenSSH.
The enrolled SSH key can only manage its own route and reverse-forward one loopback port.
"""
import secrets, base64, hashlib, io, ipaddress, json, os, platform, pwd, re, shlex, shutil, socket, subprocess, sys, tarfile, tempfile, urllib.request
from pathlib import Path
from contextlib import contextmanager
from fcntl import flock, LOCK_EX
BASE=Path('/etc/chives-entries')
LIB=Path('/usr/local/lib/chives-entry')
VERSION='2.11.9'
HASH={'amd64':'0e85544340290a16ce4bfb76fe7d65e9de1bf3a6e67f5ccfff30b30d27ea4c73e078077b7bf3e58ae60b6b12e44327705287059c775bca5782e8ee85ea7edd75','arm64':'9e5e76d7888542924de2c25353ae87c5f77e2a22c5b1198633cae13688922282e05383d142599205c88d8d80eee5e967d291214d7abce4835329a191b20dd6e0'}
def checked(args, **kw):
    return subprocess.run(args,check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=90,**kw)
def write(p,data,mode=0o600):
    p.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as f:
        f.write(data.encode() if isinstance(data,str) else data);os.fchmod(f.fileno(),mode)
    os.replace(f.name,p)
def suffix(s):
    if not isinstance(s,str) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,62}',s):raise ValueError('网址后缀无效')
    return s
def install_binary(blob,arch):
    if arch not in HASH or hashlib.sha512(blob).hexdigest()!=HASH[arch]:raise ValueError('HTTPS 组件校验失败')
    with tarfile.open(fileobj=io.BytesIO(blob)) as tar:binary=tar.extractfile('caddy').read()
    write(LIB/('caddy-'+VERSION),binary,0o755)
def executable():
    dest=LIB/('caddy-'+VERSION)
    if dest.is_file():return str(dest)
    arch={'x86_64':'amd64','aarch64':'arm64'}.get(platform.machine())
    if arch not in HASH:raise ValueError('服务器处理器尚不支持')
    url=f'https://github.com/caddyserver/caddy/releases/download/v{VERSION}/caddy_{VERSION}_linux_{arch}.tar.gz'
    with urllib.request.urlopen(url,timeout=45) as r:blob=r.read(100*1024*1024)
    install_binary(blob,arch);return str(dest)
def port_free(port):
    with socket.socket() as s:
        try:s.bind(('0.0.0.0',port));return True
        except OSError:return False
SHARED=Path('/etc/caddy/Caddyfile')
SSHD_CONFIG=Path('/etc/ssh/sshd_config')
IMPORT='import /etc/chives-entries/routes/*.caddy'
def shared_site(ip):
    if not SHARED.is_file():return None
    content=SHARED.read_bytes();text=content.decode()
    if re.search(r'^\s*import\s+/etc/chives-entries/routes/\*\.caddy\s*(?:#.*)?$',text,re.M):return content,content
    # Add only to an unambiguous, explicitly named HTTPS site. Preserve other vhosts and all directives.
    bare=re.escape(str(ipaddress.IPv4Address(ip)))
    pat=re.compile(r'^(?:https://)?'+bare+r'(?::443)?[ \t]*\{[ \t]*(?:#[^\r\n]*)?\r?$',re.M)
    hits=list(pat.finditer(text))
    if len(hits)!=1:return None
    st=SHARED.lstat()
    if SHARED.is_symlink() or st.st_uid!=0 or st.st_mode&0o022:return None
    i=hits[0].end();return content,(text[:i]+'\n    '+IMPORT+text[i:]).encode()
def replace_config(path,old,new):
    if path.read_bytes()!=old:raise ValueError('Caddy 配置已被其他进程修改，请重试')
    st=path.stat()
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(new);os.fchown(f.fileno(),st.st_uid,st.st_gid);os.fchmod(f.fileno(),st.st_mode&0o777)
    os.replace(f.name,path)
def start_route(conf,path):
    ip=str(ipaddress.IPv4Address(conf['ip']));route=suffix(path);port=conf['port'];ident=conf['id']
    directory=BASE/ident;owner=directory/'managed';unit='chives-entry-'+ident
    # Shared Caddy hosts can import /etc/chives-entries/routes/*.caddy inside their HTTPS site.
    shared=SHARED;site=shared_site(ip)
    if site is not None:
        original,updated=site
        routes=BASE/'routes';routes.mkdir(exist_ok=True);file=routes/(ident+'.caddy')
        match=f'@chives_{ident}';text=f'{match} {{\n host {ip}\n path /{route} /{route}/*\n}}\nhandle {match} {{\n reverse_proxy 127.0.0.1:{port} {{\n header_up X-Chives-Client {{remote_host}}\n flush_interval -1\n }}\n}}\n'
        for other in routes.glob('*.caddy'):
            if other!=file and f'path /{route} /{route}/*' in other.read_text():raise ValueError('该网址后缀已使用')
        # Check effective routes as well as the snippets registered by Chives before touching the running site.
        adapted=json.loads(checked(['caddy','adapt','--config',str(shared),'--adapter','caddyfile']).stdout)
        paths=('/'+route,'/'+route+'/*')
        def conflicts(node):
            if isinstance(node,dict):
                for matcher in node.get('match',[]):
                    if isinstance(matcher,dict) and (not matcher.get('host') or ip in matcher['host']) and any(p in paths for p in matcher.get('path',[])):yield 1
                for value in node.values():yield from conflicts(value)
            elif isinstance(node,list):
                for value in node:yield from conflicts(value)
        owned=file.exists() and f'path /{route} /{route}/*' in file.read_text()
        if sum(conflicts(adapted))>int(owned):raise ValueError('该路径已有站点配置，请更换网址后缀')
        old=file.read_bytes() if file.exists() else None
        write(file,text,0o644)
        imported=False
        try:
            if updated!=original:
                write(directory/'Caddyfile.before-import',original);replace_config(shared,original,updated);imported=True
            checked(['caddy','validate','--config',str(shared)]);checked(['systemctl','reload','caddy'])
        except BaseException:
            if imported:replace_config(shared,updated,original)
            if old is None:file.unlink(missing_ok=True)
            else:write(file,old,0o644)
            raise
        return
    if not owner.exists() and not port_free(443):raise ValueError('443 已有站点。请在现有 Caddy HTTPS 站点导入 /etc/chives-entries/routes/*.caddy，或选择独立服务器；原站点未改动。')
    binary=executable();config=directory/'Caddyfile';unitfile=Path('/etc/systemd/system')/(unit+'.service')
    text=f'''{{
    admin off
    auto_https disable_redirects
    https_port 443
    default_sni {ip}
    servers {{
        protocols h1 h2
    }}
}}
https://{ip} {{
    tls {{
        issuer acme {{
            dir https://acme-v02.api.letsencrypt.org/directory
            profile shortlived
            disable_http_challenge
        }}
    }}
    @entry path /{route} /{route}/*
    handle @entry {{
        reverse_proxy 127.0.0.1:{port} {{
            header_up X-Chives-Client {{remote_host}}
            flush_interval -1
        }}
    }}
    respond 404
}}
'''
    old=config.read_bytes() if config.exists() else None
    write(config,text,0o644)
    service=f'''[Unit]
Description=Chives HTTPS entry {ident}
After=network-online.target
Wants=network-online.target
[Service]
DynamicUser=yes
StateDirectory={unit}
Environment=XDG_DATA_HOME=/var/lib/{unit}
Environment=XDG_CONFIG_HOME=/var/lib/{unit}
ExecStart={binary} run --config {config} --adapter caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
Restart=on-failure
RestartSec=5
[Install]
WantedBy=multi-user.target
'''
    if unitfile.exists() and not owner.exists():raise ValueError('系统已有同名服务')
    try:
        checked([binary,'adapt','--config',str(config),'--adapter','caddyfile'])
        write(unitfile,service,0o644);write(owner,'1');checked(['systemctl','daemon-reload'])
        checked(['systemctl','enable',unit]);checked(['systemctl','restart',unit])
    except BaseException:
        if old is not None:write(config,old,0o644);subprocess.run(['systemctl','restart',unit],capture_output=True)
        raise
def private_listener(port,proc=Path('/proc/net')):
    # sshd GatewayPorts=yes can override the requested bind. Never publish that plaintext port.
    seen=False
    for name in ('tcp','tcp6'):
        table=proc/name
        if not table.exists():continue
        for line in table.read_text().splitlines()[1:]:
            cols=line.split()
            if len(cols)<4 or cols[3]!='0A':continue
            addr,p=cols[1].split(':')
            if int(p,16)!=port:continue
            raw=bytes.fromhex(addr);packed=b''.join(raw[i:i+4][::-1] if sys.byteorder=='little' else raw[i:i+4] for i in range(0,len(raw),4))
            if not ipaddress.ip_address(packed).is_loopback:return False
            seen=True
    return seen
def manage(ident):
    cfg=json.loads((BASE/ident/'config.json').read_text());req=json.loads(sys.stdin.buffer.readline(2048))
    arch={'x86_64':'amd64','aarch64':'arm64'}.get(platform.machine())
    if req=={'action':'test'}:return {'id':ident,'arch':arch,'component':(LIB/('caddy-'+VERSION)).is_file(),'shared':shared_site(cfg['ip']) is not None}
    if req=={'action':'listener'}:return {'private':private_listener(cfg['port'])}
    if req.get('action')=='component':
        length=req.get('bytes',0)
        if not isinstance(length,int) or not 0<length<=100*1024*1024:raise ValueError('组件长度无效')
        install_binary(sys.stdin.buffer.read(length),arch);return {'id':ident}
    if req.get('action')!='activate':raise ValueError('不支持该入口操作')
    with (BASE/'routes.lock').open('a') as lock:
        flock(lock,LOCK_EX);start_route(cfg,suffix(req.get('suffix')))
    return {'id':ident}
def repair_forwarding(ident, connection):
    """Extend one unambiguous global PermitListen list by this entry's loopback port."""
    if os.getuid()!=0 or not re.fullmatch('[a-f0-9]{16}',ident):
        raise ValueError('需要服务器管理员授权')
    cfg=json.loads((BASE/ident/'config.json').read_text())
    port=cfg['port']
    if cfg['id']!=ident or not isinstance(port,int) or not 20000<=port<=60999:
        raise ValueError('入口配置无效')
    target=f'127.0.0.1:{port}'
    parts=connection.split()
    if len(parts)!=4:
        raise ValueError('无法确认本次 SSH 连接的来源和目标')
    client=str(ipaddress.ip_address(parts[0]))
    local=str(ipaddress.ip_address(parts[2]))
    local_port=int(parts[3])
    probe=['/usr/sbin/sshd','-T','-C',f"user={cfg['user']},host={client},addr={client},laddr={local},lport={local_port}"]
    def policy():
        return dict(line.split(' ',1) for line in checked(probe).stdout.decode().splitlines() if ' ' in line)
    with (BASE/'routes.lock').open('a') as lock:
        flock(lock,LOCK_EX)
        current=policy()
        if current.get('allowtcpforwarding') not in ('yes','all','remote') or current.get('disableforwarding')=='yes' or current.get('gatewayports')=='yes':
            raise ValueError('服务器禁止或强制公开 SSH 转发，无法在保留安全策略的前提下修复')
        allowed=current.get('permitlisten','').split()
        if 'any' in allowed or target in allowed or '127.0.0.1:*' in allowed:
            return {'changed':False}
        if not allowed or 'none' in allowed:
            raise ValueError('服务器明确禁止 SSH 监听，无法自动添加例外')
        files=[SSHD_CONFIG,*sorted((SSHD_CONFIG.parent/'sshd_config.d').glob('*.conf'))]
        candidates=[]
        for path in files:
            if not path.is_file() or path.is_symlink():continue
            st=path.stat()
            if st.st_uid!=0 or st.st_mode&0o022:continue
            original=path.read_bytes()
            for match in re.finditer(rb'(?im)^[ \t]*PermitListen[ \t]+([^#\r\n]+)',original):
                if re.search(rb'(?im)^[ 	]*Match[ 	]',original[:match.start()]):continue
                raw=match[1].rstrip()
                if raw.decode().split()==allowed:
                    at=match.start(1)+len(raw)
                    candidates.append((path,original,original[:at]+b' '+target.encode()+original[at:]))
        if len(candidates)!=1:raise ValueError('无法唯一定位生效的 SSH 白名单，已保留服务器配置')
        path,original,updated=candidates[0]
        services=[unit for unit in ('ssh.service','sshd.service') if subprocess.run(['systemctl','is-active','--quiet',unit]).returncode==0]
        if not services:raise ValueError('无法识别运行中的 SSH 服务')
        with tempfile.TemporaryDirectory(prefix='sshd-before-',dir=BASE/ident) as backup:
            write(Path(backup)/path.name,original)
            replace_config(path,original,updated)
            try:
                checked(['/usr/sbin/sshd','-t'])
                changed=policy()
                if changed.get('permitlisten','').split()!=[*allowed,target]:
                    raise ValueError('修复后的 SSH 白名单校验失败')
                checked(['systemctl','reload',services[0]])
            except BaseException:
                replace_config(path,updated,original)
                checked(['systemctl','reload',services[0]])
                raise
        return {'changed':True}

def enroll(req,code):
    if os.getuid()!=0:raise ValueError('服务器账号需具备安装 HTTPS 服务的管理权限')
    ident=req['id'];key=req['key'].strip();user=req['user'];ip=str(ipaddress.IPv4Address(req['ip']));port=req['port']
    if not re.fullmatch('[a-f0-9]{16}',ident) or not re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_-]{0,30}',user) or not 20000<=port<=60999 or not re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/=]{60,180}',key):raise ValueError('入口参数无效')
    acct=pwd.getpwnam(user)
    BASE.mkdir(exist_ok=True,mode=0o755);LIB.mkdir(exist_ok=True,parents=True,mode=0o755);(BASE/'routes').mkdir(exist_ok=True,mode=0o755)
    cfg=BASE/ident;cfg.mkdir(mode=0o755,exist_ok=True)
    record=cfg/'config.json'
    if not record.exists():
        for _ in range(20):
            if port_free(port):break
            port=20000+secrets.randbelow(41000)
    conf=dict(id=ident,ip=ip,user=user,port=port,key=key)
    if record.exists() and json.loads(record.read_text())!=conf:raise ValueError('此入口标识已被使用')
    if not record.exists() and not port_free(port):raise ValueError('服务器转发端口已占用，请重试添加')
    write(record,json.dumps(conf))
    helper=LIB/('manage-'+ident)
    write(helper,code,0o755)
    cmd=str(helper)
    if user!='root':
        checked(['which','sudo']);policy=Path('/etc/sudoers.d')/('chives-entry-'+ident)
        line=f'{user} ALL=(root) NOPASSWD: {cmd} ""\n'
        with tempfile.NamedTemporaryFile(mode='w') as f:
            f.write(line);f.flush();checked(['visudo','-cf',f.name])
        write(policy,line,0o440);cmd='/usr/bin/sudo -n '+cmd
    auth=f'restrict,port-forwarding,permitlisten="127.0.0.1:{port}",permitopen="127.0.0.1:1",command="{cmd}" {key} chives-entry-{ident}'
    # Write the user's authorized_keys with that user's permissions, without giving a user-writable path root privileges.
    pid=os.fork()
    if pid==0:
        try:
            os.initgroups(user,acct.pw_gid);os.setgid(acct.pw_gid);os.setuid(acct.pw_uid)
            ssh=Path(acct.pw_dir)/'.ssh';ssh.mkdir(exist_ok=True,mode=0o700)
            with (ssh/'authorized_keys').open('a+',encoding='utf8') as f:
                flock(f,LOCK_EX);os.fchmod(f.fileno(),0o600);f.seek(0);lines=f.read().splitlines()
                if auth not in lines:f.write('\n'+auth+'\n')
            os._exit(0)
        except BaseException:os._exit(1)
    if os.waitpid(pid,0)[1]:raise ValueError('不能安装此账号的入口公钥')
    return {'id':ident,'port':port}
if __name__=='__main__':
    try:
        if 'CHIVES_ENROLL' in globals():
            req=CHIVES_ENROLL
            result=repair_forwarding(req['id'],req['connection']) if req.get('action')=='repair-forwarding' else enroll(req,CHIVES_SOURCE)
        else:result=manage(Path(sys.argv[0]).name.removeprefix('manage-'))
        print(json.dumps(result))
    except Exception as e:
        msg=str(e) if isinstance(e,ValueError) else '服务器配置未完成：'+(os.path.basename(e.cmd[0]) if isinstance(e,subprocess.CalledProcessError) else type(e).__name__)
        print(msg,file=sys.stderr);sys.exit(1)
