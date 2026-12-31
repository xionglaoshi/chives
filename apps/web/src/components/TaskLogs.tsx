import {useEffect,useRef,useState} from 'react';
import type {ManagedTaskDto,TaskLogDto} from '@chives/server/protocol';
import {fetchTaskLogs} from '../api/client';
import {MarkdownDocument} from './MarkdownDocument';

function display(at:string){
  if(!at.includes('T')||!Number.isFinite(Date.parse(at)))return at;
  return new Date(Date.parse(at)+8*3600000).toISOString().slice(0,19).replace('T',' ');
}

function Entry({row}:{row:TaskLogDto}){
  const [open,setOpen]=useState(false);
  return <details onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><time dateTime={row.at}>{display(row.at)}</time> {row.title}</summary>
    {open&&<MarkdownDocument mode="conversation">{row.detail}</MarkdownDocument>}
  </details>;
}

type Props={title:string;close:()=>void}&({task:Pick<ManagedTaskDto,'kind'|'id'>;entries?:never}|{entries:TaskLogDto[];task?:never});
export function TaskLogs({task,title,close,entries}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const [logs,show]=useState<TaskLogDto[]|null>(null);
  const [error,fail]=useState(false);
  const [revision,refresh]=useState(0);
  const [busy,wait]=useState(false);
  useEffect(()=>{
    const el=dialog.current,trigger=document.activeElement;
    el?.showModal();
    return ()=>{el?.close();if(trigger instanceof HTMLElement)trigger.focus({preventScroll:true});};
  },[]);
  useEffect(()=>{
    if(!task)return;
    const controller=new AbortController();
    const {signal}=controller;
    fail(false);wait(true);
    void fetchTaskLogs(task,signal).then(rows=>{if(!signal.aborted)show(rows);})
      .catch(()=>{if(!signal.aborted)fail(true);}).finally(()=>{if(!signal.aborted)wait(false);});
    return ()=>controller.abort();
  },[task,revision]);
  const rows=entries??logs;
  return <dialog ref={dialog} className="task-editor task-logs" aria-labelledby="task-log-title" onCancel={close}>
    <div className="task-logs__body">
      <header><h3 id="task-log-title">执行日志</h3><p>{title} · 北京时间{rows?.length?' · 最近 '+rows.length+' 条':''}</p></header>
      <div className="task-editor__fields" aria-busy={busy}>
        {error&&<p role="alert">读取失败，请重试。{rows&&'下方保留上次读取的记录。'}</p>}
        {!rows&&!error&&<p role="status">正在读取执行记录…</p>}
        {rows?.length===0&&<p role="status">暂无执行记录。</p>}
        {rows?.map((row,i)=><Entry key={row.at+row.title+i} row={row}/>)}
      </div>
      <footer>{task&&<button type="button" disabled={busy} onClick={()=>refresh(n=>n+1)}>{error?'重试':'刷新'}</button>}
        <button type="button" onClick={close}>关闭</button></footer>
    </div>
  </dialog>;
}
