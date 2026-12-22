import {useEffect,useState} from 'react';
import type {AdviceItem} from '@chives/server/protocol';
import {fetchAdvice} from '../api/client';

export function AdviceInbox({bot,revision,open,onUnread}:{onUnread?:((bot:string,ids:string[])=>void)|undefined;bot:string;revision:number;open:(item:AdviceItem)=>void}){
 const [page,setPage]=useState<{entries:AdviceItem[];more:boolean}|null>(null);
 const [limit,setLimit]=useState(20),[error,setError]=useState(false),[retry,setRetry]=useState(0);
 useEffect(()=>{
  const control=new AbortController();let sequence=0;
  function refresh(){const seq=++sequence;void fetchAdvice(bot,limit,control.signal).then(p=>{
    if(!Array.isArray(p?.entries))throw new Error('请示及建议返回格式无效');
    if(!control.signal.aborted&&seq===sequence){setPage(p);onUnread?.(bot,p.entries.map(item=>item.messageId));setError(false);}
  }).catch(()=>{if(!control.signal.aborted&&seq===sequence)setError(true);});}
  refresh();const timer=setInterval(refresh,20000);window.addEventListener('focus',refresh);
  return ()=>{control.abort();clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[bot,limit,revision,retry,onUnread]);
 const entries=page?.entries;
 return <section className="advice-inbox" aria-label="请示及建议"><h3>请示及建议</h3>
 {error&&<p role="alert">暂时无法读取。 <button onClick={()=>setRetry(n=>n+1)}>重试</button></p>}
 {!error&&!page&&<p>正在读取…</p>}
 {entries?.length===0&&<p>暂无未读请示及建议</p>}
 <ul>{entries?.map(a=><li key={a.messageId}><button type="button" onClick={()=>open(a)}>
  <strong>{a.kind==='completion'?'任务汇报 · ':''}{a.title}</strong><small>{a.summary}</small></button></li>)}</ul>
 {page?.more&&<button onClick={()=>setLimit(n=>n+20)}>查看更多</button>}</section>;
}
