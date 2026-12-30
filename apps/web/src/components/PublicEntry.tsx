import {useEffect,useState} from 'react';
import {appPath} from '../appPath';
import './PublicEntry.css';
type Server={id:string;ip:string;port:number;user:string;pin:string;suffix:string;url:string;state:string;detail:string;verified:string|null};
type Data={servers:Server[]};
const invalidServer='信息错误，请核对服务器地址、端口、账号、密码等信息后重试';
const names:Record<string,string>={added:'已添加',creating:'创建中',ready:'已创建',offline:'连接中断',error:'创建失败'};
async function api<T>(action?:Record<string,unknown>,signal?:AbortSignal){
 const res=await fetch(appPath('/api/public-access'),{method:action?'POST':'GET',cache:'no-store',...(signal?{signal}:{}),
 headers:{'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'},...(action?{body:JSON.stringify(action)}:{})});
 const b=await res.json().catch(()=>null);
 if(!res.ok||!b)throw Error(b?.error?.message??'暂时无法连接本机服务，请重试。');
 return b as T;
}
export function PublicEntry(){
 const [data,setData]=useState<Data>(),[ip,host]=useState(''),[port,setPort]=useState('22'),[user,account]=useState(''),[pwd,secret]=useState('');
 const [pin,setPin]=useState(''),[confirmed,trust]=useState(false),[id,select]=useState(''),[path,mount]=useState('chives'),[access,setAccess]=useState('');
 const [busy,wait]=useState(''),[msg,say]=useState(''),[adding,show]=useState(false);
 const [editing,setEditing]=useState(''),[failedTest,setFailedTest]=useState(false);
 const [loadError,setLoadError]=useState('');
 const [authorizeRepair,setAuthorizeRepair]=useState(false),[sshPassword,setSshPassword]=useState('');
 useEffect(()=>{setAuthorizeRepair(false);setSshPassword('');},[id]);
 const local=appPath('/')==='/';
 useEffect(()=>{if(!local)return;let alive=true;const read=()=>api<Data>().then(d=>{if(alive){setData(d);setLoadError('');}}).catch(e=>{if(alive)setLoadError(e.message);});
 void read();const timer=setInterval(read,3500);return ()=>{alive=false;clearInterval(timer);};},[local]);
 const current=data?.servers.find(s=>s.id===id)??data?.servers[0];
 useEffect(()=>{if(current&&!adding)mount(current.suffix);},[current?.id,current?.suffix,adding]);
 function dirty(){setFailedTest(false);setPin('');trust(false);say('');}
 const openForm=adding||!current;
 const addr=openForm?ip:current?.ip;
 const preview=addr&&/^[a-z0-9][a-z0-9_-]{0,62}$/.test(path)?'https://'+addr+'/'+path:'';
 async function testConnection(){
  wait('test');
  say('');
  try {
   const target={ip:ip.trim(),port:Number(port),user:user.trim()};
   const saved=data?.servers.find(server=>server.ip===target.ip&&server.port===target.port&&server.user===target.user);
   const trustedPin=saved?.pin||(confirmed?pin:'');
   if(!trustedPin){
    const result=await api<{pin:string}>({action:'fingerprint',...target},AbortSignal.timeout(18000));
    setPin(result.pin);
    say('请核对 SSH 主机指纹，勾选确认后再次点击「测试」。');
    return;
   }
   const result=await api<{ok:boolean}>({action:'test',...target,password:pwd,pin:trustedPin},AbortSignal.timeout(110000));
   if(result.ok!==true)throw Error('SSH 登录验证失败');
   setPin(trustedPin);
   trust(true);
   setFailedTest(false);
   say('可以成功连通');
  } catch {
   setFailedTest(true);
   say('无法连通');
  } finally {
   wait('');
  }
 }
 async function act(kind:'add'|'save'|'delete'){
  wait(kind);say('');
  try{
   if(kind==='delete'){
    setData(await api<Data>({action:'delete',id:current?.id}));
    select('');host('');setPort('22');account('');secret('');mount('chives');dirty();
    say('已删除服务器');
   }else if(kind==='add'){
    if(failedTest){say(invalidServer);return;}

    const target={ip:ip.trim(),port:Number(port),user:user.trim()};
    if(!pin){const v=await api<{pin:string}>({action:'fingerprint',...target});setPin(v.pin);say('请与云控制台的 SSH 主机指纹核对，确认后继续。');return;}
    if(!confirmed){say('请先核对并确认主机指纹。');return;}
    const v=await api<Data&{id:string}>({action:editing?'edit':'add',id:editing||undefined,...target,password:pwd,pin,suffix:path});setData(v);select(v.id);secret('');show(false);setEditing('');say(editing?'已保存服务器':'已添加，专用密钥免密验证通过。');
   }else{setData(await api<Data>({action:'save',id:current?.id,suffix:path,accessPassword:access,authorizeRepair,sshPassword:authorizeRepair?sshPassword:undefined}));setAccess('');setSshPassword('');}
  }catch(e){say(kind==='add'?invalidServer:e instanceof Error?e.message:'操作失败，请重试。');}finally{if(kind==='save')setSshPassword('');wait('');}
 }
 if(!local)return <p>请在运行 Chives 的电脑上打开本机工作台管理服务器与访问密码。</p>;
 return <div className="public-entry">
 <p>私人入口随当前工作台运行，退出或休眠后将无法访问。公网来访者须先登录。请在本机管理 Agent、官方市场和备份。此入口与官方市场同步无关。</p>
 <div className="pe-servers">{data?.servers.map(s=><button type="button" key={s.id} aria-pressed={!openForm&&current?.id===s.id} onClick={()=>{select(s.id);mount(s.suffix);setAccess('');say('');show(false);setEditing('');}} disabled={!!busy}>{s.ip}<small>{s.user} · SSH {s.port}</small></button>)}
 <button type="button" disabled={!!busy} onClick={()=>{show(true);setEditing('');host('');setPort('22');account('');secret('');setAccess('');mount('chives');dirty();}}>＋ 添加私人服务器</button></div>
 {!openForm&&current&&<div className="desk-actions">
 <button type="button" disabled={!!busy||current.state==='creating'} onClick={()=>{setEditing(current.id);host(current.ip);setPort(String(current.port));account(current.user);secret('');setAccess('');dirty();show(true);}}>编辑服务器</button>
 <button type="button" disabled={!!busy||current.state==='creating'} onClick={()=>{if(window.confirm('删除这台服务器并停止本机的公网连接？'))void act('delete');}}>删除服务器</button>
 </div>}
 {openForm&&<fieldset disabled={!!busy}><legend>{editing?'编辑服务器':'添加私人服务器'}</legend><div className="pe-grid">
 <label>服务器 IP<input value={ip} onChange={e=>{host(e.target.value);dirty();}}/></label>
 <label>SSH 端口<input type="number" min="1" max="65535" value={port} onChange={e=>{setPort(e.target.value);dirty();}}/></label>
 <label>SSH 账号<input autoComplete="off" value={user} onChange={e=>{account(e.target.value);dirty();}}/></label>
 <label>SSH 密码<input autoComplete="new-password" type="password" value={pwd} placeholder="已加载系统 SSH 密钥时可留空" onChange={e=>{secret(e.target.value);setFailedTest(false);say('');}}/></label></div>
 <p>使用自己的 Linux 服务器，账号需要 root 或 sudo 管理权限。专用密钥只用于此入口，SSH 密码不保存。</p>
 {pin&&<div><code>{pin}</code><label className="pe-confirm"><input type="checkbox" checked={confirmed} onChange={e=>trust(e.target.checked)}/>已核对服务器 SSH 指纹</label></div>}
 <div className="desk-actions"><button disabled={!ip||!port||!user} onClick={()=>void testConnection()}>{busy==='test'?'测试中…':'测试'}</button><button disabled={!ip||!port||!user} onClick={()=>void act('add')}>{busy==='add'?'保存中…':editing?'保存服务器':'添加'}</button>{adding&&current&&<button onClick={()=>{show(false);setEditing('');secret('');dirty();}}>取消</button>}</div><p className="pe-feedback" role="status">{busy==='test'?'正在测试连接…':msg}</p></fieldset>}
 <fieldset disabled={!!busy||(!openForm&&current?.state==='creating')}><legend>映射网址与访问密码</legend><label>映射网址后缀<input value={path} maxLength={63} onChange={e=>mount(e.target.value)} placeholder="chives"/></label>
 <p>网址预览&#x3000;<output>{preview||'输入 IP 和有效后缀后显示'}</output></p>
 <label>公网访问密码<input type="password" value={access} autoComplete="new-password" placeholder={current?.verified&&!openForm?'留空沿用原密码，输入新密码即可修改':'设置至少 8 个字符的访问密码'} onChange={e=>setAccess(e.target.value)}/></label>
 {!openForm&&<div>
 <label className="pe-confirm"><input type="checkbox" checked={authorizeRepair} onChange={e=>{setAuthorizeRepair(e.target.checked);if(!e.target.checked)setSshPassword('');}}/>授权自动修复此入口的 SSH 回环白名单</label>
 {authorizeRepair&&<label>服务器管理员 SSH 密码<input type="password" autoComplete="new-password" value={sshPassword} onChange={e=>setSshPassword(e.target.value)} placeholder="已加载管理员 SSH 密钥时可留空"/></label>}
 </div>}
 <button type="button" className="desk-primary" disabled={openForm||!current||!preview||(!current.verified&&access.trim().length<8)} onClick={()=>void act('save')}>保存并创建公网入口</button></fieldset>
 {!openForm&&current&&<div className="pe-state" role="status"><strong>{names[current.state]??current.state}</strong><p>{current.detail}</p>{current.verified&&<a href={current.url} target="_blank" rel="noopener noreferrer">{current.url} ↗</a>}</div>}
 {!openForm&&msg&&<p role="status">{msg}</p>}
 {loadError&&<p role="alert">{loadError}</p>}</div>;
}
