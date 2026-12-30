import {MarkdownDocument} from './MarkdownDocument';
import {useEffect,useRef,useState} from 'react';
import {appPath} from '../appPath';
import './ResearchToday.css';
type Report={id:string;at:string;title:string;body:string;legacy:boolean};
type Work=Report&{question:string;status:string;reason:string;tools:{tool:string;code:string;peer?:string;sessions:number;asOf:string}[]};
type Data={day:string;roles:{owner:string;name:string;cases:Work[];reports:Report[]}[]};
const names:Record<string,string>={daily_window:'日线查询',compare:'区间对比',wave_detail:'主升浪详情',volume_profile:'成交量分析',drawdown:'回撤分析',breakout_history:'历史突破统计'};
const time=(s:string)=>new Date(s).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'});
export function ResearchToday({close}:{close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 const [data,set]=useState<Data>(),[error,fail]=useState(false);
 useEffect(()=>{
  const dialog=ref.current!;dialog.showModal();
  const c=new AbortController();
  async function refresh(){
   try{const r=await fetch(appPath('/api/settings/reasoning/today'),{signal:c.signal});
    if(!r.ok)throw Error();set(await r.json());fail(false);
   }catch{if(!c.signal.aborted)fail(true);}
  }
  void refresh();const timer=setInterval(refresh,30000);
  return()=>{clearInterval(timer);c.abort();dialog.close();};
 },[]);
 return <dialog ref={ref} className="research-today" aria-label="各岗今日研究" onCancel={close}>
  <header><strong>各岗今日研究</strong><small>{data?.day} 北京时间</small><button onClick={close} aria-label="关闭">×</button></header>
  {error?<p role="alert">读取失败，稍后自动重试</p>:!data?<p>读取中…</p>:data.roles.map(r=>
   <details key={r.owner}><summary><b>{r.name}</b><span>研究 {r.cases.length} · 工具 {r.cases.reduce((n,x)=>n+x.tools.length,0)} · 已提交 {r.reports.length} · 退回 {r.cases.filter(x=>x.status==='已退回').length}</span></summary>
    <h4>研究与工具调用</h4>{!r.cases.length&&<p>今日暂无新引擎研究记录</p>}
    {r.cases.map(x=><article key={x.id}><small>{time(x.at)}&#x3000;{x.status}</small><p>{x.question}</p>
     {x.tools.map((t,i)=><small key={i}>{names[t.tool]??t.tool} · {t.tool} · {t.code} {t.peer} · {t.sessions} 日 · 截至 {t.asOf}</small>)}
     {x.status!=='已提交'&&x.title&&<><b>{x.title}</b><MarkdownDocument>{x.body}</MarkdownDocument></>}
     {x.reason&&<p className="research-reason">{x.status==='已退回'?'退回原因':'说明'}&#x3000;{x.reason}</p>}</article>)}
    <h4>已提交的请示及建议</h4>{!r.reports.length&&<p>今日暂无提交</p>}
    {r.reports.map(x=><article key={x.id}><small>{time(x.at)}{x.legacy?' · 旧机制':''}</small><b>{x.title}</b><MarkdownDocument>{x.body}</MarkdownDocument></article>)}
   </details>)}
 </dialog>;
}
