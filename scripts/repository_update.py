"""Compare one published GitHub main snapshot with the installed source. No module selectors."""
import contextlib, hashlib, json, os, pathlib, re, shutil, subprocess, sys, tarfile, tempfile, time, urllib.request, uuid
from collections import Counter
from pathlib import Path

REMOTE='https://github.com/xionglaoshi/chives.git'
API='https://api.github.com/repos/xionglaoshi/chives'
RESERVED={'.git','credentials','user-data','user','profile','workspace','public-data','data','runtime','logs','secrets','.venv','node_modules','cache','releases','runtime-paths.json','.installed','.chives-source.json'}
def atomic(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile('w',encoding='utf8',dir=path.parent,delete=False) as f: json.dump(obj,f,ensure_ascii=False)
    os.replace(f.name,path)
def load(path,default):
    return json.loads(path.read_text('utf8')) if path.is_file() else default
def managed(name):
    parts=name.split('/')
    if not parts or parts[0].lower() in RESERVED or any(x.lower() in ('','.','..','.git','node_modules','.venv') or ':' in x or '\\' in x for x in parts):
        raise ValueError('仓库路径与安装或私人数据目录冲突')
    return name
def blob(b):return hashlib.sha1(b'blob '+str(len(b)).encode()+b'\0'+b).hexdigest()
def local(root,name):
    target=root/managed(name)
    if any(p.is_symlink() for p in (target,*target.parents) if p!=root and root in p.parents):raise ValueError('更新路径包含符号链接，已保留本机文件')
    if not target.exists():return None
    if target.is_dir():return ('directory',0)
    if not target.is_file():raise ValueError('更新路径含特殊文件，已保留本机文件')
    return blob(target.read_bytes()), int(os.name!='nt' and bool(target.stat().st_mode&0o111))
def git(root,*args,raw=False,stdin=None,allow=False):
    proxy=os.environ.get('CHIVES_GIT_PROXY')
    cmd=['git','--no-optional-locks',*(['-c','http.proxy='+proxy] if proxy else []),*args]
    r=subprocess.run(cmd,cwd=root,env={**os.environ,'GIT_TERMINAL_PROMPT':'0'},input=stdin,capture_output=True,timeout=100)
    if r.returncode and not allow:raise RuntimeError('无法读取 Git 仓库或远端 main，请检查网络和 Git 配置')
    return r.stdout if raw else r.stdout.decode().strip()
def git_tree(root,ref,sparse):
    tree={}
    for rec in git(root,'ls-tree','-rz',ref,raw=True).split(b'\0'):
        if not rec:continue
        h,k=rec.split(b'\t',1);mode,kind,oid=h.split()
        if mode not in (b'100644',b'100755'):raise ValueError('仓库含不支持的特殊文件')
        tree[managed(k.decode())]=(oid.decode(),int(mode==b'100755' and os.name!='nt'))
    if sparse and tree:
        included=git(root,'sparse-checkout','check-rules','-z',raw=True,stdin=b'\0'.join(p.encode() for p in tree)+b'\0').decode().split('\0')
        return {p:tree[p] for p in included if p in tree}
    return tree
def inspect_bundle(bundle,prefix,raw_modes=False):
    out={}
    for e in bundle:
        if e.isdir() and (e.name==prefix or e.name.startswith(prefix+'/')):continue
        if not e.isfile() or not e.name.startswith(prefix+'/'):raise ValueError('仓库快照格式不正确')
        p=managed(e.name[len(prefix)+1:])
        if p in out:raise ValueError('仓库路径重复')
        out[p]=(blob(bundle.extractfile(e).read()),int((raw_modes or os.name!='nt') and bool(e.mode&0o111)))
    return out
def tree_hash(tree):
    root={}
    for name,(oid,x) in tree.items():
        parts=name.split('/');node=root
        for part in parts[:-1]:node=node.setdefault(part,{})
        node[parts[-1]]=(oid,x)
    def digest(d):
        buf=b''
        for key,value in sorted(d.items(),key=lambda kv:kv[0].encode()+ (b'/' if isinstance(kv[1],dict) else b'')):
            mode,oid=('40000',digest(value)) if isinstance(value,dict) else ('100755' if value[1] else '100644',value[0])
            buf+=mode.encode()+b' '+key.encode()+b'\0'+bytes.fromhex(oid)
        return hashlib.sha1(b'tree '+str(len(buf)).encode()+b'\0'+buf).hexdigest()
    return digest(root)
def manifest(release,revision,original):
    changed={}
    for p,expected in original.items():
        got=local(release,p)
        if got!=tuple(expected):changed[p]=got
    atomic(release/'.chives-source.json',dict(revision=revision,source=original,installed=changed))
def label(p):
    rules=[('meeting','会议'),('watch','盯盘与自选'),('notification','通知'),('public-entry','公网入口'),('private-entry','公网入口'),('portfolio','持仓分析'),('holding','持仓分析'),('settings','设置'),('updates','升级更新'),('harness','Bot 内核连接'),('featured-data/','公共特色数据'),('skills/','策略与技能'),('bots/','Bot 岗位'),('deploy/','安装与部署'),('docs/','使用文档'),('test','测试'),('apps/web/','工作台界面'),('apps/server/','工作台服务'),('packages/','研究工具'),('scripts/','运行工具'),('.md','文档')]
    return next((v for k,v in rules if k in p.lower()),'项目配置与资源')
class Repository:
    def __init__(self,root,remote=REMOTE):
        self.root=root.resolve();self.remote=remote;self.checkout=(root/'.git').exists()
        self.packaged=not self.checkout and root.parent.name=='releases'
        self.home=root.parent.parent if self.packaged else root
        self.state=self.home/'runtime/repository-update';self.state.mkdir(parents=True,exist_ok=True)
    def request(self,url):
        proxy=os.environ.get('CHIVES_GIT_PROXY')
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({'https':proxy}) if proxy else urllib.request.ProxyHandler())
        return opener.open(urllib.request.Request(url,headers={'User-Agent':'Chives-Updater','Accept':'application/vnd.github+json'}),timeout=45)
    def cached_bundle(self,rev):
        if not re.fullmatch('[0-9a-f]{40}',rev):raise ValueError('GitHub 提交编号无效')
        path=self.state/(rev+'.tgz')
        if not path.exists():
            with tempfile.NamedTemporaryFile(dir=self.state,delete=False) as f:
                tmp=Path(f.name)
                try:
                    with self.request('https://codeload.github.com/xionglaoshi/chives/tar.gz/'+rev) as r:shutil.copyfileobj(r,f)
                except BaseException:tmp.unlink(missing_ok=True);raise
            try:
                with tarfile.open(tmp) as t:
                    if t.pax_headers.get('comment')!=rev:raise ValueError('GitHub 快照与提交编号不一致')
                os.replace(tmp,path)
            finally:tmp.unlink(missing_ok=True)
        return path
    def package_tree(self,rev,expected_tree=None):
        path=self.cached_bundle(rev)
        with tarfile.open(path) as t:
            if t.pax_headers.get('comment')!=rev:raise ValueError('源码快照与提交不匹配')
            tree=inspect_bundle(t,'chives-'+rev,raw_modes=True)
        if expected_tree and tree_hash(tree)!=expected_tree:
            if path.parent==self.state:path.unlink(missing_ok=True)
            raise ValueError('源码快照内容与 GitHub 的文件树不一致')
        return tree if os.name!='nt' else {p:(v[0],0) for p,v in tree.items()}
    def diff(self,fetch=True):
        src=self.root;installed=load(src/'.chives-source.json',{});overrides=installed.get('installed',{})
        protected=False;extra=[];subject='';dev=False;dirty=False;diverged=False
        if self.checkout:
            if fetch:git(src,'fetch','--no-tags',self.remote,'+refs/heads/main:refs/remotes/origin/main')
            rev=git(src,'rev-parse','origin/main');head=git(src,'rev-parse','HEAD')
            receipt=load(self.state/'applied.json',{});base=receipt.get('revision',head)
            if not git(src,'rev-parse','--verify',base+'^{commit}',allow=True):base=head
            if git(src,'merge-base',base,head,allow=True)==base:base=head
            sparse=git(src,'config','--bool','core.sparseCheckout',allow=True)=='true'
            before=git_tree(src,base,sparse);after=before if base==rev else git_tree(src,rev,sparse)
            dev=git(src,'config','--bool','chives.development',allow=True)=='true'
            if dev:
                extra=[p for p in git(src,'ls-files','--others','--exclude-standard','-z',raw=True).decode().split('\0') if p and p not in after]
                dirty=bool(git(src,'status','--porcelain','--untracked-files=normal'));diverged=git(src,'merge-base',base,rev,allow=True)!=base
            if base!=rev:subject=git(src,'log','-1','--format=%s',rev)[:120]
        else:
            if not self.packaged:raise ValueError('无法识别 Chives 安装目录')
            with self.request(API+'/commits/main') as r:info=json.load(r)
            rev=info['sha'];subject=info.get('commit',{}).get('message','').split('\n')[0][:120]
            expected_tree=info['commit']['tree']['sha'];after=self.package_tree(rev,expected_tree);self.expected_tree=expected_tree;base=installed.get('revision','')
            if not base:
                m=re.match(r'main-([a-f0-9]{16})-',src.name)
                if m:
                    if rev.startswith(m[1]):base=rev
                    else:
                        with self.request(API+'/commits/'+m[1]) as r:base=json.load(r)['sha']
            before={k:tuple(v) for k,v in installed.get('source',{}).items()} if 'source' in installed else (after if not base or rev==base else self.package_tree(base))
        changes={};incoming={};overlap=False
        for p in before.keys()|after.keys():
            got=local(src,p);expected=after.get(p)
            if got==('directory',0) and expected is None:got=None
            if p in overrides and got==(tuple(overrides[p]) if overrides[p] is not None else None):got=before.get(p)
            if expected!=got:
                changes[p]='removed' if expected is None else 'added' if got is None else 'modified'
                if before.get(p)!=expected:
                    incoming[p]=changes[p]
                    if before.get(p)!=got:overlap=True
        if dev:
            # Staged edits must survive even when a later working-tree edit happened to undo them.
            staged=set(git(src,'diff','--cached','--name-only','-z',raw=True).decode().split('\0'))
            protected=diverged or overlap or bool(staged & incoming.keys()) or (base==rev and dirty)

        topics=Counter(label(p) for p in [*changes,*extra]);counts=Counter(changes.values())
        summary=[]
        if changes or extra:
            summary.append('、'.join(k+' '+str(v)+' 项' for k,v in [('仓库新增',counts['added']),('内容不同',counts['modified']),('仓库已移除',counts['removed']),('本地另有',len(extra))] if v)+'。')
            summary.append('主要涉及'+'、'.join(k for k in ([x for x in ('会议','盯盘与自选','通知','持仓分析','公网入口','公共特色数据','升级更新') if x in topics]+[x for x,_ in topics.most_common() if x not in ('会议','盯盘与自选','通知','持仓分析','公网入口','公共特色数据','升级更新')])[:4])+'。')
        if subject and base!=rev:summary.append('最近提交：'+subject)
        if protected:summary.append('仓库更新与开发改动重叠，已保留本机源码。' if base!=rev else 'GitHub 没有新提交，本机尚未发布的开发改动已保留。')
        elif dev and dirty:summary.append('更新只写入仓库有新变化的文件，其余开发改动保留。')
        if not summary:summary=['本机与 GitHub main 一致。']
        current=latest=None
        if (src/'VERSION').exists() or 'VERSION' in after or 'VERSION' in before:
            import runpy
            rules=runpy.run_path(str(Path(__file__).with_name('version.py')))
            number=rules['number']
            try:
                if (src/'VERSION').exists():current=rules['check'](src)
                elif 'VERSION' in before:raise ValueError('本机版本记录缺失')
                if 'VERSION' not in after:raise ValueError('远端尚无产品版本')
                if self.checkout:
                    latest,rows=rules['validate'](lambda f:git(src,'show',rev+':'+f))
                else:
                    with tarfile.open(self.cached_bundle(rev)) as bundle:
                        latest,rows=rules['validate'](lambda f:bundle.extractfile('chives-'+rev+'/'+f).read().decode('utf8'))
                if current and number(latest)<number(current):raise ValueError('本机版本领先，禁止降级')
                summary.insert(0,'本机 '+(current or '旧版')+' · GitHub main '+latest)
                summary.extend(row[0].strip().strip('`')+' '+row[2].strip() for row in rows if not current or number(row[0].strip().strip('`'))>number(current))
            except (KeyError,ValueError,OSError,RuntimeError,AttributeError,TypeError) as e:
                protected=True
                summary.insert(0,'已阻止更新：'+str(e)[:120])
        report=dict(currentVersion=current,latestVersion=latest,revision=rev,installed=base,count=len(changes),changedRevision=base!=rev,protected=protected,summary=summary,localOnly=len(extra))
        return report,(incoming if dev else changes),after
    def copy_git(self,report,changes,after,activate):
        rev=report['revision'];src=self.root
        with tempfile.TemporaryDirectory(dir=self.state) as tmp:
            backup=Path(tmp)/'before';touched=[];activation_started=False
            archive=Path(tmp)/'release.tar'
            git(src,'archive','--format=tar','--output='+str(archive),rev)
            with tarfile.open(archive) as t:
                validator=Path(__file__).resolve().parents[1]/'deploy/installer/install.py'
                import runpy
                runpy.run_path(str(validator))['assert_blank_application_archive'](t)
                try:
                    for p in sorted(changes,key=lambda p:(p in after,-p.count('/') if p not in after else p.count('/'),p)):
                        target=src/p;current=local(src,p);bak=backup/p
                        was_dir=current==('directory',0)
                        if was_dir:
                            if any(not x.is_dir() or x.is_symlink() for x in target.rglob('*')):raise ValueError('同名目录含本机独有文件，已保留原内容')
                            for x in sorted(target.rglob('*'),key=lambda x:-len(x.parts)):x.rmdir()
                            target.rmdir()
                        elif current is not None:bak.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(target,bak)
                        touched.append((p,was_dir))
                        if p not in after:target.unlink(missing_ok=True);continue
                        content=t.extractfile(p).read()
                        if blob(content)!=after[p][0]:raise ValueError('仓库内容未通过校验')
                        target.parent.mkdir(parents=True,exist_ok=True)
                        with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:f.write(content);out=Path(f.name)
                        out.chmod(0o755 if after[p][1] else 0o644);os.replace(out,target)
                    activation_started=True;activate(src,changes)
                    if git(src,'config','--bool','chives.development',allow=True)=='true':
                        head=git(src,'rev-parse','HEAD')
                        if head!=rev:
                            if git(src,'merge-base',head,rev,allow=True)!=head:raise RuntimeError('开发分支不再可快进')
                            # Advance the checkout without staging unrelated work or creating a commit.
                            index=Path(git(src,'rev-parse','--absolute-git-dir'))/'index';old_index=index.read_bytes()
                            git(src,'read-tree','-i','-m',head,rev)
                            try:git(src,'update-ref','-m','Chives update main','HEAD',rev,head)
                            except BaseException:index.write_bytes(old_index);raise
                    atomic(self.state/'applied.json',{'revision':rev})
                except BaseException:
                    for p,was_dir in reversed(touched):
                        bak=backup/p;target=src/p
                        if target.is_dir():
                            for x in sorted(target.rglob('*'),key=lambda x:-len(x.parts)):x.rmdir()
                            target.rmdir()
                        elif target.is_file():target.unlink()
                        if was_dir:target.mkdir(parents=True,exist_ok=True)
                        elif bak.is_file():target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(bak,target)
                    if activation_started and activate is git_build:
                        try:activate(src,changes)
                        except Exception as old:raise RuntimeError('已恢复原源码，旧版服务状态需复核，请查看更新日志') from old
                    raise
    def install_archive(self,report):
        # Build a complete release first. The installer activates it with rollback on health-check failure.
        import importlib.util,inspect
        with tempfile.TemporaryDirectory(dir=self.state) as temp:
            tar=Path(temp)/'main.tgz';shutil.copyfile(self.cached_bundle(report['revision']),tar)
            with tarfile.open(tar) as verified:
                prefix='chives-'+report['revision']
                if tree_hash(inspect_bundle(verified,prefix,True))!=self.expected_tree:raise ValueError('待安装源码校验失败')
                # Prefer the verified target's own setup logic, which understands its dependencies.
                setup=Path(temp)/'bootstrap';setup.mkdir()
                for name in ('source.py','install.py'):
                    entry=prefix+'/deploy/installer/'+name
                    try:payload=verified.extractfile(entry)
                    except KeyError:break
                    (setup/name).write_bytes(payload.read())
            source=setup/'source.py' if all((setup/n).is_file() for n in ('source.py','install.py')) else self.root/'deploy/installer/source.py'
            def module(path):
                spec=importlib.util.spec_from_file_location('chives_upgrade_installer',path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
            installer=module(source)
            if 'expected' not in inspect.signature(installer.install).parameters:
                sys.modules.pop('install',None);installer=module(self.root/'deploy/installer/source.py')
            platform=next((p for p in installer.NODE_HASHES if self.root.name.endswith('-'+p)),None)
            if not platform:raise ValueError('无法识别安装平台')
            installer.install(self.home,tar,platform,expected=report['revision'],rebuild=True)
            ready=(self.home/'ready').read_text().strip()
            if Path(ready).name!=ready or not ready.startswith('main-'+report['revision'][:16]+'-') or not (self.home/'releases'/ready/'.installed').is_file():
                raise RuntimeError('新版本尚未完成激活')
            if self.root==self.home/'releases'/ready:raise RuntimeError('工作台仍在使用原安装目录')

    def apply(self,activate):
        report,changes,after=self.diff(True)
        if report['protected'] or not changes and not report['changedRevision']:return report
        if self.checkout:self.copy_git(report,changes,after,activate)
        else:self.install_archive(report)
        return {**report,'applied':True}
def git_build(root,changes):
    if not changes:return
    if any(p.endswith(('package.json','pnpm-lock.yaml','pnpm-workspace.yaml')) for p in changes):
        subprocess.run(['pnpm','install','--frozen-lockfile'],cwd=root,check=True)
    if any(p.endswith('pyproject.toml') for p in changes):
        python=root/('.venv/Scripts/python.exe' if os.name=='nt' else '.venv/bin/python')
        projects=sorted((root/'packages').glob('*/pyproject.toml'))
        subprocess.run([str(python),'-m','pip','install',*[arg for p in projects for arg in ('-e',str(p.parent))]],cwd=root,check=True)
    subprocess.run(['pnpm','-r','--if-present','run','build'],cwd=root,check=True)
    if sys.platform=='darwin' and subprocess.run(['launchctl','print',f'gui/{os.getuid()}/local.chives.workbench'],capture_output=True).returncode==0:
        subprocess.run(['launchctl','kill','SIGTERM',f'gui/{os.getuid()}/local.chives.workbench'],check=True)
    elif os.name!='nt':subprocess.run(['bash',str(root/'scripts/chives.sh'),'restart','--engines'],cwd=root,check=True)
    else:raise RuntimeError('Windows 请使用官方安装向导生成的工作台')
    for _ in range(60):
        try:
            direct=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with direct.open('http://127.0.0.1:8880/api/health',timeout=2) as r:ok=json.load(r).get('ok') is True
            with direct.open('http://127.0.0.1:8888/',timeout=4) as r:page=r.read(65536)
            if ok and b'id="root"' in page:return
        except OSError:pass
        time.sleep(1)
    raise RuntimeError('新版工作台未通过启动验证')
@contextlib.contextmanager
def lock(path):
    with path.open('a+b') as f:
        if os.name=='nt':
            import msvcrt
            f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield
def main(root,action):
    repo=Repository(root);job=repo.state/'job.json'
    if action=='check':
        report=repo.diff()[0];report['job']=load(job,{});return report
    if action=='job':return load(job,{})
    if action!='apply':raise ValueError('未知操作')
    if os.name=='nt':
        # The Windows worker runs outside the old service's process tree.
        log=(repo.state/'last-install.log').open('a',encoding='utf8',buffering=1)
        sys.stdout=sys.stderr=log
    with lock(repo.state/'install.lock'):
        atomic(job,dict(state='installing',pid=os.getpid(),started=time.time()))
        try:
            report=repo.apply(git_build)
            state='protected' if report['protected'] else 'done' if report.get('applied') else 'current'
            result=dict(state=state,pid=os.getpid(),revision=report['revision'],finished=time.time());atomic(job,result);return result
        except BaseException as e:
            atomic(job,dict(state='error',pid=os.getpid(),message=str(e)[:240],finished=time.time()));raise
if __name__=='__main__':
    try:print(json.dumps(main(Path(sys.argv[1]),sys.argv[2]),ensure_ascii=False))
    except Exception as exc:print(str(exc)[:240],file=sys.stderr);sys.exit(1)
