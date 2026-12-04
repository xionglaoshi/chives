import {useEffect,useState} from 'react';
import {openQuestionnaire} from '../appPath';
import {desk} from './deskApi';
import {DataReader,JsonView} from './UserDataReader';
import {csv,display,time,type Account,type Attribute,type DataFile,type Group,type Library,type OpenFile} from './userLibraryModel';

export function FileList({files,open}:{files:DataFile[];open:OpenFile}){
  return <div className="ud-files">{files.map(f=><button key={f.path} onClick={()=>open(f.path)}><span><strong>{f.label}</strong><code>{f.path}</code></span><span aria-hidden="true">›</span></button>)}</div>;
}
function attributeStatus(a:Attribute){
  if(a.latest?.decision==='pending'||a.finding?.status==='待核实')return '待核实';
  if(a.value==null)return '尚未了解';
  if(!a.applied)return '待核实';
  return a.applied.origin==='provisional'?'临时代填':'已登记';
}
function Attributes({data,open,initialView}:{data:Library;open:OpenFile;initialView:string}){
  const [tab,setTab]=useState(initialView||'属性参数'),[pending,setPending]=useState(false),[query,setQuery]=useState('');
  const attrs=data.attributes.filter(a=>(!pending||attributeStatus(a)!=='已登记')&&[a.definition.label,a.definition.id,a.key].join(' ').includes(query));
  const cards=data.cards.filter(c=>(c.title+c.id+c.reading).includes(query));
  return <><div className="ud-tools"><div className="ud-switch">{['属性参数','倾向卡'].map((t,i)=><button aria-pressed={tab===t} key={t} onClick={()=>setTab(t)}>{t} {i?data.cards.length:data.attributes.length}</button>)}</div>
    <button className="desk-primary" onClick={()=>openQuestionnaire('settings')}>重新评测</button></div>
    <div className="ud-tools"><input type="search" placeholder="搜索名称或编号" aria-label="搜索参数或卡片" value={query} onChange={e=>setQuery(e.target.value)}/>
    {tab==='属性参数'&&<><label><input type="checkbox" checked={pending} onChange={e=>setPending(e.target.checked)}/> 只看待核项</label>
    <button onClick={()=>csv('用户属性',['编号','属性','现值','当前状态','最近复核'],attrs.map(a=>[a.definition.id,a.definition.label,display(a.value),attributeStatus(a),a.finding?.status]))}>导出当前列表</button></>}</div>
    {tab==='属性参数'?<div>{attrs.map(a=>{
      const f=a.definition,r=a.finding;
      return <details className="ud-attribute" key={a.key}><summary><span><small>{f.id}</small> {f.label}</span><b>{display(a.value)}{a.value!=null&&typeof a.value==='number'?(a.key.endsWith('_pct')?'%':a.key.endsWith('_months')?' 个月':''):''}</b><span className="ud-attr-status"><small>{r?.status??attributeStatus(a)}</small><small>{(a.latest?.effective_at??data.reviewedAt??'').slice(0,10)}</small></span></summary>
      <p>{f.meaning}</p><p>{f.scale}</p>{f.review_when&&<p>复核条件 · {f.review_when}</p>}
      {a.applied&&<p>当前状态 · {attributeStatus(a)}。现值依据 · {time(a.applied.effective_at)} · {a.applied.reason} <button className="ud-link" onClick={()=>open(a.applied!.source_path)}>查看来源</button></p>}
      {r&&<p>最近访谈 · {r.status} · {r.reason} {r.refs?.map(ref=><button className="ud-link" key={ref} onClick={()=>open('reviews/interview-result.json',ref)}>{ref}</button>)}</p>}
      {a.latest&&a.latest.decision!=='applied'&&<p>最近记录 · {a.latest.reason} <button className="ud-link" onClick={()=>open(a.latest!.source_path)}>查看记录</button></p>}</details>;
    })}{!attrs.length&&<p>没有匹配的属性。</p>}</div>:
      <div className="ud-grid">{cards.map(c=><article className="ud-card" key={c.id}><small>{c.id} · {c.position?.label??'倾向卡'}</small><h4>{c.title}</h4><p>{c.reading}</p>
        {c.notes?.map((n,i)=><small key={i}>{n}</small>)}{c.review&&<><p>{c.review.text}</p>{c.review.source&&<button className="ud-link" onClick={()=>open(c.review!.source!)}>查看卡片依据</button>}</>}</article>)}{!cards.length&&<p>暂无匹配的倾向卡。</p>}</div>}
  </>;
}
function Portfolio({data,open,research,initialView}:{initialView:string;data:Library;open:OpenFile;research:(q:string)=>void}){
  const [tab,setTab]=useState(initialView||'持仓'),[live,setLive]=useState<Account|null>(null),[err,setErr]=useState('');
  const accounts=tab==='工作台账本'?(live?[live]:[]):data.holdings.accounts??[];
  useEffect(()=>{if(tab!=='工作台账本')return;let active=true;
    desk<Account>('user-library/ledger','POST',{}).then(v=>{if(active)setLive(v);}).catch(e=>{if(active)setErr(e.message);});
    return()=>{active=false;};},[tab]);
  const trades=data.files.find(f=>f.path==='portfolio/trades.sqlite');
  return <><div className="ud-tools ud-switch">{['持仓','关注','成交','工作台账本'].map(t=><button aria-pressed={tab===t} key={t} onClick={()=>setTab(t)}>{t}</button>)}</div>
    {tab==='关注'?<><button onClick={()=>csv('关注股票',['代码','名称','加入日期','来源','备注'],data.watchlist.map(p=>[p.code,p.name,p.addedAt,p.source,p.note]))}>导出当前列表</button>
      {data.watchlist.map(p=><div className="ud-item" key={p.code}><div><strong>{p.name} {p.code}</strong><small>{time(p.addedAt)} · {display(p.source)}</small>{p.note&&<p>{p.note}</p>}</div><button onClick={()=>research(p.name||p.code)}>关联研究</button></div>)}{!data.watchlist.length&&<p>尚无关注股票。</p>}</>:
    tab==='成交'?trades?<DataReader file={trades} open={open} embedded/>:<p>尚无成交记录文件。</p>:
    <>{tab==='持仓'&&<p>实盘覆盖{display(data.holdings.live_coverage??'unknown')} · 用户库保存的账户快照</p>}
      {tab==='工作台账本'&&<p>{err||'工作台当前登记的持仓 · 此账本单独读取，整库导出包含用户库内的快照。'}</p>}
      {accounts.map(a=><article className="ud-card" key={a.id}><div className="ud-row"><h4>{display(a.mode)}账户 · {a.id}</h4><button onClick={()=>csv('账户持仓',['代码','名称','数量','成本价','权重','快照日期'],a.positions.map(p=>[p.code,p.name,p.qty,p.cost_price,p.weight_pct??p.weight,a.as_of]))}>导出当前列表</button></div>
        <small>{a.as_of?'快照 '+a.as_of:a.updated_at?'更新 '+time(a.updated_at):'快照日期未知'} · {a.positions.length} 只</small>
        {a.source!=null&&<details><summary>数据来源</summary><JsonView value={a.source}/></details>}
        <div className="ud-table"><table><thead><tr>{['证券','数量','成本价','权重','研究'].map(n=><th key={n}>{n}</th>)}</tr></thead>
          <tbody>{a.positions.map(p=><tr key={p.code}><td><strong>{p.name}</strong><small>{p.code}</small></td><td>{p.qty??'—'}</td><td>{p.cost_price??'—'}</td><td>{p.weight_pct!=null?p.weight_pct+'%':p.weight??'—'}</td><td><button className="ud-link" onClick={()=>research(p.name||p.code)}>查看</button></td></tr>)}</tbody></table></div></article>)}
      {!accounts.length&&<p>{tab==='工作台账本'&&!err?'正在读取账本…':'尚无账户快照。'}</p>}</>}
  </>;
}

export type ArticleFilter={query:string;category:string};
function Wiki({data,open,filter,change}:{data:Library;open:OpenFile;filter:ArticleFilter;change:(f:ArticleFilter)=>void}){
  const [found,setFound]=useState<string[]|null>(null),[err,setErr]=useState('');
  const articles=data.files.filter(f=>f.path.startsWith('wiki/')&&f.kind==='markdown');
  const categories=[...new Set(data.directories.filter(d=>/^wiki\/[^/]+$/.test(d)).map(d=>d.split('/')[1]!))];
  useEffect(()=>{let active=true;setFound(null);setErr('');if(!filter.query.trim())return;
    const timer=setTimeout(()=>{desk<string[]>('user-library/search','POST',{query:filter.query}).then(v=>{if(active)setFound(v);}).catch(e=>{if(active)setErr(e.message);});},180);
    return()=>{active=false;clearTimeout(timer);};},[filter.query]);
  const list=articles.filter(f=>(!filter.category||f.path.startsWith('wiki/'+filter.category+'/'))&&(!filter.query.trim()||found?.includes(f.path)));
  return <><div className="ud-tools"><input type="search" value={filter.query} placeholder="搜索文章标题或正文" aria-label="搜索知识库" onChange={e=>change({...filter,query:e.target.value})}/>
    <select value={filter.category} aria-label="知识库分类" onChange={e=>change({...filter,category:e.target.value})}><option value="">全部分类</option>{categories.map(c=><option key={c}>{c}</option>)}</select></div>
    {err&&<p role="alert">{err}</p>}<div className="ud-files">{list.map(f=><button key={f.path} onClick={()=>open(f.path)}><span><small>{f.path.split('/')[1]}</small><strong>{f.label}</strong></span><small>{time(f.modified)}</small></button>)}</div>
    {!list.length&&<p>{filter.query.trim()&&found===null&&!err?'正在检索正文…':'没有匹配的文章。'}</p>}</>;
}
export function UserDataSection({group,data,open,filter,change,research,initialView}:{initialView:string;group:Group;data:Library;open:OpenFile;filter:ArticleFilter;change:(f:ArticleFilter)=>void;research:(q:string)=>void}){
  const files=data.files.filter(f=>f.groups.includes(group));
  if(group==='attributes')return <Attributes initialView={initialView} data={data} open={open}/>;
  if(group==='portfolio')return <Portfolio initialView={initialView} data={data} open={open} research={research}/>;
  if(group==='wiki')return <Wiki data={data} open={open} filter={filter} change={change}/>;
  if(group==='meetings')return <FileList files={[...files].sort((a,b)=>b.modified.localeCompare(a.modified))} open={open}/>;
  if(group==='sources')return <><FileList files={files.filter(f=>!f.path.startsWith('sources/'))} open={open}/>
    {[...data.sources].sort((a,b)=>b.at.localeCompare(a.at)).map(s=><div className="ud-item" key={s.path}><div><strong>{display(s.origin)||'归档来源'}</strong><small>{time(s.at)}</small>
      <code>{s.path}</code>{s.fields.length>0&&<p>关联属性 · {s.fields.map(k=>data.attributes.find(a=>a.key===k)?.definition.label??k).join('、')}</p>}{!!s.cards?.length&&<p>关联倾向卡 · {s.cards.join('、')}</p>}</div><button onClick={()=>open(s.path)}>查看依据</button></div>)}
    <FileList files={files.filter(f=>f.path.startsWith('sources/')&&!data.sources.some(s=>s.path===f.path))} open={open}/></>;
  const primary={preferences:'preferences/instructions.md',index:'user-index.md',memory:'recent-memory.md',other:''}[group];
  const first=files.find(f=>f.path===primary);
  return <>{first&&<DataReader key={first.modified} file={first} open={open} embedded/>}<FileList files={files.filter(f=>f!==first)} open={open}/>{!files.length&&<p>此栏目尚无文件。</p>}</>;
}
