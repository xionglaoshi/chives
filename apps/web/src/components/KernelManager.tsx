import {useEffect,useState} from 'react';
import dshIcon from '../brand/dsh.png?inline';
import {appPath} from '../appPath';
type Version={current:string;latest:string|null;recommended:string;available:boolean;busy:boolean};
const url=appPath('/api/settings/kernels');
export function KernelManager(){
 const [info,set]=useState<Version>(),[pending,wait]=useState(false),[error,say]=useState('');
 async function api(action?:string,signal?:AbortSignal){
  const r=await fetch(url,{method:action?'POST':'GET',...(signal?{signal}:{}),headers:{'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'},...(action?{body:JSON.stringify({action,version:info?.latest})}:{})});
  const b=await r.json();if(!r.ok)throw Error(b.error?.message??'无法获取内核版本');return b as Version;
 }
 useEffect(()=>{const c=new AbortController();void (async()=>{try{set(await api(undefined,c.signal));set(await api('check',c.signal));}catch(e){if(!c.signal.aborted)say(String(e instanceof Error?e.message:e));}})();return()=>c.abort();},[]);
 async function upgrade(){wait(true);say('');try{
  if(!info?.latest){set(await api('check'));return;}set(await api('upgrade'));say('DSH 已更新并通过 ACP 验证。');
 }catch(e){say(e instanceof Error?e.message:String(e));}finally{wait(false);}}
 return <section className="desk-card desk-update-card" aria-labelledby="dsh-update-title">
  <header className="desk-update-heading">
   <span className="desk-update-icon"><img src={dshIcon} alt=""/></span>
   <div><h3 id="dsh-update-title">DSH 内核</h3><p>内核版本由此处手动更新。</p></div>
  </header>
  <dl className="desk-update-versions">
   <div><dt>本机版本</dt><dd>{info?.current??'读取中…'}</dd></div>
   <div><dt>官方最新版</dt><dd>{info?.latest??(error?'暂未获取':'查询中…')}</dd></div>
   <div><dt>Chives 推荐版本</dt><dd>{info?.recommended??'读取中…'}</dd></div>
  </dl>
  <div className="desk-actions">
   <button disabled={pending||!info||info.busy||!!info.latest&&!info.available} onClick={()=>void upgrade()}>
    {pending?'处理中…':!info?.latest&&error?'重试查询官方版本':'手动更新 DSH'}
   </button>
  </div>
  {error&&<p role="status">{error}</p>}
 </section>;
}
