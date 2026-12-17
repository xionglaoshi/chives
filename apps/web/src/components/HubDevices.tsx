import {useEffect,useState} from 'react';
import {desk} from './deskApi';

type Device={id:string;registered_at:string;expires_at:string;current:boolean};
type Sessions={owner:string;devices:Device[]};
const stamp=(date:string)=>new Date(date).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
export function HubDevices({onRevoked}:{onRevoked?:()=>void}){
 const [list,setList]=useState<Sessions>(),[pending,setPending]=useState(''),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[revision,refresh]=useState(0);
 useEffect(()=>{
  let active=true;
  void desk<Sessions>('hub-devices').then(s=>{if(active)setList(s);}).catch(()=>{if(active)setError('无法读取登录设备');});
  return ()=>{active=false;};
 },[revision]);
 async function revoke(device:string){
  if(busy||device!==pending)return;
  setBusy(true);setError('');
  try{
   await desk('hub-devices','POST',{device});
   onRevoked?.();
   setList(old=>old&&{...old,devices:old.devices.filter(x=>x.id!==device)});
  }catch{setError('撤销结果未确认，请刷新设备列表。');}
  finally{setPending('');setBusy(false);refresh(x=>x+1);}
 }
 return <details className="hub-card">
  <summary>登录设备{list?' · '+list.owner+' · '+list.devices.length+' 台':''}</summary>
  <p>时间为北京时间。运行中自动续期，每次登录最多保持 30 天。到期后 7 天内，同一账号在原设备重新验证可保留账本授权。撤销登录会同时停止该设备的账本同步，隐藏相关模拟业绩和用量。其他设备的授权不变，已下载的本地数据保留。</p>
  {list?.devices.map(d=><div key={d.id}>
   <strong>{d.current?'本机':'其他设备'} · {d.id.slice(0,8)}</strong>
   {!d.current&&Date.parse(d.expires_at)<=Date.now()&&<p>凭证已过期，重新验证后才能使用。撤销后须重新授权账本。</p>}
   <p>登录于 {stamp(d.registered_at)} · 有效至 {stamp(d.expires_at)}</p>
   {!d.current&&(pending===d.id?<>
    <button disabled={busy} onClick={()=>void revoke(d.id)}>确认撤销此设备</button>
    <button disabled={busy} onClick={()=>setPending('')}>取消</button>
   </>:<button disabled={busy} onClick={()=>setPending(d.id)}>撤销登录</button>)}
  </div>)}
  <button disabled={busy} onClick={()=>{setError('');setPending('');refresh(x=>x+1);}}>刷新设备列表</button>
  {error&&<p role="alert">{error}</p>}
 </details>;
}
