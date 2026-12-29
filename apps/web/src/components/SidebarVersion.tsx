import {useEffect,useRef,useState} from 'react';
import {appPath} from '../appPath';
import {desk} from './deskApi';

async function installedVersion(){
  const response=await fetch(appPath('/api/settings/product-version'),{cache:'no-store'});
  if(!response.ok)throw Error('暂时无法读取版本');
  const {version}=await response.json();
  return String(version);
}

export function SidebarVersion({home,onHome}:{home:string;onHome:(()=>void)|undefined}){
  const [version,setVersion]=useState('');
  const [latest,setLatest]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const updating=useRef(false);
  useEffect(()=>{
    let active=true;
    const read=()=>{if(!updating.current)void installedVersion().then(v=>{if(active)setVersion(v);}).catch(()=>{});};
    const check=()=>{if(!updating.current)void desk<{status:string;latest?:string}>('updates')
      .then(info=>{if(active&&!updating.current)setLatest(info.status==='available'?info.latest??'':'');}).catch(()=>{});};
    read();
    check();
    const versionTimer=window.setInterval(read,30000);
    const updateTimer=window.setInterval(check,900000);
    window.addEventListener('focus',read);
    return ()=>{
      active=false;
      clearInterval(versionTimer);
      clearInterval(updateTimer);
      window.removeEventListener('focus',read);
    };
  },[]);

  async function apply(){
    if(updating.current)return;
    updating.current=true;
    setBusy(true);
    setMessage('');
    try{
      await desk('updates','POST',{action:'update'});
      for(let attempt=0;attempt<30;attempt++){
        await new Promise(resolve=>setTimeout(resolve,1000));
        try{
          const health=await fetch(appPath('/api/health'),{cache:'no-store'});
          if(health.ok&&(await health.json()).version===latest){window.location.reload();return;}
        }catch{/* The local service is restarting. */}
      }
      setMessage('请刷新页面确认更新状态。');
    }catch(error){
      setMessage(error instanceof Error?error.message:'更新未完成。');
    }finally{
      updating.current=false;
      setBusy(false);
    }
  }

  return <div className="sidebar__version">
    <a href={home} onClick={onHome} title="返回首页">{version?'v'+version:'—'}</a>
    {latest&&latest!==version
      ? <button type="button" className="sidebar__update" disabled={busy}
          aria-label={busy?'正在更新 Chives':'更新并重启至 '+latest} title={'更新并重启至 '+latest}
          onClick={()=>void apply()}>{busy?'…':'↑'}</button>
      : null}
    {message&&<span role="alert" className="sidebar__update-message">{message}</span>}
  </div>;
}
