import {useEffect,useRef,useState} from 'react';
import {appPath} from '../appPath';
import {modelLimit,type Budget,type Row} from './automationBudget';
type Status={uid:string;pending:number;problem:string;bots:{bot:string;seq:number;ack:number}[]};
async function request<T>(action:string,method='GET',body?:unknown):Promise<T>{
 const res=await fetch(appPath('/api/chivesmcp/market/'+action),{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',signal:method==='GET'?AbortSignal.timeout?.(9000)??null:null});
 if(!res.ok) throw Error('工作台未能保存或读取设置，请重试。');
 return res.json();
}
function Limit({row,globalLimit,save}:{row:Row;globalLimit:string;save:(value:Budget)=>Promise<boolean>}){
 const [draft,edit]=useState<Budget>(),[pending,toggle]=useState(false);
 const val=draft??row.budget;
 return <form className="auto-rule" onSubmit={async e=>{e.preventDefault();toggle(true);try{if(await save(val))edit(undefined);}finally{toggle(false);}}}>
   <div><strong>{row.name}</strong><small>今日 {row.calls.daily} 次 · 本月 {row.calls.monthly} 次</small>
     {row.bot!=='*'&&globalLimit&&<small>{globalLimit}</small>}
     {modelLimit(row)&&<small>{modelLimit(row)}</small>}
     {draft&&<small>修改尚未保存，当前限制仍按已保存设置生效。</small>}</div>
   <label><input type="checkbox" disabled={pending} checked={val.enabled} onChange={e=>edit({...val,enabled:e.target.checked})}/>自动运行</label>
   {(['dailyCalls','monthlyCalls'] as const).map((field,i)=><label key={field}>{i?'每月':'每日'}上限
    <input type="number" disabled={pending} min={0} max={1000000} step={1} placeholder="不限" value={val[field]??''}
      onChange={e=>edit({...val,[field]:e.target.value===''?null:Number(e.target.value)})}/></label>)}
   <button disabled={pending} type="submit">{pending?'保存中…':draft?'保存修改':'保存'}</button>
 </form>
}
export function Automation(){
 const [checking,check]=useState(false),[rows,show]=useState<Row[]>([]),[message,notify]=useState('');
 async function reload(){
  check(true);notify('');
  try{show(await request<Row[]>('automation'));}
  catch(e){notify((e as Error).message);}
  finally{check(false);}
 }
 useEffect(()=>{void reload();},[]);
 const globalRow=rows.find(r=>r.bot==='*');
 const globalLimit=globalRow?modelLimit(globalRow):'';
 return <>
 <h3>Bot 自动运行</h3>
 <button type="button" disabled={checking} onClick={()=>void reload()}>刷新额度</button>
 <p>默认自动运行。关闭后跳过后续经营和复盘，已启动的任务会继续。模型调用按北京时间计次，总额和单个 Bot 上限同时生效。上限留空表示不限，填 0 停用新的自动模型调用。手动聊天和会议另用宿主额度，不计入自动运行上限。</p>
 {rows.map(row=><Limit key={row.bot} row={row} globalLimit={globalLimit} save={async budget=>{
   try{
     const saved=await request<Row[]>('automation','PUT',{bot:row.bot,budget});
     show(current=>current.map(item=>item.bot===row.bot?(saved.find(x=>x.bot===row.bot)??item):item));
     notify(row.name+' 的设置已保存。');return true;
   }
   catch(e){notify((e as Error).message);return false;}
 }}/>)}
 {message&&<p role="status">{message}</p>}
 </>
}

export function PublicIdentitySync(){
 const [checking,check]=useState(false);
 const [state,set]=useState<Status>(),[message,notify]=useState('');
 const [stale,markStale]=useState(false),[verified,confirm]=useState('');
 const revision=useRef(0),manual=useRef(false);
 function accept(status:Status){
  set(status);markStale(false);
  if(status.pending||status.problem||!status.bots.some(b=>b.ack>0))confirm('');
 }
 async function reload(sync=false){
  const id=++revision.current;
  manual.current=true;
  check(true);notify('');confirm('');
  try{
   const status=await request<Status>(sync?'sync':'status',sync?'POST':'GET');
   if(id!==revision.current)return;
   accept(status);
   if(sync&&!status.problem&&!status.pending&&status.bots.some(b=>b.ack>0))confirm(status.uid);
  }
  catch(e){if(id===revision.current){markStale(true);notify((e as Error).message);}}
  finally{if(id===revision.current){manual.current=false;check(false);}}
 }
 useEffect(()=>{
  void reload();
  let polling=false;
  const poll=async()=>{
   if(document.hidden||manual.current||polling)return;
   polling=true;
   const id=++revision.current;
   try{
    const status=await request<Status>('status');
    if(id===revision.current)accept(status);
   }catch{
    if(id===revision.current){markStale(true);confirm('');}
   }finally{polling=false;}
  };
  const timer=setInterval(poll,10000);
  window.addEventListener('online',poll);
  document.addEventListener('visibilitychange',poll);
  return ()=>{
   revision.current++;
   clearInterval(timer);
   window.removeEventListener('online',poll);
   document.removeEventListener('visibilitychange',poll);
  };
 },[]);
 return <>
 {message&&<p role="status">{message}</p>}
 <h3>公开身份与同步</h3>
 <p className="sync-id">{state?.uid}</p>
 {stale&&state&&<p role="alert">暂时无法读取本机同步状态，以下为上次读取结果。</p>}
 {verified&&verified===state?.uid&&<p role="status">服务器已确认本机写入权限。</p>}
 {state?.problem&&<p>{state.problem}</p>}
 <p>{!state?'尚未读取同步状态。':state.pending?'有 '+state.pending+' 条记录等待上传。':!state.bots.length?'暂无公开 Bot。':verified===state.uid||state.problem||stale?'本机暂无待传记录。':'本机暂无待传记录。换机后请点击“检查并同步”核对写入权限。'}</p>
 {state?.bots.map(b=><p key={b.bot}>{b.bot} · 服务端已确认 {b.ack} / {b.seq}</p>)}
 <button type="button" disabled={checking} onClick={()=>void reload(true)}>检查并同步</button>
 <p>创建或克隆会公开完整策略和后续模拟记录。私人账户、聊天和授权留在本机。身份恢复文件能接管公开身份，请离线保存。迁机还需保留本地账本。</p>
 <details><summary>备份与换机步骤</summary>
 <p>原机先暂停 Bot，检查并同步，确认待传为零。在「备份及导入」下载换机用户数据和数据资产两个 ZIP，另行导出恢复文件。三份文件均需私存。</p>
 <pre>{'python identity.py export "恢复文件.json"'}</pre>
 <p>新机首次启动前，在安装目录依次执行，文件名替换为实际路径。恢复失败请保留原文件和目录，不要跳过换机包校验。</p>
 <pre>{'python install.py build\npython identity.py restore "恢复文件.json" --backup "换机用户数据.zip"'}</pre>
 <p>确认恢复成功后，旧机失去上报权限。仅在新机执行以下命令。</p>
 <pre>{'python install.py link\npython install.py enable'}</pre>
 <p>首次启动后核对导入结果和账本，再导入数据资产 ZIP。检查宿主及写入权限，重新导出恢复文件并离线保存，最后恢复 Bot 运行。</p>
 </details>
 </>
}
