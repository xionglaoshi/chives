import {useState} from 'react';
import {desk} from './deskApi';

type Profile={owner:string;nickname:string;revision:number;official:boolean};
export function HubProfile({onSaved}:{onSaved?:()=>void}){
 const [ended,setEnded]=useState('');
 const [profile,setProfile]=useState<Profile>(),[name,setName]=useState('');
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 async function load(save=false){
  if(busy)return;
  setBusy(true);setMessage('');
  try{
   const next=save&&profile?await desk<Profile>('hub-profile','POST',
    {owner:profile.owner,revision:profile.revision,nickname:name.trim()}):await desk<Profile>('hub-profile');
   setProfile(next);setName(next.nickname);
   if(save)onSaved?.();
   if(save)setMessage(next.nickname?'已保存公开昵称':'已清除公开昵称');
  }catch{setMessage(save?'未确认保存。请检查昵称，或重新读取其他设备的修改。':'读取失败，请重试。');}
  finally{setBusy(false);}
 }
 if(ended)return <p role="status">{ended}</p>;
 return <details className="hub-card" onToggle={e=>{if(e.currentTarget.open&&!profile)void load();}}>
  <summary>市场账号</summary>
  {profile&&<><p>公开 ID · @{profile.owner}</p>
   {!profile.official&&<>
    <p>昵称会公开显示在作品卡片上，支持搜索。留空可清除。不会修改本机资料或作品 ID。</p>
    <label>公开昵称 <input disabled={busy} maxLength={24} value={name} onChange={e=>setName(e.target.value)}/></label>
    <small>最多 24 字，可用汉字、英文字母、数字、空格、短横线和下划线。不可使用官方或管理员名称。</small>
    <button disabled={busy||name.trim()===profile.nickname} onClick={()=>void load(true)}>保存昵称</button>
   </>}
   <HubClosure key={profile.owner} owner={profile.owner} official={profile.official} onEnd={setEnded}/>
  </>}
  <button disabled={busy} onClick={()=>void load()}>重新读取账号资料</button>
  {message&&<p role="status">{message}</p>}
 </details>;
}

type Scope={challenge:string;bots:number;versions:number;releases:number;days:number};
function HubClosure({owner,official,onEnd}:{owner:string;official:boolean;onEnd:(message:string)=>void}){
 const [scope,setScope]=useState<Scope>(),[confirmation,setConfirmation]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const expected='注销 '+owner;
 function reset(){setScope(undefined);setConfirmation('');setError('');}
 async function act(action:'preview'|'close'|'logout'){
  if(busy||action==='close'&&(!scope||confirmation!==expected))return;
  setBusy(true);setError('');
  try{
   if(action==='preview')setScope(await desk<Scope>('hub-closure','POST',{action,owner}));
   else if(action==='logout'){
    await desk('hub-closure','POST',{action,owner});
    onEnd('本机已退出市场。重启 Chives 重新登录。');
   }else{
    await desk('hub-closure','POST',{action,owner,challenge:scope!.challenge,confirmation});
    onEnd('市场账号已注销，全部设备已退出。本机数据保留。');
   }
  }catch{
   reset();setError(action==='preview'?'无法预览，请退出市场并重新登录后在 10 分钟内操作。':'未确认操作结果，请重新核对账号状态。');
  }finally{setBusy(false);}
 }
 return <>
  <button disabled={busy} onClick={()=>void act('logout')}>退出本机市场登录</button>
  {!official&&<details onToggle={e=>{if(!e.currentTarget.open)reset();}}>
   <summary>注销市场账号</summary>
   <p>永久删除服务器上的策略内容、模拟账本和昵称，撤下所有作品并退出全部设备。公开 ID 不再分配，保留审计和发行引用。不会删除本机文件或他人已克隆的副本。</p>
   <p>此工作台绑定原账号，注销后不能换号重新登录。请先备份本机数据。操作不可撤销。</p>
   {!scope?<button disabled={busy} onClick={()=>void act('preview')}>查看注销范围</button>:<>
    <p>涉及 {scope.bots} 个 Bot、{scope.versions} 个版本、{scope.releases} 个在架发行和 {scope.days} 条结算记录。</p>
    <label>请在 3 分钟内输入「{expected}」<input value={confirmation} disabled={busy} autoComplete="off" onChange={e=>setConfirmation(e.target.value)}/></label>
    <button disabled={busy} onClick={reset}>取消</button>
    <button disabled={busy||confirmation!==expected} onClick={()=>void act('close')}>确认永久注销</button>
   </>}
  </details>}
  {error&&<p role="alert">{error}</p>}
 </>;
}
