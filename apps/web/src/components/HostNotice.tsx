import {useEffect,useState} from 'react';
import {appPath,mount} from '../appPath';
import {receivePrompt} from './receivePrompt';
import './HostNotice.css';
import {modelLimit,type Row} from './automationBudget';

type Choice={id:string;name:string};
type Status={draftScope?:string;checking?:boolean;selected?:string;alternatives?:Choice[];name:string;pull:boolean;linked:boolean;activity:{waiting:boolean;queued:number;claimed:number}};

export function useHostStatus(active:boolean){
  const [status,setStatus]=useState<Status>();
  useEffect(()=>{
    if(!active||mount){setStatus(undefined);return;}
    let closed=false,timer:number|undefined;
    let inflight:AbortController|undefined;
    const read=async()=>{
      if(closed||inflight||document.hidden)return;
      window.clearTimeout(timer);
      const controller=inflight=new AbortController();
      const timeout=window.setTimeout(()=>controller.abort(),5000);
      let delay=2500;
      try{
        const response=await fetch(appPath('/api/chivesmcp/availability'),{cache:'no-store',signal:controller.signal});
        if(!response.ok)throw Error();
        const data:Status=await response.json();
        if(!closed&&controller===inflight)setStatus(data);
        if(!data.pull)delay=15000;
      }catch{
        if(!closed&&controller===inflight)setStatus({name:'',pull:true,linked:false,activity:{waiting:false,queued:0,claimed:0}});
      }finally{
        window.clearTimeout(timeout);
        if(inflight===controller){
          inflight=undefined;
          if(!closed)timer=window.setTimeout(read,delay);
        }
      }
    };
    const switched=()=>{
      inflight?.abort();
      inflight=undefined;
      window.clearTimeout(timer);
      void read();
    };
    window.addEventListener('chives-host-refresh',switched);
    void read();
    document.addEventListener('visibilitychange',read);
    window.addEventListener('focus',read);
    return ()=>{
      closed=true;inflight?.abort();window.clearTimeout(timer);
      window.removeEventListener('chives-host-refresh',switched);
      document.removeEventListener('visibilitychange',read);
      window.removeEventListener('focus',read);
    };
  },[active]);
  if(!active||mount)return undefined;
  return status??{name:'',pull:true,linked:false,activity:{waiting:false,queued:0,claimed:0},checking:true};
}

export function HostNotice({status}:{status:Status}){
  // A confirmation belongs to the originating profile, host and detected choices.
  const context=JSON.stringify([status.draftScope,status.selected,status.alternatives?.map(a=>a.id)]);
  return <HostControls key={context} status={status}/>;
}

function HostControls({status}:{status:Status}){
  const [copied,setCopied]=useState(false);
  const [manual,setManual]=useState(false);
  const [target,choose]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,warn]=useState('');
  const {name,activity}=status;
  if(!name)return <div className="host-notice" role="status">{status.checking?'正在确认 宿主连接…':'暂时无法确认 宿主连接，正在重试。草稿会保留。'}</div>;
  const selected=status.alternatives?.find(a=>a.id===target);
  async function change(id:string){
    if(busy||!status.selected)return;
    setBusy(true);warn('');
    try{
      const response=await fetch(appPath('/api/chivesmcp/agents'),{method:'PUT',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({agent:id,switchFrom:status.selected})});
      if(!response.ok)throw Error();
      choose('');
    }catch{warn('未能确认切换，请检查 宿主连接。');}
    finally{setBusy(false);window.dispatchEvent(new Event('chives-host-refresh'));}
  }
  const message=activity.waiting?name+' 正在等待提问，现在可以发送。':
    activity.queued?name+' 还有 '+activity.queued+' 项任务待领取。':
    activity.claimed?name+' 正在处理 '+activity.claimed+' 项任务。':
    status.linked?name+' 最近检查过任务。发送后请确保它继续领取。':
    name+' 尚未检查任务。请先接入 MCP 并发送接收提示词，或切换 Agent。';
  return <div className="host-notice">
    {!selected&&<span role="status">{message}</span>}
    {!selected&&!activity.waiting&&<button type="button" onClick={async()=>{
      try{await navigator.clipboard.writeText(receivePrompt);setManual(false);setCopied(true);}
      catch{setCopied(false);setManual(true);}
    }}>{copied?'已复制接收提示词':'复制接收提示词'}</button>}
    {!selected&&<a href="#/settings?tab=models" target="_blank" rel="noopener noreferrer">宿主连接 ↗</a>}
    {!selected&&status.alternatives?.map(a=><button key={a.id} type="button" disabled={busy}
      onClick={()=>{choose(a.id);warn('');}}>切换到 {a.name}</button>)}
    {selected&&<div className="host-choice">
      <span>将从 {name} 切换到 {selected.name}。已检测到 {selected.name} 命令，尚未验证登录。切换会更改整个工作台的 Agent，对话和自动任务可能消耗其额度。草稿不会自动发送。</span>
      <button type="button" disabled={busy} onClick={()=>void change(selected.id)}>{busy?'切换中…':'确认切换'}</button>
      <button type="button" disabled={busy} onClick={()=>choose('')}>取消</button>
    </div>}
    {error&&<span role="alert">{error}</span>}
    {!selected&&(copied||manual)&&!activity.waiting&&!activity.claimed&&!status.linked&&<span role="note">
      {manual?'请复制下方文字，':'请将提示词'}粘贴到 {name} 并发送。{activity.queued?'它会领取一项待办。':'每次最多等待 25 秒。看到“正在等待提问”后请立即发送问题。'}超时后可再次发送提示词。
    </span>}
    {!selected&&manual&&<textarea readOnly aria-label="接收提示词" onFocus={e=>e.currentTarget.select()} value={receivePrompt}/>}
  </div>;
}

export function BotHostStatus(){
  const [limit,show]=useState('正在核对全部 Bot 的自动运行设置…');
  useEffect(()=>{
    let closed=false;
    let pending:AbortController|undefined;
    const refresh=()=>{
    pending?.abort();
    const controller=pending=new AbortController();
    const timer=window.setTimeout(()=>controller.abort(),5000);
    void fetch(appPath('/api/chivesmcp/market/automation'),{cache:'no-store',signal:controller.signal})
      .then(async response=>{
        if(!response.ok)throw Error();
        const row=(await response.json() as Row[]).find(r=>r.bot==='*');
        if(!row)throw Error();
        const reason=modelLimit(row);
        if(!closed&&pending===controller)show(reason?reason+'。新 Bot 可以建账并公开，限制解除前不会自动调用模型。':'');
      }).catch(()=>{if(!closed&&pending===controller)show('暂时无法核对全部 Bot 的额度，请在设置中检查。');})
      .finally(()=>window.clearTimeout(timer));
    };
    refresh();
    window.addEventListener('focus',refresh);
    return ()=>{closed=true;pending?.abort();window.removeEventListener('focus',refresh);};
  },[]);
  return <>{limit&&<p role="status">{limit} <a href="#/settings?tab=models" target="_blank" rel="noopener">查看设置</a></p>}<ConnectionStatus/></>;
}

function ConnectionStatus(){
  const status=useHostStatus(true);
  if(!status)return null;
  if(!status.name)return <p role="status">{status.checking?'正在确认 宿主连接…':'暂时无法确认 宿主连接。请在设置中检查后再运行模型任务。'}</p>;
  if(!status.pull)return <p className="pm-note">工作台将调用本机 {status.name}。已检测到命令，请确认宿主已登录且有可用额度。</p>;
  return <div>
    <p>{status.linked?'需要模型的自动任务依赖宿主持续领取，请保持轮询。':'可以先建账并公开。连接宿主并持续领取任务后，Bot 才能使用模型。'}</p>
    <HostNotice status={status}/>
  </div>;
}
