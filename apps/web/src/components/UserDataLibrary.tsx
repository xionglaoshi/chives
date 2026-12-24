import {MarkdownDocument} from './MarkdownDocument';
import {useCallback,useEffect,useRef,useState} from 'react';
import {desk} from './deskApi';
import {DeskIcon} from './SettingsNav';
import {openCeoTask} from '../appPath';
import {UserHistory} from './DeskPanels';
import {Modal,DataReader} from './UserDataReader';
import {UserDataSection,type ArticleFilter} from './UserDataSections';
import {downloadFile,groupNames,size,time,type DataFile,type DataTask,type Group,type Library,type OpenFile} from './userLibraryModel';
import './UserDataLibrary.css';

const categories:Group[]=['attributes','portfolio','wiki','preferences','meetings','sources'];
const sectionIcons:Record<Group,string>={
  memory:'history',index:'index',attributes:'account',portfolio:'briefcase',
  wiki:'help',preferences:'tasks',meetings:'history',sources:'backup',other:'folder',
};
type Location={path:string;ref?:string|undefined};
function ExportDialog({data,group,onClose}:{data:Library;group:Group|null;onClose:()=>void}){
  const [all,setAll]=useState(group===null),[selected,setSelected]=useState<Group[]>(group?[group]:[]),[busy,setBusy]=useState(false),[err,setErr]=useState('');
  const files=data.files.filter(f=>all||f.groups.some(g=>selected.includes(g)));
  async function download(){
    setBusy(true);setErr('');
    try{await downloadFile('export',{groups:all?null:selected,paths:files.map(f=>f.path)});onClose();}
    catch(e){setErr(String(e));}finally{setBusy(false);}
  }
  return <Modal title="导出用户数据" onClose={onClose}><div className="ud-reader ud-export">
    <p>{all?'整个用户库可能包含私人持仓、偏好和会议记录。':'导出所选栏目的全部文件，页面搜索条件不影响范围。'}请核对下方文件清单并妥善保管 ZIP。</p>
    <label className="ud-export-modes">导出范围
      <select value={all?'all':'groups'} onChange={event=>setAll(event.currentTarget.value==='all')}>
        <option value="all">整个用户库</option><option value="groups">选择栏目</option>
      </select>
    </label>
    {!all&&<div className="ud-choices">{(Object.keys(groupNames) as Group[]).filter(g=>data.files.some(f=>f.groups.includes(g))).map(g=><label key={g}><input type="checkbox" checked={selected.includes(g)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,g]:ids.filter(id=>id!==g))}/> {groupNames[g]}</label>)}</div>}
    <h4>将导出 {files.length} 个文件</h4><div className="ud-manifest">{files.map(f=><code key={f.path}>{f.path}</code>)}</div>
    {err&&<p role="alert">{err}</p>}<button className="desk-primary ud-with-icon" disabled={busy||!files.length} onClick={()=>void download()}><DeskIcon id="download"/>{busy?'正在生成 ZIP…':'下载 ZIP'}</button></div></Modal>;
}
function Files({data,query,change,open}:{data:Library;query:string;change:(s:string)=>void;open:OpenFile}){
  const q=query.toLowerCase().trim(),[folded,setFolded]=useState<string[]>([]);
  const files=data.files.filter(f=>[f.path,f.label,...f.groups.map(g=>groupNames[g])].some(v=>v.toLowerCase().includes(q)));
  function entries(dir:string){
    return files.filter(f=>f.path.slice(0,Math.max(0,f.path.lastIndexOf('/')))===dir).map(f=><button className="ud-file-row" key={f.path} onClick={()=>open(f.path)}>
      <DeskIcon id="file"/><span className="ud-file-name"><strong>{f.label}</strong><code>{f.path}</code></span>
      <small className="ud-file-stamp">{size(f.size)} · {time(f.modified)}</small><DeskIcon id="chevron"/>
    </button>);
  }
  return <><div className="ud-tools"><input type="search" aria-label="搜索文件" placeholder="搜索目录、文件名或中文用途" value={query} onChange={e=>change(e.target.value)}/><small>{files.length} 个文件</small></div>
    <div className="ud-files">{entries('')}{data.directories.filter(d=>!q||files.some(f=>f.path.startsWith(d+'/'))).map(d=>{
      if(!q&&folded.some(p=>d.startsWith(p+'/')))return null;
      const expanded=!!q||!folded.includes(d);
      return <div key={d}><button className="ud-directory" aria-expanded={expanded} onClick={()=>setFolded(old=>old.includes(d)?old.filter(p=>p!==d):[...old,d])}><DeskIcon id="chevron"/><DeskIcon id="folder"/>{d}/</button>{expanded&&entries(d)}</div>;
    })}</div>{!files.length&&<p>没有匹配的文件。</p>}</>;
}

export function UserDataLibrary({title='用户数据'}:{title?:string}={}){
  const [data,setData]=useState<Library|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [tab,setTab]=useState<'content'|'files'>('content'),[section,setSection]=useState<Group|null>(null);
  const [filesQuery,setFilesQuery]=useState(''),[wikiFilter,setWikiFilter]=useState<ArticleFilter>({query:'',category:''});
  const [stack,setStack]=useState<Location[]>([]),[exporting,setExporting]=useState(false),[records,setRecords]=useState(false);
  const [initialView,setInitialView]=useState('');
  const [working,setWorking]=useState(false),[task,setTask]=useState<DataTask|null>(null),[generation,setGeneration]=useState(0);
  const pos=useRef(0),container=useRef<HTMLDivElement>(null);
  const reload=useCallback(()=>setGeneration(v=>v+1),[]);
  useEffect(()=>{let active=true;
    desk<Library>('user-library').then(d=>{if(active){setData(d);setTask(d.memoryTask);setError('');}}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};},[generation]);
  useEffect(()=>{if(task?.status!=='running')return;let active=true;
    const timer=setInterval(()=>{desk<DataTask|null>('user-library/status').then(t=>{
      if(active&&t?.status!=='running'){setTask(t);reload();setNotice(t?.status==='done'?'短期记忆整理完成。':'整理已中止，请查看总顾问任务。');}
    }).catch(e=>{if(active)setError(e.message);});},1800);
    return()=>{active=false;clearInterval(timer);};},[task?.status,reload]);
  useEffect(()=>{const refresh=()=>{if(document.visibilityState==='visible')reload();};document.addEventListener('visibilitychange',refresh);return()=>document.removeEventListener('visibilitychange',refresh);},[reload]);
  async function run(action:'memory'|'reindex'){
    setNotice('');setError('');setWorking(true);
    try{
      if(action==='memory'){const t=await desk<DataTask>('user-library/memory','POST',{});if(t.status==='unchanged'){setNotice('已核对，暂无新增材料。');reload();}else{setTask(t);setNotice('已交给总顾问整理，可在本页查看进度。');}}
      else {const receipt=await desk<{changed:string[]}>('user-library/reindex','POST',{});setNotice(receipt.changed.length?'已更新章节 · '+receipt.changed.join('、'):'已核对，索引内容没有变化。');reload();}
    }catch(e){setError(String(e));}finally{setWorking(false);}
  }
  const changeSection=(group:Group|null,view='')=>{
    setInitialView(view);
    const el=container.current?.closest('.desk-content');
    if(!section&&group)pos.current=el?.scrollTop??0;
    setSection(group);setTab('content');
    requestAnimationFrame(()=>el?.scrollTo(0,group?0:pos.current));
  };
  const open:OpenFile=(path,ref)=>{setStack(old=>[...old,{path,ref}]);};
  const current=stack.at(-1),file=data?.files.find(f=>f.path===current?.path);
  const dir=current?.path.replace(/\/$/,'');
  const counts=data?{
    memory:'近期事项',index:'档案导航',attributes:data.attributes.length+' 项属性 · '+data.cards.length+' 张倾向卡',
    portfolio:(data.holdings.accounts??[]).reduce((n,a)=>n+a.positions.length,0)+' 笔持仓 · '+data.watchlist.length+' 只关注',
    wiki:data.files.filter(f=>f.path.startsWith('wiki/')&&f.kind==='markdown').length+' 篇文章',
    meetings:data.files.filter(f=>f.groups.includes('meetings')).length+' 场会议',preferences:data.files.filter(f=>f.groups.includes('preferences')).length+' 个文件',sources:data.sources.length+' 份来源记录',other:data.files.filter(f=>f.groups.includes('other')).length+' 个文件',
  }:null;
  const receipt=data?.memoryReceipt,idx=data?.indexReceipt;
  const actionButton=(g:'memory'|'index')=><button className="ud-organize" disabled={working||(g==='memory'&&task?.status==='running')} onClick={()=>void run(g==='memory'?'memory':'reindex')}>{g==='index'?'重新生成用户索引':task?.status==='running'?'总顾问整理中…':'立即整理短期记忆'}</button>;
  const receiptView=(g:'memory'|'index')=>g==='index'&&idx?<details className="ud-receipt"><summary>索引回执 · {idx.changed.length?'已更新 '+idx.changed.length+' 个章节':'内容无变化'}</summary><small>{time(idx.at)}</small><p>{idx.changed.join('、')}</p>{idx.diff&&<pre>{idx.diff}</pre>}</details>:
    g==='memory'&&receipt?<details className="ud-receipt"><summary>整理回执 · 新增 {receipt.added.length}，保留 {receipt.retained.length}，结束 {receipt.closed.length}</summary><small>{time(receipt.at)}</small>
    {([['新增',receipt.added],['保留',receipt.retained],['结束',receipt.closed]] as const).map(([label,items])=><div key={label}><strong>{label} · {items.length}</strong>{items.map((item,i)=>{
      const origin=item.id?'sources/'+item.id.split(':')[0]+'.json':receipt.source;
      const paths=[...new Set([origin,...item.refs].filter((p):p is string=>!!p&&!!data?.files.some(f=>f.path===p)))];
      return <p key={i}>{item.text} {item.reason??''} {paths.map(p=><button className="ud-link" key={p} title={p} onClick={()=>open(p)}>查看依据</button>)}</p>;
    })}</div>)}
    {receipt.source&&<button onClick={()=>open(receipt.source!)}>查看本次依据</button>}{receipt.diff&&<pre>{receipt.diff}</pre>}</details>:null;
  return <div className="ud" ref={container}>
    <header className="desk-header ud-head">
      <div><h2>{title}</h2>
        <p>{data?'本机用户库 · '+data.files.length+' 个文件 · '+data.directories.filter(d=>!d.includes('/')).length+' 个一级目录':'正在读取本机用户库…'}</p>
      </div>
      <button className="desk-primary ud-with-icon" disabled={!data} onClick={()=>setExporting(true)}>
        <DeskIcon id="download"/>导出数据
      </button>
    </header>
    {error&&<p role="alert">{error} <button onClick={reload}>重新读取</button></p>}{notice&&<p role="status">{notice}</p>}
    {data?.issues?.map(problem=><p role="alert" key={problem}>{problem}</p>)}
    {data&&counts&&<><nav className="ud-tabs" aria-label="浏览方式">{(['content','files'] as const).map(t=><button key={t} aria-current={tab===t?'page':undefined} onClick={()=>{setTab(t);if(t==='content')setSection(null);}}><DeskIcon id={t==='content'?'contents':'folder'}/>{t==='content'?'按内容':'按文件'}</button>)}</nav>
      {tab==='files'?<Files data={data} query={filesQuery} change={setFilesQuery} open={open}/>:section?<><button className="ud-back" onClick={()=>changeSection(null)}><DeskIcon id="chevron"/>返回全部内容</button>
        <div className="ud-row"><h3>{groupNames[section]}</h3>{(section==='index'||section==='memory')&&actionButton(section)}</div>
        {section==='memory'&&task&&<button onClick={()=>openCeoTask(task.id)}>查看总顾问任务</button>}
        {(section==='memory'||section==='index')&&receiptView(section)}
        <UserDataSection initialView={initialView} group={section} data={data} open={open} filter={wikiFilter} change={setWikiFilter} research={q=>{setWikiFilter({query:q,category:''});changeSection('wiki');}}/>
      </>:<>
        <div className="ud-stats">{([
          [data.attributes.length,'项属性','attributes','属性参数'],[data.cards.length,'张倾向卡','attributes','倾向卡'],
          [data.watchlist.length,'只关注股票','portfolio','关注'],[parseInt(counts.wiki),'篇知识库文章','wiki',''],
        ] as const).map(([n,label,g,view])=>
          <button key={label} onClick={()=>changeSection(g,view)}><strong>{n}</strong><span>{label}</span></button>
        )}</div>
        <section className="ud-section"><h3>记忆与索引</h3><div className="ud-grid">
          {(['memory','index'] as const).map(g=><article className="ud-card ud-preview" key={g}>
            <div className="ud-card-heading"><span className="ud-icon"><DeskIcon id={sectionIcons[g]}/></span><h4>{groupNames[g]}</h4></div>
            <div className="ud-snippet"><MarkdownDocument mode="conversation">{data.previews[g==='memory'?'recent-memory.md':'user-index.md']||'尚无正文。'}</MarkdownDocument></div>
            <div className="ud-card-actions">{actionButton(g)}
              <button className="ud-forward" onClick={()=>changeSection(g)}>阅读全文<DeskIcon id="chevron"/></button>
            </div>
            {g==='memory'&&task&&<button className="ud-link" onClick={()=>openCeoTask(task.id)}>查看总顾问任务</button>}
            {receiptView(g)}
          </article>)}
        </div></section>
        <section className="ud-section"><h3>我的资料</h3><div className="ud-collection">
          {[...categories,...(data.files.some(f=>f.groups.includes('other'))?['other' as const]:[])].map(g=>
            <button key={g} className="ud-collection-row" onClick={()=>changeSection(g)}>
              <span className="ud-icon"><DeskIcon id={sectionIcons[g]}/></span>
              <strong>{groupNames[g]}</strong><small>{counts[g]}</small><DeskIcon id="chevron"/>
            </button>
          )}
        </div></section>
        <div className="ud-related">
          <button type="button" aria-expanded={records} onClick={()=>setRecords(!records)}><DeskIcon id="history"/>相关工作记录 {records?'⌃':'⌄'}</button>
          {records&&<><p>来自工作台对话和 Bot 岗位笔记，单独展示。</p><UserHistory/></>}
        </div>
      </>}
      {current&&<Modal title={file?.label??current.path} onClose={()=>setStack([])}>{stack.length>1&&<button className="ud-back" onClick={()=>setStack(s=>s.slice(0,-1))}><DeskIcon id="chevron"/>上一份资料</button>}
        {file?<DataReader key={file.path+'#'+current.ref} file={file} open={open} reference={current.ref??''}/>:
          <div className="ud-reader">{dir&&data.directories.includes(dir)?data.files.filter(f=>f.path.startsWith(dir+'/')).map(f=><button key={f.path} onClick={()=>open(f.path)}>{f.path}</button>):<p>此引用没有对应的用户库文件。</p>}</div>}</Modal>}
      {exporting&&<ExportDialog data={data} group={tab==='content'?section:null} onClose={()=>setExporting(false)}/>}</>}
  </div>;
}
