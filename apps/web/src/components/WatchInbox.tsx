import {useEffect,useRef,useState} from 'react';
import type {WatchInboxItem,WatchInboxKind,WatchInboxPage} from '@chives/server/protocol';
import {fetchWatchInboxPage,fetchWatchInboxUnread,markWatchInboxRead} from '../api/client';

export function useWatchInbox(revision:number) {
  const [unread,setUnread]=useState(0);
  const [change,setChange]=useState(0);
  const epoch=useRef(0);
  useEffect(()=>{
    const controller=new AbortController();
    let pending=false;
    async function refresh(){
      if(pending||document.hidden)return;
      pending=true;
      const generation=epoch.current;
      try{
        const result=await fetchWatchInboxUnread(controller.signal);
        if(!controller.signal.aborted&&generation===epoch.current)setUnread(result.unread);
      }catch{/* Retry on reconnect or the next refresh. */}finally{pending=false;}
    }
    void refresh();
    const timer=window.setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{controller.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[revision,change]);
  async function read(id:string|null){
    const generation=++epoch.current;
    const result=await markWatchInboxRead(id);
    if(generation===epoch.current)setUnread(result.unread);
    setChange(value=>value+1);
  }
  return {unread,revision:revision+change,read};
}

export type WatchInboxProps = ReturnType<typeof useWatchInbox> & {open:(entry:WatchInboxItem)=>void};
const labels={condition:'条件触发提醒',analysis:'盯盘分析提醒'};
const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

function InboxSection({kind,inbox,close}:{kind:WatchInboxKind;inbox:WatchInboxProps;close:()=>void}){
  const [pages,setPages]=useState<string[]>([]);
  const [page,setPage]=useState<WatchInboxPage|null>(null);
  const [error,setError]=useState(false);
  const [retry,setRetry]=useState(0);
  const before=pages.at(-1)??null;
  useEffect(()=>{
    const controller=new AbortController();
    setError(false);
    void fetchWatchInboxPage(kind,before,controller.signal).then(data=>{
      if(!controller.signal.aborted)setPage(data);
    }).catch(()=>{if(!controller.signal.aborted)setError(true);});
    return ()=>controller.abort();
  },[kind,before,inbox.revision,inbox.unread,retry]);
  async function select(entry:WatchInboxItem){
    try{
      if(!entry.readAt)await inbox.read(entry.id);
      inbox.open(entry);close();
    }catch{setError(true);}
  }
  return <section className="watch-inbox__section"><h3>{labels[kind]}</h3>
    {error?<p role="alert">读取或更新提醒失败。 <button onClick={()=>setRetry(v=>v+1)}>重试</button></p>
    :!page?<p>正在读取…</p>:<>
      {page.entries.length===0?<p>暂无{labels[kind]}。</p>:<ul>{page.entries.map(entry=>
        <li key={entry.id}><button className="watch-inbox__row" onClick={()=>void select(entry)}>
          <span className="watch-inbox__title">{!entry.readAt&&<i aria-label="未读">●</i>}{entry.title}</span>
          <time dateTime={entry.createdAt}>{time.format(new Date(entry.createdAt))}</time>
          <span className="watch-inbox__body">{entry.body}</span>
        </button></li>)}</ul>}
      {(before||page.next)&&<div className="watch-inbox__pages">
        {before&&<button onClick={()=>{setPage(null);setPages(v=>v.slice(0,-1));}}>较新提醒</button>}
        {page.next&&<button onClick={()=>{setPage(null);setPages(v=>[...v,page.next!]);}}>更早提醒</button>}
      </div>}
    </>}
  </section>;
}

export function WatchInbox({inbox,close}:{inbox:WatchInboxProps;close:()=>void}){
  const [error,setError]=useState(false);
  return <div className="watch-inbox">
    {inbox.unread>0&&<button className="watch-inbox__read-all" onClick={()=>{setError(false);void inbox.read(null).catch(()=>setError(true));}}>全部已读</button>}
    {error&&<p role="alert">已读状态暂未保存，请重试。</p>}
    <InboxSection kind="condition" inbox={inbox} close={close}/>
    <InboxSection kind="analysis" inbox={inbox} close={close}/>
  </div>;
}
