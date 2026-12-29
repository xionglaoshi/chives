import {useEffect,useRef,useState} from 'react';
import {desk} from './deskApi';
import {Sources,StrategyReport,studio,studioLink,unreadable,type ReportInfo} from './StrategyReport';
import './IdeaPortal.css';

const draftKey='chives.ideas.draft.v1';
type Draft={url:string;notes:string};
type Old={id:string;title:string;revision:number};
const blank:Draft={url:'',notes:''};
function load():Draft{
 try{
   const value=JSON.parse(localStorage.getItem(draftKey)??'null');
   if(typeof value?.url==='string'&&typeof value.notes==='string')return value;
 }catch{/* local persistence unavailable */}
 return blank;
}
type Probe={platform:string;kind:string;characters:number};
const pct=(n:number)=>n.toFixed(2)+'%';
export function IdeaPortal({legacy}:{legacy:(item?:Old)=>void}){
 const [draft,set]=useState(load),[probe,mark]=useState<Probe|false>();
 const [busy,wait]=useState(''),[error,fail]=useState(''),[active,show]=useState<string>();
 const [reports,list]=useState<ReportInfo[]>([]),[old,previous]=useState<Old[]>([]);
 const [loading,pending]=useState(true);
 const lock=useRef(false);
 const url=draft.url.match(/https?:\/\/[^\s<>"，。！？、）】]+/i)?.[0]??draft.url.trim();
 const current=sessionStorage.getItem('chives.validation.current');
 useEffect(()=>{
   let alive=true;
   void Promise.allSettled([studio<{items:ReportInfo[]}>({action:'reports'}),desk<{items:Old[]}>('ideas','POST',{action:'list'})]).then(([works,prior])=>{
     if(!alive)return;
     if(works.status==='fulfilled')list(works.value.items);else fail('暂时无法读取研究看板，请刷新重试。');
     if(prior.status==='fulfilled')previous(prior.value.items);
     pending(false);
   });
   return ()=>{alive=false;};
 },[]);
 function edit(next:Draft){
   if(next.url!==draft.url)mark(undefined);
   fail('');set(next);
   try{if(next.url||next.notes)localStorage.setItem(draftKey,JSON.stringify(next));else localStorage.removeItem(draftKey);}
   catch{fail('当前浏览器无法保存草稿，请勿刷新。');}
 }
 async function run(action:'probe'|'start'|'fork'){
   if(lock.current)return;
   lock.current=true;wait(action);fail('');
   try{
     if(action==='fork'){
       const next=await studio<{id:string}>({action,reportId:active});
       location.hash=studioLink(next.id);return;
     }
     if(!url){mark(false);return;}
     if(!probe||action==='probe'){
       mark(undefined);
       try{mark(await studio<Probe>({action:'probe',url}));}catch{mark(false);return;}
     }
     if(action==='start'){
       const s=await studio<{id:string}>({action,mode:'validate',url,notes:draft.notes,background:true});
       if(!s.id)throw Error('会话未建立，已保留草稿。');
       sessionStorage.setItem('chives.validation.current',s.id);edit(blank);location.hash=studioLink(s.id);
     }
   }catch(e){fail(e instanceof Error?e.message:'请稍后重试。');}
   finally{wait('');lock.current=false;}
 }
 return <section className="idea-portal" aria-label="验证想法"><div>
  <header><h1>{active?<button onClick={()=>show(undefined)}>‹ 全部验证</button>:'验证想法'}</h1>
    {active?<button disabled={!!busy} className="idea-primary" onClick={()=>void run('fork')}>{busy?'正在打开…':'继续创建Bot'}</button>:
     <a className="idea-primary" href={studioLink()}>创建Bot</a>}</header>
  {error&&<p role="alert">{error}</p>}
  {active?<StrategyReport id={active}/>:<>
   <p className="idea-lead">把文章或视频里的交易规则放回过去三年，看看收益、回撤和每一笔成交。</p>
   <div className="idea-columns">
    <form onSubmit={e=>{e.preventDefault();void run('start');}}>
      <label htmlFor="idea-link">外部链接</label>
      <div className="idea-url"><input id="idea-link" type="text" inputMode="url" maxLength={4096} value={draft.url} autoComplete="off" disabled={!!busy}
       aria-invalid={probe===false} placeholder="粘贴文章或视频链接" onChange={e=>edit({...draft,url:e.target.value})}/>
       <button type="button" disabled={!!busy||!url} onClick={()=>void run('probe')}>{busy==='probe'?'测试中…':'测试可读性'}</button>
      </div>
      {probe!==undefined&&<div className="idea-probe" role={probe?'status':'alert'}><i aria-hidden="true">{probe?'✓':'×'}</i>
       {probe?probe.platform+' · '+probe.kind+' · '+probe.characters+' 字':unreadable}</div>}
      <label htmlFor="idea-notes">想法与测试要求 <small>选填</small></label>
      <textarea id="idea-notes" value={draft.notes} maxLength={5000} disabled={!!busy} placeholder="例如，按原文规则买入，单只仓位不超过 10%。请特别检查连续下跌时的表现。"
       onChange={e=>edit({...draft,notes:e.target.value})}/>
      <button className="idea-primary" disabled={!!busy||!url}>{busy==='start'?'正在读取并开始验证…':'开始验证'}</button>
      <small>草稿保存在本机。验证会将材料交给当前宿主分析，不会创建或公开 Bot。</small>
      <Sources/>
      <button type="button" className="idea-local" onClick={()=>legacy()} disabled={!!busy}>本机材料校对与样本研究 ›</button>
    </form>
    <section aria-label="验证历史"><h2>验证历史 <small>{reports.length+old.length}</small></h2>
     {current&&<a className="idea-history" href={studioLink(current)}>返回最近的验证会话 →</a>}
     {loading?<p>读取中…</p>:!reports.length&&!old.length?<div className="idea-empty">
       <svg width="66" height="56" viewBox="0 0 66 56" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="11" y="6" rx="6" width="44" height="44"/><path d="M19 39h28M19 29l9-8 7 6 11-12"/><circle cx="46" cy="15" r="2.3" fill="currentColor"/></svg>
       <b>还没有研究看板</b><p>完成一次验证后，随时可以回来查看结果，或沿用策略创建 Bot。</p>
     </div>:reports.map(r=><button className="idea-history" key={r.id} onClick={()=>show(r.id)}>
       <strong>{r.title}<span>→</span></strong><small>{r.origin} · {new Date(r.created).toLocaleDateString('zh-CN')}</small>
       <div><span>三年累计 <b>{pct(r.total)}</b></span><span>最大回撤 <b>{pct(r.dd)}</b></span></div>
     </button>)}
     {!!old.length&&<h3>早期研究</h3>}{old.map(item=><button className="idea-history" key={item.id} onClick={()=>legacy(item)}>{item.title} · v{item.revision}</button>)}
    </section>
   </div></>}
 </div></section>;
}
