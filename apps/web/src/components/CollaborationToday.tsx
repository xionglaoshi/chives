import {useEffect,useRef,useState} from 'react';
import {appPath} from '../appPath';
import './ResearchToday.css';
type Item={id:string;owner:string;helper:string;title:string;brief:string;status:string;started:string;ended:string|null;error:string|null;readAt:string|null;decision:string|null;quote:string|null;reason:string|null;reply?:string;tokens:number|null;calls:number|null;missing:number|null;tools:{name:string;status:string}[]};
type Data={day:string;roles:{id:string;name:string;sent:number;received:number}[];items:Item[]};
const labels:Record<string,string>={running:'研究中',failed:'失败',cancelled:'已取消',interrupted:'中断',done:'待主代理读回',accept:'已采纳',reject:'未采纳',return:'已退回',clarify:'追问中'};
export function CollaborationToday({close,owner}:{close:()=>void;owner?:string}){
 const ref=useRef<HTMLDialogElement>(null);
 const [data,set]=useState<Data>(),[error,fail]=useState(false);
 useEffect(()=>{
  const dialog=ref.current!;dialog.showModal();
  const c=new AbortController();
  async function refresh(){
   try{const r=await fetch(appPath('/api/settings/collaboration'),{signal:c.signal});
    if(!r.ok)throw Error();set(await r.json());fail(false);
   }catch{if(!c.signal.aborted)fail(true);}
  }
  void refresh();const timer=setInterval(refresh,10000);
  return()=>{clearInterval(timer);c.abort();dialog.close();};
 },[]);
 const name=(id:string)=>data?.roles.find(r=>r.id===id)?.name??id;
 const items=data?.items.filter(x=>!owner||x.owner===owner||x.helper===owner)??[];
 return <dialog ref={ref} className="research-today" aria-label="Chives 协作引擎" onCancel={close}>
  <header><strong>Chives 协作引擎</strong><small>{data?.day} 北京时间</small><button onClick={close} aria-label="关闭">×</button></header>
  <p>接单的 Bot 负责最终答复。它会按问题邀请其他岗位独立研究，读回原文后采纳、追问或退回，并说明参与岗位、共识和不同意见。协助岗位不单独向您汇报。</p>
  {error?<p role="alert">读取失败，稍后自动重试</p>:!data?<p>读取中…</p>:<>
   <h4>今日协作</h4>
   {data.roles.filter(r=>!owner||r.id===owner).map(r=><div key={r.id} style={{display:'flex',justifyContent:'space-between',padding:'5px 0'}}><b>{r.name}</b><span>发起 {r.sent}&#x3000;协助 {r.received}</span></div>)}
   <h4>任务与验收 · 含跨日进行中的任务</h4>
   {!items.length&&<p>暂无协作任务</p>}
   {items.map(x=><details key={x.id}><summary><b>{owner?(owner===x.owner?"主责 · ":"协助 · "):""}{name(x.owner)} → {name(x.helper)}</b><span>{new Date(x.started).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})} · {x.decision?labels[x.decision]:x.readAt?'已读回，待验收':labels[x.status]}</span></summary>
    <b>{x.title}</b><p>{x.brief}</p>
    <small>工具 {x.tools.length} 次&#x3000;{x.calls??'—'} 次模型调用&#x3000;{x.tokens===null?'用量待同步':x.tokens+' Tokens · '+(x.tokens/100000).toFixed(3)+' 韭菜币'}{x.missing?'（部分未结算）':''}</small>
    {x.tools.map((t,i)=><small key={i}>{t.name} · {t.status}</small>)}
    {x.reply&&<><h4>协助方成果</h4><p>{x.reply}</p></>}
    {x.readAt&&<small>主代理已读回 · {new Date(x.readAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</small>}
    {x.quote&&<p>原文引句&#x3000;{x.quote}</p>}{x.reason&&<p>处理理由&#x3000;{x.reason}</p>}{x.error&&<p>异常&#x3000;{x.error}</p>}
   </details>)}
  </>}
 </dialog>;
}
