import ssh2,{type Client,type ConnectConfig} from 'ssh2';
import {createHmac,createHash,randomBytes,randomInt,scryptSync} from 'node:crypto';
import {connect as tcp,isIPv4} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import type {Server} from 'node:http';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {AppError} from '../errors.js';
const exec=promisify(execFile);
type Password={salt:string;digest:string};
type Address={ip:string;port:number;user:string};
type Previous={suffix:string;password:Password;verified:string;configured?:boolean};
type RecordData=Address&{fallback?:Previous;id:string;pin:string;remotePort:number;suffix:string;password?:Password;configured?:boolean;provisioning?:boolean;verified?:string};
type Gateway=Server & {probeCookie:()=>string};
type Live={gateway:Gateway;client:Client;proof:string;active:boolean;checkedAt:number;checking?:boolean};
type Status={state:'added'|'creating'|'ready'|'offline'|'error';detail:string};
const typeError=(msg:string)=>new AppError(400,'public_entry',msg);
const string=(v:unknown)=>typeof v==='string'?v:'';
function address(r:Record<string,unknown>):Address{
 const ip=string(r.ip).trim(),port=Number(r.port),user=string(r.user).trim();
 if(!isIPv4(ip)||/^(0|127|10|224|255)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip)||Number(ip.split('.')[0])>=224)throw typeError('请输入服务器的公网 IPv4 地址。');
 if(!Number.isInteger(port)||port<1||port>65535||!/^([A-Za-z_][A-Za-z0-9_-]{0,30})$/.test(user))throw typeError('请检查 SSH 端口和账号。');
 return {ip,port,user};
}
function password(raw:unknown){const p=string(raw);if(p.trim().length<8||p.length>256)throw typeError('公网访问密码须为 8 至 256 个字符。');return p;}
function hash(p:string):Password{const salt=randomBytes(16);return {salt:salt.toString('hex'),digest:scryptSync(p,salt,32).toString('hex')};}
function write(file:string,value:unknown,raw=false){
 mkdirSync(dirname(file),{mode:0o700,recursive:true});const tmp=file+'.'+randomBytes(8).toString('hex');
 writeFileSync(tmp,raw?String(value):JSON.stringify(value),{mode:0o600,flag:'wx'});renameSync(tmp,file);
}
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const suffix=(v:unknown)=>{if(typeof v!=='string'||!(/^[a-z0-9][a-z0-9_-]{0,62}$/).test(v))throw typeError('后缀使用 1 至 63 个小写字母、数字、短横线或下划线。');return v;};
const site=(r:Pick<RecordData,'ip'|'suffix'>)=>'https://'+r.ip+'/'+r.suffix;
function ssh(a:Address,pin:string,auth:Partial<ConnectConfig>,detect?:(fingerprint:string)=>void):Promise<Client>{
 return new Promise((ok,no)=>{const c=new ssh2.Client();c.on('error',no).once('ready',()=>ok(c));
 c.connect({...auth,host:a.ip,port:a.port,username:a.user,readyTimeout:14000,keepaliveInterval:12000,keepaliveCountMax:3,
 hostVerifier:(key:Buffer)=>{const fingerprint='SHA256:'+createHash('sha256').update(key).digest('base64').replace(/=+$/,'');
 detect?.(fingerprint);return !!pin&&pin===fingerprint;}});});
}
function command(c:Client,cmd:string,input:string|Buffer,timeout=35000):Promise<string>{
 return new Promise((ok,no)=>{c.exec(cmd,(err,ch)=>{if(err)return no(err);let out='',error='';
 const timer=setTimeout(()=>{ch.close();no(Error('服务器操作超时'));},timeout);
 ch.on('data',(b:Buffer)=>{if(out.length<4000)out+=String(b);});ch.stderr.on('data',(b:Buffer)=>{if(error.length<600)error+=String(b);});
 ch.on('error',(e:Error)=>{clearTimeout(timer);no(e);});ch.on('close',(code:number)=>{clearTimeout(timer);if(code===0)ok(out.trim());else no(Error(error.trim().slice(0,300)||'服务器未完成操作'));});ch.end(input);});});
}
class ForwardingDenied extends Error {}
function safeError(e:unknown){return e instanceof Error?e.message.slice(0,330):'操作失败';}
const bootstrap='python3 -c \'import json,sys;d=json.load(sys.stdin);s=d.pop("source");d.update(connection=sys.argv[1]) if len(sys.argv)>1 else None;exec(compile(s,"chives-enroll","exec"),dict(__name__="__main__",CHIVES_SOURCE=s,CHIVES_ENROLL=d))\'';
export class PublicEntries{
 private file:string;private records:RecordData[];private status=new Map<string,Status>();private live=new Map<string,Live>();private busy=new Set<string>();private enrolling=new Set<string>();private stopped=false;
 private timer?:ReturnType<typeof setInterval>;
 constructor(private repo:string,private dir:string,private options:{boot?:()=>Promise<void>;upstreamPort?:number;adminAuth?:Partial<ConnectConfig>}={}){
  this.file=join(dir,'entries.json');this.records=existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):[];
 }
 private persist(){write(this.file,this.records);}
 private async boot(){if(this.options.boot)return this.options.boot();const py=join(this.repo,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
  await exec(py,[join(this.repo,'scripts/private-entry-boot.py'),'install','--repo',this.repo,'--home',dirname(dirname(this.dir))],{timeout:120000}).catch(()=>{throw Error('后台开机服务未安装。请允许系统授权，再点击保存重试。');});}
 private privateKey(id:string){return readFileSync(join(this.dir,id+'.key'),'utf8');}
 view(){return {servers:this.records.map(r=>({id:r.id,ip:r.ip,port:r.port,user:r.user,pin:r.pin,suffix:r.suffix,url:site(r),verified:r.verified??null,
  ...this.status.get(r.id)??{state:r.password?'offline':'added',detail:r.password?'等待连接':'已添加服务器'}}))};}
 async action(b:Record<string,unknown>){
  const action=string(b.action);
  const existing=this.records.find(record=>record.id===b.id);
  if(action==='delete'){
   if(!existing)throw typeError('未找到服务器。');
   if(this.busy.has(existing.id)||this.enrolling.has(existing.id))throw typeError('请等待当前操作完成。');
   this.replaceRecords(this.records.filter(record=>record!==existing));
   this.retire(existing.id);
   return this.view();
  }
  if(['fingerprint','test','add','edit'].includes(action)){
   const a=address(b),pin=string(b.pin),saved=this.records.find(r=>r.ip===a.ip&&r.port===a.port&&r.user===a.user);
   if(action==='fingerprint'){let seen='';await ssh(a,'',{},v=>{seen=v;}).then(c=>c.end()).catch(()=>{});
    if(!seen)throw typeError('无法取得 SSH 主机指纹，请检查 IP、端口和服务器防火墙。');
    if(saved&&saved.pin!==seen)throw typeError('SSH 主机指纹已改变，已停止连接。');return {pin:seen};}
   if(!/^SHA256:[\w+/]{43}$/.test(pin)||(saved&&saved.pin!==pin))throw typeError('请先核对服务器的 SSH 主机指纹。');
   if(action==='edit'&&(!existing||this.busy.has(existing.id)||this.enrolling.has(existing.id)))throw typeError('服务器不存在或正在操作。');
   if((action==='add'||action==='edit')&&saved&&saved!==existing)throw typeError('此服务器已经添加。');
   const addrKey=a.user+'@'+a.ip+':'+a.port;
   if(action!=='test'){if(this.enrolling.has(addrKey))throw typeError('服务器正在添加中');this.enrolling.add(addrKey);if(existing)this.enrolling.add(existing.id);}
   let admin:Client|undefined;try{admin=await ssh(a,pin,b.password?{password:string(b.password)}:(this.options.adminAuth??(process.env.SSH_AUTH_SOCK?{agent:process.env.SSH_AUTH_SOCK}:{})))
    .catch(()=>{throw typeError('SSH 身份验证失败，请核对账号、密码和主机指纹。');});
   if(action==='test'){await command(admin,'true','');return {ok:true};}
    const check=existing&&existing.ip===a.ip?await ssh(a,pin,{privateKey:this.privateKey(existing.id)}).catch(()=>undefined):undefined;
    if(existing&&check){
     try{
      if(JSON.parse(await command(check,'chives-entry','{"action":"test"}\n')).id!==existing.id)throw Error('免密校验失败');
     }finally{check.end();}
     this.replaceRecords(this.records.map(record=>record===existing?{...record,...a,pin}:record));
     this.disconnect(existing.id);this.tick();
     return {...this.view(),id:existing.id};
    }
    const id=randomBytes(8).toString('hex'),remotePort=randomInt(20000,61000),pair=ssh2.utils.generateKeyPairSync('ed25519');
    const record:RecordData={...a,id,pin,remotePort,suffix:suffix(b.suffix??'chives')};
    const req={id,ip:a.ip,user:a.user,port:remotePort,key:pair.public.split(/\s+/).slice(0,2).join(' '),source:readFileSync(join(this.repo,'scripts/private-entry-host.py'),'utf8')};
    let prefix='',input=JSON.stringify(req);
    if(a.user!=='root'){
     const nonInteractive=await command(admin,'sudo -n true','').then(()=>true,()=>false);
     if(nonInteractive)prefix='sudo -n ';
     else{const sudoPassword=string(b.password);if(!sudoPassword||/[\r\n]/.test(sudoPassword))throw typeError('服务器需要 sudo 授权，请使用有管理权限的账号并填写 SSH 密码。');
      prefix="sudo -k -S -p '' ";input=sudoPassword+'\n'+input;}
    }
    const enrollment=JSON.parse(await command(admin,prefix+bootstrap,input));
    if(enrollment.id!==id||!Number.isInteger(enrollment.port)||enrollment.port<20000||enrollment.port>60999)
     throw Error('服务器未返回有效转发端口');
    record.remotePort=enrollment.port;
    const enrolled=await ssh(a,pin,{privateKey:pair.private});try{if(JSON.parse(await command(enrolled,'chives-entry','{"action":"test"}\n')).id!==id)throw Error('免密校验失败');}finally{enrolled.end();}
    write(join(this.dir,id+'.key'),pair.private,true);this.replaceRecords(existing?this.records.map(item=>item===existing?record:item):[...this.records,record]);if(existing)this.retire(existing.id);return {...this.view(),id};
   }catch(e){throw typeError(safeError(e));}finally{admin?.end();if(action!=='test'){this.enrolling.delete(addrKey);if(existing)this.enrolling.delete(existing.id);}}
  }
  const r=this.records.find(x=>x.id===b.id);if(!r)throw typeError('未找到服务器。');
  if(action!=='save')throw typeError('未知的入口操作。');
  if(this.busy.has(r.id)||this.enrolling.has(r.id))throw typeError('入口正在创建中。');
  const part=suffix(b.suffix),p=b.accessPassword?password(b.accessPassword):undefined;
  if(!p&&!r.password)throw typeError('创建公网入口前必须设置访问密码。');
  const previous=r.verified&&r.password?{...r}:undefined;if(r.verified&&r.password)r.fallback={suffix:r.suffix,password:r.password,verified:r.verified,configured:r.configured===true};this.disconnect(r.id);if(!previous||previous.suffix!==part)delete r.configured;delete r.provisioning;r.suffix=part;if(p)r.password=hash(p);delete r.verified;this.persist();
  const repair=b.authorizeRepair===true?()=>this.repairForwarding(r,string(b.sshPassword)):undefined;
  await this.launch(r,true,p,previous,repair);
  const result=this.status.get(r.id);
  if(result?.state!=='ready'||result.detail.startsWith('修改失败'))throw typeError(result?.detail??'公网入口创建未完成。');
  return this.view();
 }
 private replaceRecords(records:RecordData[]){write(this.file,records);this.records=records;}
 private retire(id:string){
  this.disconnect(id);
  this.status.delete(id);
  try{unlinkSync(join(this.dir,id+'.key'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')console.warn('无法删除已停用的公网入口本机密钥');}
 }
 private disconnect(id:string){const live=this.live.get(id);if(live){live.active=false;this.live.delete(id);live.client.end();live.gateway.closeAllConnections();live.gateway.close();}}
 private async repairForwarding(r:RecordData,password:string){
  const auth=password?{password}:this.options.adminAuth??(process.env.SSH_AUTH_SOCK?{agent:process.env.SSH_AUTH_SOCK}:{});
  const admin=await ssh(r,r.pin,auth).catch(()=>{throw Error('服务器管理员登录未通过，请核对授权密码后重试。');});
  try{
   let prefix='';
   const request=JSON.stringify({action:'repair-forwarding',id:r.id,source:readFileSync(join(this.repo,'scripts/private-entry-host.py'),'utf8')});
   let input=request;
   if(r.user!=='root'){
    const sudo=await command(admin,'sudo -n true','').then(()=>true,()=>false);
    if(sudo)prefix='sudo -n ';
    else{
     if(!password||/[\r\n]/.test(password))throw Error('服务器需要 sudo 授权，请填写管理员密码后重试。');
     prefix="sudo -k -S -p '' ";
     input=password+'\n'+request;
    }
   }
   await command(admin,prefix+bootstrap+' "$SSH_CONNECTION"',input);
  }finally{admin.end();}
 }
 private launch(r:RecordData,configure:boolean,p?:string,previous?:RecordData,repair?:()=>Promise<void>){
  if(this.stopped||this.busy.has(r.id)||!r.password)return;
  this.busy.add(r.id);this.status.set(r.id,{state:'creating',detail:configure?'正在配置 HTTPS、开机服务和连接':'正在恢复连接'});
  const run=()=>this.run(r,configure,p,previous?.configured===true,previous?.configured===true&&r.suffix===previous.suffix);
  return run().catch(async error=>{
   if(!repair||!(error instanceof ForwardingDenied))throw error;
   this.status.set(r.id,{state:'creating',detail:'正在检查并修复服务器的 SSH 回环转发授权'});
   await repair();
   await run();
  }).catch(async e=>{this.disconnect(r.id);
   if(previous&&!this.stopped){
    const reason=safeError(e);delete r.provisioning;delete r.fallback;Object.assign(r,previous);this.persist();
    try{await this.run(r,true,undefined,true,false);this.status.set(r.id,{state:'ready',detail:'修改失败，已恢复原入口。'+reason});return;}
    catch{this.disconnect(r.id);}
   }
   this.status.set(r.id,{state:configure?'error':'offline',detail:safeError(e)});}).finally(()=>this.busy.delete(r.id));
 }
 private async component(c:Client){
  const info=JSON.parse(await command(c,'chives-entry','{"action":"test"}\n'));
  if(info.shared||info.component)return;
  const hashes:Record<string,string>={amd64:'0e85544340290a16ce4bfb76fe7d65e9de1bf3a6e67f5ccfff30b30d27ea4c73e078077b7bf3e58ae60b6b12e44327705287059c775bca5782e8ee85ea7edd75',arm64:'9e5e76d7888542924de2c25353ae87c5f77e2a22c5b1198633cae13688922282e05383d142599205c88d8d80eee5e967d291214d7abce4835329a191b20dd6e0'};
  const arch=String(info.arch);if(!Object.hasOwn(hashes,arch))throw Error('服务器处理器尚不支持');
  const cache=join(dirname(dirname(this.dir)),'runtime','public-components');mkdirSync(cache,{recursive:true,mode:0o700});
  const file=join(cache,'caddy-2.11.9-'+arch+'.tar.gz');
  let bytes=existsSync(file)?readFileSync(file):Buffer.alloc(0);
  if(createHash('sha512').update(bytes).digest('hex')!==hashes[arch]){
   const url='https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_'+arch+'.tar.gz';
   try{const args=['--silent','--show-error','--fail','--location','--proto','=https','--proto-redir','=https','--connect-timeout','8','--max-time','120'];
    if(process.env.CHIVES_GIT_PROXY)args.push('--proxy',process.env.CHIVES_GIT_PROXY);
    bytes=(await exec(process.platform==='win32'?'curl.exe':'curl',[...args,url],{encoding:'buffer',maxBuffer:100*1024*1024,timeout:125000})).stdout;
   }catch{return;} // The host can fetch the same pinned release directly.
   if(createHash('sha512').update(bytes).digest('hex')!==hashes[arch])throw Error('HTTPS 组件校验失败');
   writeFileSync(file,bytes,{mode:0o600});
  }
  await command(c,'chives-entry',Buffer.concat([Buffer.from(JSON.stringify({action:'component',bytes:bytes.length})+'\n'),bytes]),180000);
 }
 private async run(r:RecordData,configure:boolean,p?:string,bootInstalled=false,routeInstalled=false){
  const c=await ssh(r,r.pin,{privateKey:this.privateKey(r.id)});let g:Gateway|undefined;
  try{
   if(this.stopped)throw Error('工作台已关闭');
   const {createGateway}=await import(pathToFileURL(join(this.repo,'scripts/public-gateway.mjs')).href);
   const proof=randomBytes(32).toString('hex');g=await createGateway({root:this.repo,port:0,upstreamPort:this.options.upstreamPort??8888,mount:'/'+r.suffix,origin:'https://'+r.ip,credentials:r.password,proof}) as Gateway;
   const port=(g.address() as {port:number}).port;
   c.on('tcp connection',(info,accept,reject)=>{if(info.destIP!=='127.0.0.1'||info.destPort!==r.remotePort)return reject();
    const s=accept(),up=tcp(port,'127.0.0.1');s.on('error',()=>up.destroy());s.on('close',()=>up.destroy());up.on('error',()=>s.destroy());up.on('close',()=>s.destroy());s.pipe(up).pipe(s);});
   await new Promise<void>((ok,no)=>c.forwardIn('127.0.0.1',r.remotePort,error=>error?no(new ForwardingDenied('服务器拒绝 SSH 回环转发至 127.0.0.1:'+r.remotePort+'。请核对 sshd 的 PermitListen、AllowTcpForwarding 和端口占用。')):ok()));
   if(JSON.parse(await command(c,'chives-entry','{"action":"listener"}\n')).private!==true)throw Error('服务器未将转发端口限制在回环，请关闭 sshd 的 GatewayPorts 强制公开绑定后重试。');
   if(configure&&!routeInstalled){if(!bootInstalled)await this.boot();r.provisioning=true;this.persist();await this.component(c);await command(c,'chives-entry',JSON.stringify({action:'activate',suffix:r.suffix})+'\n',180000);r.configured=true;delete r.provisioning;this.persist();}
   const live={client:c,gateway:g,proof,active:true,checkedAt:Date.now()};this.live.set(r.id,live);
   c.once('close',()=>{if(this.live.get(r.id)===live){this.disconnect(r.id);this.status.set(r.id,{state:'offline',detail:'SSH 已断开，等待重连。'});}});
   let last='';for(let i=0;i<(configure?36:3);i++){
    if(this.stopped||!live.active)throw Error('连接已断开');
    try{await this.verify(r,live,p);if(!live.active)throw Error('连接已断开');r.verified=new Date().toISOString();delete r.fallback;this.persist();
     this.status.set(r.id,{state:'ready',detail:'已验证 HTTPS、访问密码及本机工作台'});return;
    }catch(e){last=safeError(e);if(i<(configure?35:2))await delay(3000);}
   }throw Error('公网验证未通过，请检查 443 入站、证书及本机工作台。'+last);
  }catch(e){c.end();if(g){g.closeAllConnections();g.close();}throw e;}
 }
 private async verify(r:RecordData,live:Live,p?:string){
  const url=site(r),nonce=randomBytes(24).toString('hex');
  const req=(path:string,init:RequestInit={})=>fetch(url+path,{...init,redirect:'manual',signal:AbortSignal.timeout(5000)});
  const check=await req('/entry/probe?nonce='+nonce);
  if(check.status!==200||await check.text()!==createHmac('sha256',live.proof).update(nonce).digest('hex'))throw Error('公网未连接到本机入口');
  const login=await req('/');if(login.status!==200||!(await login.text()).includes('name="password"'))throw Error('登录页异常');
  if((await req('/api/health')).status!==401)throw Error('匿名请求未被拦截');
  let cookie;if(p){const auth=await req('/login',{method:'POST',headers:{Origin:'https://'+r.ip,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:p})});
   cookie=auth.headers.get('set-cookie')?.split(';')[0];if(auth.status!==303||!cookie)throw Error('公网访问密码验证失败');
  }else cookie=live.gateway.probeCookie();
  const health=await req('/api/health',{headers:{Cookie:cookie}});if(health.status!==200||!(await health.json() as {ok?:boolean}).ok)throw Error('公网已连接，但工作台未就绪');
  const page=await req('/',{headers:{Cookie:cookie}});if(page.status!==200||!(await page.text()).includes('id="root"'))throw Error('工作台页面未就绪');
  await req('/logout',{method:'POST',headers:{Origin:'https://'+r.ip,Cookie:cookie}});
 }
 private tick(){for(const r of this.records){
  if(!r.password||this.busy.has(r.id)||this.enrolling.has(r.id))continue;const live=this.live.get(r.id);
  if(!live){if((r.verified||r.configured)&&this.status.get(r.id)?.state!=='error')void this.launch(r,false);continue;}
  if(live.checking||Date.now()-live.checkedAt<180000)continue;
  live.checking=true;live.checkedAt=Date.now();void this.verify(r,live).catch(e=>{
    if(this.live.get(r.id)===live){this.disconnect(r.id);this.status.set(r.id,{state:'offline',detail:safeError(e)});}
  }).finally(()=>{live.checking=false;});
 }}
 start(){this.stopped=false;for(const r of this.records){if(r.fallback){const previous={...r,...r.fallback};delete previous.fallback;this.launch(r,true,undefined,previous);}else if(r.provisioning)this.launch(r,true);}this.tick();this.timer=setInterval(()=>this.tick(),15000);this.timer.unref();}
 stop(){this.stopped=true;clearInterval(this.timer);for(const id of this.live.keys())this.disconnect(id);}
 trusted(token:unknown){return typeof token==='string'&&this.records.some(r=>r.password&&createHash('sha256').update('chives-public-proxy:').update(r.password.digest).digest('hex')===token);}
}
