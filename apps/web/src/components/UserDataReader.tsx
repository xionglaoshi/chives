import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {desk} from './deskApi';
import {DeskIcon} from './SettingsNav';
import {display,downloadFile,names,size,time,type DataFile,type OpenFile} from './userLibraryModel';

export function Modal({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}){
  const node=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=node.current;el?.showModal();return()=>el?.close();},[]);
  return <dialog ref={node} className="ud-modal" aria-label={title} onCancel={onClose}><header><h3>{title}</h3>
    <button type="button" className="ud-close" title="关闭" onClick={onClose} aria-label="关闭"><DeskIcon id="close"/></button></header>{children}</dialog>;
}

export function ArchiveText({raw,path,open}:{raw:string;path:string;open:OpenFile}){
  const base='https://library.invalid/user/';
  const article=useRef<HTMLDivElement>(null);
  const text=raw.replace(/<!--[^]*?-->/g,'').replace(/（([^（）\n]*?)，((?:intake|daily|manual)-[a-zA-Z0-9-]+):\d+，([^（）\n]*)）/g,
    (_m,when:string,source:string)=>'（'+when+'，[来源](sources/'+source+'.json)）');
  const headings=path==='user-index.md'?[...text.matchAll(/^## (.+)$/gm)].map(m=>m[1]!):[];
  return <div className="ud-prose" ref={article}>{headings.length>0&&<div className="ud-tools" aria-label="索引章节">{headings.map((h,i)=><button key={h+i}
    onClick={()=>article.current?.querySelectorAll('h2')[i]?.scrollIntoView({block:'center'})}>{h}</button>)}</div>}<ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    a:({href,children})=>{
      if(!href)return <span>{children}</span>;
      if(/^https?:\/\//i.test(href))return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
      try{
        const url=new URL(href,base+path);
        if(url.href.startsWith(base))return <button className="ud-link" onClick={()=>open(decodeURIComponent(url.pathname.slice(6)),url.hash.slice(1))}>{children}</button>;
      }catch{/* Source remains visible as text. */}
      return <span title={href}>{children}（库外引用）</span>;
    },img:({alt})=><span>{alt??'图片引用'}</span>}}>{text}</ReactMarkdown></div>;
}

export function JsonView({value,level=0}:{value:unknown;level?:number}){
  if(value==null||typeof value!=='object')return <span>{display(value)}</span>;
  const entries=Object.entries(value);
  if(!entries.length)return <span>无记录</span>;
  return <dl className="ud-json">{entries.map(([key,v])=>{
    const title=Array.isArray(value)?String(Number(key)+1):names[key]??key;
    return <div key={key}><dt>{title}</dt><dd>{v!==null&&typeof v==='object'&&level>0?
      <details><summary>{Array.isArray(v)?v.length+' 项':'查看字段'}</summary><JsonView value={v} level={level+1}/></details>:
      <JsonView value={v} level={level+1}/>}</dd></div>;
  })}</dl>;
}

type Preview={next?:number;kind:string;raw?:string;total?:number;table?:string;tables?:{name:string;internal:boolean;count:number}[];columns?:string[];rows?:unknown[][];page?:number};
export function DataReader({file,open,reference='',embedded=false}:{file:DataFile;open:OpenFile;reference?:string;embedded?:boolean}){
  const [view,setView]=useState<Preview|null>(null),[error,setError]=useState(''),[raw,setRaw]=useState(false),[table,setTable]=useState(''),[page,setPage]=useState(1),[technical,setTechnical]=useState(false);
  const [account,setAccount]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
  const requestKey=JSON.stringify([file.path,table,page,account,from,to,retry]);
  const [loaded,setLoaded]=useState('');
  const ready=loaded===requestKey;
  useEffect(()=>{let live=true;setError('');setLoaded('');
    desk<Preview>('user-library/preview','POST',{path:file.path,table,page,account,from,to}).then(v=>{if(live){setView(v);setLoaded(requestKey);}}).catch(e=>{if(live)setError(e.message);});
    return()=>{live=false;};},[file.path,table,page,account,from,to,retry,requestKey]);
  async function act(fn:()=>Promise<void>){setBusy(true);setError('');try{await fn();}catch(e){setError(String(e));}finally{setBusy(false);}}
  const button=(label:string,fn:()=>Promise<void>,disabled=false)=><button disabled={busy||disabled} onClick={()=>void act(fn)}>{label}</button>;
  const full=view?.raw??'',more=(view?.total??0)>(view?.next??0)&&view?.raw!==undefined;
  let parsed:unknown,parsedOK=false;
  if(view?.kind==='json'&&!more){try{parsed=JSON.parse(full);parsedOK=true;}catch{/* Display original malformed JSON. */}}
  const obj=parsed as {evidence?:Record<string,unknown>;document?:{questions?:{id:string}[]}}|undefined;
  const focus=reference&&(obj?.evidence?.[reference]??obj?.document?.questions?.find(q=>q.id===reference));
  const heads=view?.columns??[],rows=view?.rows??[];
  const body=<>
    <div className="ud-file-meta"><code>{file.path}</code><small>{size(file.size)} · {time(file.modified)}</small></div>
    <div className="ud-tools">{['markdown','json'].includes(file.kind)&&<button aria-pressed={raw} onClick={()=>setRaw(!raw)}>{raw?'排版阅读':'查看原文'}</button>}
      {button(file.kind==='sqlite'?'下载完整数据库（不筛选）':'下载原文件',()=>downloadFile('download',{path:file.path}))}
      {view?.table&&button('导出当前表 CSV',()=>downloadFile('download',{path:file.path,csv:true,table:view.table,account,from,to}),!ready)}</div>
    {error&&<p role="alert">{error} <button onClick={()=>setRetry(x=>x+1)}>重试</button></p>}
    {!view&&!error&&<p role="status">正在读取文件…</p>}
    {!!focus&&<section><h4>引用 · {reference}</h4><JsonView value={focus}/></section>}
    {view?.kind==='markdown'&&!raw?<ArchiveText raw={full} path={file.path} open={open}/>:
      view?.kind==='json'&&parsedOK&&!raw?<JsonView value={parsed}/>:view?.raw!==undefined?<pre>{full||'文件为空'}</pre>:null}
    {more&&button('继续读取',async()=>{const next=await desk<Preview>('user-library/preview','POST',{path:file.path,offset:view?.next??0});setView({...next,raw:full+(next.raw??'')});})}
    {view?.kind==='file'&&<p>此格式可下载后打开。</p>}
    {view?.kind==='sqlite'&&<><div className="ud-tools"><label>数据表 <select value={view.table??''} onChange={e=>{setTable(e.target.value);setPage(1);}}>
      {view.tables?.filter(t=>technical||!t.internal).map(t=><option key={t.name} value={t.name}>{names[t.name]??t.name}（{t.count}）</option>)}</select></label>
      {view.tables?.some(t=>t.internal)&&<label><input type="checkbox" checked={technical} onChange={e=>{setTechnical(e.target.checked);setTable('');setPage(1);}}/> 技术表</label>}</div>
      {view.table==='trades'&&<div className="ud-tools"><input placeholder="账户编号" aria-label="筛选账户" value={account} onChange={e=>{setAccount(e.target.value);setPage(1);}}/>
      <input type="date" aria-label="开始日期" value={from} onChange={e=>{setFrom(e.target.value);setPage(1);}}/> 至 <input type="date" aria-label="结束日期" value={to} onChange={e=>{setTo(e.target.value);setPage(1);}}/></div>}
      {!ready&&!error&&<p role="status">正在读取当前筛选结果…</p>}
      {ready&&view.table&&<p>CSV 导出当前筛选的全部 {view.total} 条记录，包含其他页。</p>}
      {ready&&heads.length>0&&<div className="ud-table"><table><thead><tr>{heads.map(c=><th key={c} title={c}>{names[c]??c}</th>)}</tr></thead>
      <tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{display(v)}</td>)}</tr>)}</tbody></table></div>}
      {ready&&<div className="ud-tools"><small>{view.total} 条 · 第 {view.page} 页</small><button disabled={(view.page??1)<=1} onClick={()=>setPage((view.page??1)-1)}>上一页</button><button disabled={(view.page??1)*30>=(view.total??0)} onClick={()=>setPage((view.page??1)+1)}>下一页</button></div>}</>}
  </>;
  return <div className={embedded?'ud-reader ud-inline':'ud-reader'}>{body}</div>;
}
