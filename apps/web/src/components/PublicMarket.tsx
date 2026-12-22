import {ExecutionFields,ExecutionSummary,type Values} from './ExecutionFields';
import {BotHostStatus} from './HostNotice';
import {Fragment,useEffect,useMemo,useRef,useState} from 'react';
import {appPath} from '../appPath';
import {executionPolicy} from '@chives/server/combined';
import {MarketRules} from './MarketRules';
import {HitHistory} from './HitHistory';
import {RaceReport,rankingNote,type RankInfo} from './RaceReport';
import './PublicMarket.css';

const accountState=(s?:string)=>s==='running'?'模拟盘运行中':s==='paused'?'模拟盘已暂停':s==='archived'?'模拟盘已归档':s==='stopped'?'模拟盘已停止':'';
type Row=RankInfo&{status?:string;cursor?:number;seq:number;bot:string;uid:string;name:string;model:string;initial:number;cash:number;equity:number|null;holdings:number;fills:number;
 version:string;stamp:string;received:string;researching:number;return5?:number|null;hits?:number|null;hitsRank?:number;return5Rank?:number;
 parent?:{uid:string;bot:string;version:string}|null};
type Listing={bots:Row[];cursor:number;total?:number;legacy?:boolean;next?:number|null;offline?:boolean;dates?:string[];calendarThrough?:string;cachedAt?:string};
type Security={code:string;name:string};
type ModelUsage={model:string;calls:number;measured:number;tokens:number|null};
function UsageBreakdown({groups}:{groups:ModelUsage[]|null|undefined}){
 if(!groups?.length)return null;
 return <details className="pm-usage"><summary>模型与宿主用量明细</summary>
   <p className="pm-note">按回执标识累计，合并回执不拆分。未返回用量的调用不计入已知 Tokens。</p>
   {groups.map(g=><p key={g.model}>{g.model}　调用 {g.calls} 次　有用量 {g.measured} 次　{g.tokens==null?'用量未知':g.tokens.toLocaleString('zh-CN')+' Tokens'}</p>)}
 </details>;
}
type Detail={summary:Row;offline?:boolean;cachedAt?:string;versions:{seq:number;version:string;stamp:string}[];
 package:{guide:string;introduction:string;strategy:{title:string;rules:string;execution?:unknown;composite?:unknown;nativeParameters?:unknown;executor?:unknown;mechanical?:unknown;cadence?:unknown}};state:{
 valuation?:{day:string;generated:string;phase:"live"|"settled"}|null;hits?:(Security&{date:string;at:string})[];modelTokens?:number|null;modelUsage?:ModelUsage[]|null;researchPhase?:'opening'|'close'|null;research:Security[];positions:(Security&{shares:number;cost:number;close:number})[];
 trades:(Security&{shares:number;price:number;side:string;date:string;at:string;cost:number})[];curve:{date:string;equity:number|null}[]}};
const sharedVersion=/^chivesmcp:([a-z][a-z0-9_]{0,31})@(u_[0-9a-f]{32})\/([0-9a-f]{64})$/;
function ShareStrategy({value}:{value:string}){
 const [message,setMessage]=useState('');
 return <>
   <button type="button" onClick={async()=>{
     try{await navigator.clipboard.writeText(value);setMessage('已复制。可粘贴到创建会议交给总顾问改造，或在 Bot 市场搜索。');}
     catch{setMessage('请手动复制分享码，粘贴到 Bot 市场搜索框。');}
   }}>复制策略分享码</button>
   {message&&<div role="status">{message}<input readOnly aria-label="策略分享码" value={value} onFocus={e=>e.target.select()}/></div>}
 </>;
}
const identity=(r:Pick<Row,'bot'|'uid'>)=>r.bot+'@'+r.uid;
const short=(value:string)=>value.slice(0,8)+'…'+value.slice(-4);
const price=(n:number|null)=>n==null?'待核':n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const percent=(n:number|null|undefined)=>n==null?'样本不足':(n>0?'+':'')+(n*100).toFixed(2)+'%';
const tradingTime=(s:string)=>s.includes('T')&&Number.isFinite(Date.parse(s))?new Date(s).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):s;
const when=(d?:string)=>d?new Date(d).toLocaleString('zh-CN',{hour12:false}):'待同步';
function valuationLabel(v:Detail['state']['valuation']){
 if(!v)return '估值时点未提供';
 return v.day+' '+(v.phase==='live'?'盘中估值':'收盘结算')+' · 账本生成 '+when(v.generated);
}
class MissingRecord extends Error{}
async function api<T>(path:string,body?:unknown):Promise<T>{
 const r=await fetch(appPath('/api/chivesmcp/market/'+path),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
 const result=await r.json();
 if(result.error?.code==='market_missing')throw new MissingRecord(result.error.message);
 if(!r.ok)throw Error(result.error?.message??result.message??'暂时无法连接市场，请稍后重试。');
 return result;
}
const questions={risk:'怎样控制回撤？',entry:'为什么选择这些买点？',exit:'何时止盈或止损？',frequency:'如何设置调仓频率？',sources:'选股使用哪些数据？'};
const replies={review:'正在研究',planned:'计划补充说明',keep:'维持现有规则'};
type DiscussionData={topics:Record<string,{requests:number;reply:keyof typeof replies|null}>};
function Discussion({author,bot,version,owner}:{author:string;bot:string;version:string;owner:string}){
 const [data,set]=useState<DiscussionData>(),[busy,pending]=useState(false),[message,note]=useState('');
 async function load(topic?:string,choice?:string){
   if(busy)return;
   pending(true);note('');
   const target={author,bot,version};
   try{
     set(await api<DiscussionData>('discussion'+(topic?'':'?'+new URLSearchParams(target)),topic?{...target,topic,choice}:undefined));
     if(topic)note(choice==='remove'?'已撤回本人操作。':choice==='ask'?'已计入提问，同一用户只计一次。':'作者回应已公开。');
   }catch{note('未获取交流结果，请刷新核对。');}
   finally{pending(false);}
 }
 return <details className="pm-discussion" onToggle={e=>{if(e.currentTarget.open&&!data)void load();}}>
   <summary>策略问答 · {short(version)}</summary>
   <p>公开提问人数和作者回应，隐藏提问者 ID。每人每题只计一次，随时可撤回。</p>
   <button disabled={busy} onClick={()=>void load()}>刷新问答</button>
   {message&&<p role="status">{message}</p>}
   {data&&Object.entries(questions).map(([topic,title])=>{
     const row=data.topics[topic];
     return <section key={topic} aria-label={title}>
       <strong>{title}</strong> {row?.requests??0} 人提问 · {row?.reply?replies[row.reply]:'待作者回应'}
       {owner&&<div className="pm-actions">
         {(author===owner?Object.entries(replies):[['ask','我也想问']] as const).map(([key,label])=>
           <button key={key} disabled={busy} onClick={()=>void load(topic,key)}>{label}</button>)}
         <button disabled={busy} onClick={()=>void load(topic,'remove')}>{author===owner?'撤回回应':'撤回我的提问'}</button>
       </div>}
     </section>;
   })}
 </details>;
}
const researchLabel=(phase?:string|null)=>phase==='opening'?'上报时正在盘前调研':phase==='close'?'上报时正在收盘调研':'最近调研';
type Update=Pick<Detail['state'],'valuation'|'researchPhase'|'research'|'positions'|'trades'|'modelTokens'|'modelUsage'>&
 Pick<Row,'status'|'version'|'model'|'stamp'|'received'|'cash'|'equity'>&{seq:number};
export function TradeHistory({trades}:{trades:Detail['state']['trades']}){
 const size=30;
 const [query,search]=useState(''),[side,choose]=useState('');
 const [view,move]=useState<{page:number;limit:number}|null>(null);
 const limit=Math.min(view?.limit??trades.length,trades.length);
 const rows=useMemo(()=>{
   const key=query.trim().toLowerCase();
   const result:number[]=[];
   for(let i=limit-1;i>=0;i--){
     const t=trades[i]!;
     if(side&&t.side!==side)continue;
     if(!key||t.date.includes(key)||t.code.toLowerCase().includes(key)||t.name.toLowerCase().includes(key))result.push(i);
   }
   return result;
 },[trades,limit,query,side]);
 if(!trades.length)return <p>尚无模拟成交。</p>;
 const pages=Math.ceil(rows.length/size),page=Math.max(0,Math.min(view?.page??0,pages-1));
 const go=(index:number)=>move(index>0?{page:index,limit}:null);
 return <div className="pm-trades">
   <div className="pm-actions">
     <input type="search" aria-label="搜索成交" placeholder="股票名称、代码或日期" value={query}
       onChange={e=>{search(e.target.value);move(null);}}/>
     <select aria-label="成交方向" value={side} onChange={e=>{choose(e.target.value);move(null);}}>
       <option value="">全部方向</option><option>买入</option><option>卖出</option>
     </select>
     <span role="status">{rows.length} 笔{pages>0&&' · 第 '+(page+1)+' / '+pages+' 页'}</span>
     {limit<trades.length&&<button onClick={()=>move(null)}>新增 {trades.length-limit} 笔，回到最新</button>}
   </div>
   {pages>1&&<div className="pm-actions">
     <button disabled={!page} onClick={()=>go(0)}>最新</button>
     <button disabled={!page} onClick={()=>go(page-1)}>上一页</button>
     <button disabled={page+1===pages} onClick={()=>go(page+1)}>下一页</button>
     <button disabled={page+1===pages} onClick={()=>go(pages-1)}>最早</button>
   </div>}
   {!rows.length&&<p>没有符合条件的模拟成交。</p>}
   {rows.slice(page*size,(page+1)*size).map(i=>{
     const x=trades[i]!;
     return <p key={i}>{x.date}　{tradingTime(x.at)}　{x.side} {x.name}（{x.code}）　{x.shares} 股 × {price(x.price)}　费用 {price(x.cost)}</p>;
   })}
 </div>;
}
function History({row,disabled,inspectVersion}:{row:Row;disabled:boolean;inspectVersion:(version:string)=>void}){
 const [batch,set]=useState<Update[]>([]);
 const oldest=batch.at(-1)?.seq,next=oldest&&oldest>1?oldest:null;
 const [problem,fail]=useState(''),[busy,wait]=useState(false),[offline,stale]=useState(false);
 const pending=useRef(0),paging=useRef(0);
 const [failedPage,setFailedPage]=useState<{before:number;message:string}>();
 const [readingPage,setReadingPage]=useState(false);
 async function load(before?:number){
  const channel=before===undefined?pending:paging;
  const serial=++channel.current;
  if(before===undefined){wait(true);fail('');}
  else setReadingPage(true);
  try{
   const data=await api<{items:Update[];next:number|null;offline?:boolean}>(
      'bots/'+row.uid+'/'+row.bot+'/history'+(before?'?before='+before:'?refresh=1'));
   if(serial!==channel.current)return;
   const head=data.items[0]?.seq,tail=data.items.at(-1)?.seq;
   if(!before&&data.offline&&oldest){stale(true);return;}
   if(!head||!tail||!Number.isSafeInteger(head)||tail<1||
      (before!==undefined&&head!==before-1)||
      data.items.some((item,i)=>item.seq!==head-i)||data.next!==(tail>1?tail:null)){
     throw Error('上报记录序号不连续，已保留当前记录，请重试。');
   }
   // A burst may exceed one page. Keep expanded older reports keyed by sequence.
   set(items=>{
     const merged=new Map(items.map(item=>[item.seq,item]));
     for(const item of data.items)if(!merged.has(item.seq))merged.set(item.seq,item);
     return [...merged.values()].sort((a,b)=>b.seq-a.seq);
   });
   if(before===undefined)stale(Boolean(data.offline));
   else{
     setFailedPage(undefined);
     if(data.offline)stale(true);
   }
  }catch(e){
   if(serial!==channel.current)return;
   if(before===undefined)fail((e as Error).message);
   else setFailedPage({before,message:(e as Error).message});
  }finally{
   if(serial===channel.current)(before===undefined?wait:setReadingPage)(false);
  }
 }
 useEffect(()=>()=>{paging.current++;},[]);
 useEffect(()=>{void load();return ()=>{pending.current++;};},[row.uid,row.bot,row.seq]);
 useEffect(()=>{
   if(busy||(!offline&&!problem))return;
   const resume=()=>{if(!document.hidden)void load();};
   const retry=setInterval(resume,10000);
   window.addEventListener('online',resume);
   return ()=>{clearInterval(retry);window.removeEventListener('online',resume);};
 },[busy,offline,problem]);
 useEffect(()=>{
   if(readingPage||!failedPage)return;
   const resume=()=>{if(!document.hidden)void load(failedPage.before);};
   const retry=setInterval(resume,10000);
   window.addEventListener('online',resume);
   return ()=>{clearInterval(retry);window.removeEventListener('online',resume);};
 },[readingPage,failedPage]);
 return <div className="pm-history">
   <p className="pm-note">以服务器收到的顺序排列。展开可看当时持仓、调研及本次新增成交。</p>
   {offline&&<p>离线缓存</p>}
   {problem&&<p role="alert">{problem}</p>}
   {failedPage&&!readingPage&&<p role="alert">{failedPage.message} <button onClick={()=>void load(failedPage.before)}>重试第 {failedPage.before-1} 次及更早记录</button></p>}
   {batch.map((x,index)=>{
     const before=batch[index-1]?.seq;
     return <Fragment key={x.seq}>
     {before&&before>x.seq+1&&<button disabled={readingPage} onClick={()=>void load(before)}>
       补读中间 {before-x.seq-1} 次上报
     </button>}
     <details><summary>第 {x.seq} 次 · {when(x.received)}{accountState(x.status)&&" · "+accountState(x.status)}　资产 {price(x.equity)}　持仓 {x.positions.length}　新增成交 {x.trades.length}</summary>
     <p>{valuationLabel(x.valuation)} · 客户端上报 {when(x.stamp)}　版本 {short(x.version)}　{ x.model }　{x.modelTokens==null?'用量未知':'全部模型已知累计 '+x.modelTokens.toLocaleString('zh-CN')+' Tokens'}</p>
     <button type="button" className="link-button" disabled={disabled} onClick={()=>inspectVersion(x.version)}>查看当时策略</button>
     <UsageBreakdown groups={x.modelUsage}/>
     <p>现金 {price(x.cash)}　{researchLabel(x.researchPhase)} {x.research.map(i=>i.name+' '+i.code).join('、')||'暂无'}</p>
     {x.positions.map((p,i)=><p key={i}>{p.name} {p.code}　{p.shares} 股　成本 {price(p.cost)}　标记价 {price(p.close)}</p>)}
     {x.trades.length>30?<TradeHistory trades={x.trades}/>:x.trades.map((t,i)=><p key={i}>{t.date} {tradingTime(t.at)}　{t.side} {t.name} {t.shares} 股 × {price(t.price)}</p>)}
   </details></Fragment>;})}
   {busy||readingPage?<p>正在读取上报记录…</p>:next?<button onClick={()=>void load(next)}>继续读取</button>:null}
   {problem&&!busy&&<button onClick={()=>void load()}>重试最新记录</button>}
 </div>;
}
type LocalAccount={id:string;name:string;archived:boolean;href:string};
export function PublicMarket({race,enter,accounts}:{race:boolean;enter:(s:string)=>void;accounts?:LocalAccount[]}){

 const [limits,setLimits]=useState<Values>({});
 const [list,setList]=useState<Listing>(),[detail,open]=useState<Detail>(),[owner,setOwner]=useState(''),[name,setName]=useState('');
 const [query,search]=useState(''),[kind,select]=useState<'return5'|'hits'>('return5');
 const [error,report]=useState(''),[loading,setLoading]=useState(false),[clone,showClone]=useState(false);
 const [version,setVersion]=useState(''),receipts=useRef(new Map<string,string>()),seq=useRef(0),fetchId=useRef(0);
 const [page,show]=useState(0);
 const [pair,rememberPair]=useState<string[]>([]);
 const refreshing=useRef(false);
 const complete=useRef(false);
 const legacy=useRef(false);
 const loadedCount=useRef(0);
 const loadedCursor=useRef<number|undefined>(undefined);
 const [pinned,pin]=useState(false);
 const [syncError,syncFail]=useState('');
 async function refresh(force=false){
   const id=++fetchId.current;
   refreshing.current=true;
   try{
     const value=await api<Listing>((race?'rankings':'bots')+(force?'?refresh=1':''));
     if(id!==fetchId.current)return;
     if(loadedCursor.current!==undefined&&(!Number.isSafeInteger(value.cursor)||value.cursor<loadedCursor.current))
       throw Error('收到较早的榜单或无效版本，保留当前数据，稍后重试。');
     if(!race&&complete.current&&loadedCursor.current===value.cursor&&legacy.current===Boolean(value.legacy)&&
        (value.total===undefined||value.total===loadedCount.current)){
       setList(old=>old?{...old,cachedAt:value.cachedAt??old.cachedAt??'',offline:Boolean(value.offline)}:value);
       report('');return;
     }
     function display(next?:number|null){
       if(complete.current&&next)return;
       const page={...value,bots:[...value.bots],next:next??null};
       loadedCursor.current=value.cursor;
       setList(old=>next&&old&&old.cursor===page.cursor&&old.bots.length>page.bots.length?old:page);
     }
     display(value.next);
     const seen=new Set(value.bots.map(identity));
     const cursors=new Set<number>();
     let next=value.next;
     while(!race&&next&&id===fetchId.current&&!cursors.has(next)){
       cursors.add(next);
       const more=await api<Listing>('bots?before='+next+'&snapshot='+value.cursor);
       if(id!==fetchId.current)return;
       if(more.cursor!==value.cursor||more.total!==value.total||more.legacy!==value.legacy)throw Error('市场分页版本不一致，稍后重新读取。');
       for(const row of more.bots)if(!seen.has(identity(row))){value.bots.push(row);seen.add(identity(row));}
       next=more.next;
       value.offline=Boolean(value.offline||more.offline);
       display(next);
     }
     if(!next){legacy.current=Boolean(value.legacy);loadedCount.current=value.bots.length;complete.current=true;loadedCursor.current=value.cursor;report('');}
     else report('市场分页未完成，请刷新后再试。');
   }catch(e){if(id===fetchId.current)report((e as Error).message);}
   finally{if(id===fetchId.current)refreshing.current=false;}
 }
 useEffect(()=>{
   void api<{uid:string}>('status').then(r=>setOwner(r.uid)).catch(()=>{});
 },[]);
 const uid=detail?.summary.uid,bot=detail?.summary.bot;
 async function updateDetail(){
   if(!uid||!bot||loading||refreshing.current)return;
   const id=++seq.current;
   refreshing.current=true;
   try{
     const cursor=detail?.summary.cursor;
     const prefix=detail?.state.trades;
     const fills=prefix?.length&&prefix.length===detail?.summary.fills?'&fills='+prefix.length+'&version='+encodeURIComponent(version):'';
     const result=await api<(Detail&{appendTo?:number})|{unchanged:number;cachedAt?:string;offline:boolean}>(
       'bots/'+uid+'/'+bot+'?refresh=1'+(cursor?'&known='+cursor+fills:''));
     if(id!==seq.current)return;
     if('unchanged' in result){
       if(!cursor||cursor!==result.unchanged)throw Error('刷新回执不匹配');
       syncFail('');
       open(old=>old&&old.summary.cursor===cursor?{...old,offline:result.offline,cachedAt:result.cachedAt??old.cachedAt??''}:old);
       return;
     }
     if(result.summary.uid!==uid||result.summary.bot!==bot)throw Error('返回的 Bot 身份不符');
     if('appendTo' in result){
       if(!cursor||!prefix||result.appendTo!==cursor||
          !result.summary.cursor||result.summary.cursor<=cursor||result.summary.seq<=detail!.summary.seq||
          !Array.isArray(result.state.trades)||prefix.length+result.state.trades.length!==result.summary.fills)
         throw Error('历史成交与当前记录不符');
       if(!result.package){
         if(!version||version!==result.summary.version)throw Error('策略版本不匹配');
         result.package=detail!.package;
       }
       result.state.trades=prefix.concat(result.state.trades);
       delete result.appendTo;
     }
     if(result.summary.seq<(detail?.summary.seq??0)){
       syncFail('收到较早的记录，保留当前数据，稍后重试。');return;
     }
     syncFail('');
     if(pinned||clone){
       open({...result,package:detail!.package});
     }else{
       open(result);setVersion(result.summary.version);
     }
   }catch(e){
     if(id!==seq.current)return;
     if(e instanceof MissingRecord){open(undefined);showClone(false);syncFail('');setList(undefined);complete.current=false;loadedCursor.current=undefined;report(e.message);}
     else syncFail('暂时无法更新，保留当前记录，稍后重试。');
   }
   finally{if(id===seq.current)refreshing.current=false;}
 }
 useEffect(()=>{
   if(!uid)void refresh();
   return ()=>{fetchId.current++;seq.current++;refreshing.current=false;};
 },[race,uid,bot]);
 useEffect(()=>{
   const tick=()=>{
     if(document.hidden||refreshing.current)return;
     if(uid)void updateDetail();else void refresh();
   };
   const id=setInterval(tick,10000);
   const resume=()=>{
     if(document.hidden||refreshing.current)return;
     if(uid)void updateDetail();else void refresh(true);
   };
   window.addEventListener('online',resume);
   document.addEventListener('visibilitychange',tick);
   return ()=>{clearInterval(id);window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',tick);};
 },[race,uid,bot,pinned,clone,version,loading,detail?.summary.seq]);
 async function inspect(r:Pick<Row,'uid'|'bot'>,ver='',fromHistory=false,shared=false){
   const id=++seq.current;refreshing.current=false;setLoading(true);report('');showClone(false);setName('');setLimits({});
   try{
     const result=await api<Detail>('bots/'+r.uid+'/'+r.bot+(ver?'/'+ver:'')+'?refresh=1');
     if(id===seq.current){
       if(result.summary.uid!==r.uid||result.summary.bot!==r.bot)throw Error('返回的 Bot 身份不符');
       if(shared&&(
           !result.versions.some(x=>x.version===ver)||!result.package)){
         throw Error('返回记录与分享码不符，请核对作者、Bot 和策略版本。');
       }
       if(detail&&identity(detail.summary)===identity(r)&&result.summary.seq<detail.summary.seq){
         if(!ver)throw Error('最新策略暂时不可用，请稍后重试。');
         open({...detail,package:result.package,offline:true});
       }else open(result);
       pin(Boolean(ver));syncFail('');setVersion(ver||result.summary.version);if(fromHistory)show(3);else if(!detail)show(race&&kind==='hits'?5:0);
     }
   }catch(e){if(id===seq.current)report((e as Error).message);}finally{if(id===seq.current)setLoading(false);}
 }
 async function create(){
   if(!detail||loading||!clone)return;
   const id=++seq.current;
   refreshing.current=false;
   setLoading(true);report('');
   try{
     const row=detail.summary;
     const viewer=owner||(await api<{uid:string}>('status')).uid;
     if(!viewer||id!==seq.current)return;
     const execution=detail.package.strategy.execution?undefined:limits;
     if(execution&&!executionPolicy.safeParse(execution).success)throw Error('请填全仓位限制，单票不可高于总仓。');
     const key='chives.pendingClone.'+JSON.stringify([viewer,row.uid,row.bot,version,name.trim(),execution]);
     let requestId=receipts.current.get(key);
     try{
       const saved=sessionStorage.getItem(key);
       if(saved&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(saved))requestId=saved;
     }catch{/* Storage may be disabled in an embedded browser. */}
     requestId??=crypto.randomUUID();
     receipts.current.set(key,requestId);
     try{sessionStorage.setItem(key,requestId);}catch{/* Keep the in-memory receipt. */}
     const r=await api<{id:string}>('clone',{uid:row.uid,bot:row.bot,version,requestId,execution,...(name.trim()?{name:name.trim()}:{})});
     receipts.current.delete(key);
     try{if(sessionStorage.getItem(key)===requestId)sessionStorage.removeItem(key);}catch{/* No session storage. */}
     if(id===seq.current)enter(r.id);
   }catch(e){report((e as Error).message);}finally{setLoading(false);}
 }
 const sharing=!race&&query.trim().startsWith('chivesmcp:');
 const shared=sharing?sharedVersion.exec(query.trim()):null;
 const shareCode=detail?'chivesmcp:'+identity(detail.summary)+'/'+version:'';
 const rows=(list?.bots??[]).filter(r=>(r.name+' '+identity(r)+' '+r.model).toLowerCase().includes(query.toLowerCase().trim()));
 if(race)rows.sort((a,b)=>(b[kind]??-Infinity)-(a[kind]??-Infinity));
 const r=detail?.summary;
 const forks=r?list?.bots.filter(x=>x.parent&&identity(x.parent)===identity(r)&&x.parent.version===version):undefined;
 const standing=r&&race?list?.bots.find(item=>identity(item)===identity(r)&&item.seq===r.seq):undefined;
 const local=accounts?.find(a=>a.id===r?.bot&&r.uid===owner);
 const from=list?.dates?.[0],to=list?.dates?.at(-1);
 return <section className="public-market">
   <header><div>{detail&&<button className="link-button" disabled={clone&&loading} onClick={()=>{seq.current++;open(undefined);report('');setLoading(false);}}>‹ 返回{race?'榜单':'市场'}</button>}
   <h1>{r?.name??(race?'AI 大逃杀':'Bot 市场')}</h1></div>
   <button disabled={loading} onClick={()=>r?void updateDetail():void refresh(true)}>刷新</button></header>
   {error&&<p role="alert">{error}</p>}
   {(detail?detail.offline:list?.offline)&&<p role="status">当前显示本机缓存，读取时间 {when((detail??list)?.cachedAt)}。恢复连接后可刷新。</p>}
   {detail&&r?<div className="pm-details">
     {syncError&&<p role="status">{syncError}</p>}
     <p className="pm-id">{identity(r)} {accountState(r.status)} · 最近模型或宿主 {r.model} · {detail.state.modelTokens==null?'宿主未提供用量':'全部模型已知累计 '+detail.state.modelTokens.toLocaleString('zh-CN')+' Tokens'}</p>
     <p className="pm-note">{valuationLabel(detail.state.valuation)} · 客户端上报 {when(r.stamp)} · 服务器接收 {when(r.received)}</p>
     <p className="pm-note">公开数据每 10 秒更新。{(pinned||clone)&&<>当前策略固定为 {short(version)}，持仓和成交仍显示最新上报。{!clone&&<button className="link-button" onClick={()=>void inspect(r)}>跟随最新策略</button>}</>}</p>
     <div className="pm-actions">
       {sharedVersion.test(shareCode)&&<ShareStrategy key={shareCode} value={shareCode}/>}
       {r.uid===owner&&(!accounts||local&&!local.archived)&&<button onClick={()=>enter(r.bot)}>进入我的工作台</button>}
       {local&&<a href={local.href}>{local.archived?'查看归档账户':'管理模拟账户'}</a>}
       {r.uid===owner&&accounts&&!local&&<small>本机未找到原账本，请从用户数据备份恢复。</small>}
       <button className="primary" disabled={loading||clone} onClick={()=>{seq.current++;refreshing.current=false;showClone(true);}}>克隆此策略</button>
     </div>
     {!clone&&<Discussion key={shareCode} author={r.uid} bot={r.bot} version={version} owner={owner}/>}
     {clone&&<ExecutionSummary value={detail.package.strategy.execution}/>}
     {clone&&<MarketRules strategy={detail.package.strategy}/>}
     {clone&&<form onSubmit={e=>{e.preventDefault();void create();}}>
       <p className="pm-clone-version" role="status">将克隆选定版本 <strong title={version}>{short(version)}</strong>。{version!==r.version&&<>原作者{detail.offline?'缓存中的':'最近上报的'}版本为 <strong title={r.version}>{short(r.version)}</strong>。如需更换，请取消后重新选择。</>}</p>
       <p>新 Bot 独立建账，默认开启自动运行，受全部 Bot 的设置限制并消耗本机 Agent 额度。完整策略、调研标的及模拟交易将公开。原作者的持仓、战绩和数据商授权不会复制。</p>
    <BotHostStatus/>
       {!detail.package.strategy.execution&&<ExecutionFields value={limits} change={setLimits} disabled={loading}/>}
       <label>新名称<input disabled={loading} placeholder="3～10 个汉字，同名时必填" value={name} onChange={e=>setName(e.target.value)} pattern="\p{Script=Han}{3,10}" title="请填写 3～10 个汉字"/></label>
       <button disabled={loading} className="primary">克隆并公开</button>
       <button type="button" disabled={loading} onClick={()=>{if(version!==r.version)pin(true);showClone(false);}}>取消</button>
     </form>}
     <nav>{['经营概况','持仓与调研','历史成交','策略与版本','上报记录','涨停记录'].map((n,i)=><button key={n} aria-pressed={page===i} onClick={()=>show(i)}>{n}</button>)}</nav>
     {(page===0||page===3)&&<>
       {r.parent&&<p className="pm-id">克隆自 {identity(r.parent)} · {short(r.parent.version)}　<button className="link-button" disabled={loading||clone} onClick={()=>void inspect(r.parent!,r.parent!.version,true,true)}>查看克隆时的原策略</button></p>}
       {!!forks?.length&&<details><summary>从此版本克隆的公开 Bot（{forks.length}）</summary>
         {forks.map(x=><p className="pm-id" key={identity(x)}><button className="link-button" disabled={loading||clone} onClick={()=>void inspect(x,x.version,true,true)}>{x.name}</button>　{identity(x)}</p>)}
       </details>}
     </>}
     {page===0&&<>
       <div className="pm-facts">{[['模拟资产',price(r.equity)],['可用现金',price(r.cash)],['累计收益率',percent(r.equity==null?null:r.equity/r.initial-1)],['成交笔数',r.fills]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>
       {!clone&&<ExecutionSummary value={detail.package.strategy.execution}/>}
       {!clone&&<MarketRules strategy={detail.package.strategy}/>}
       {(detail.package.strategy.mechanical??detail.package.strategy.composite??detail.package.strategy.nativeParameters)!=null&&<small>作者说明</small>}
       <h2>{detail.package.strategy.title}</h2><p>{detail.package.introduction}</p><p>{detail.package.strategy.rules}</p>

       <UsageBreakdown groups={detail.state.modelUsage}/>
     <h2>每日模拟资产</h2>{detail.state.curve.length?detail.state.curve.slice().reverse().map(x=><div key={x.date}>{x.date}　{price(x.equity)}</div>):<p>首个交易日结算后显示净值记录。</p>}
     </>}
     {page===1&&<><h2>模拟持仓</h2>{r.equity==null&&<p>估值待核，标记价可能沿用上次有效报价。</p>}{detail.state.positions.length?detail.state.positions.map(x=><p key={x.code}>{x.name}　{x.code}　{x.shares} 股　成本 {price(x.cost)}　标记价 {price(x.close)}</p>):<p>当前空仓。</p>}
     <h2>{researchLabel(detail.state.researchPhase)}</h2>{detail.state.research.length?detail.state.research.map((x,i)=><p key={i}>{x.name}　{x.code}</p>):<p>暂未上报调研股票。</p>}</>}
     {page===5&&<HitHistory key={identity(r)} hits={detail.state.hits} trades={detail.state.trades}
       dates={standing?list?.dates:undefined} score={standing?.hits}/>}
     {page===2&&<TradeHistory key={identity(r)} trades={detail.state.trades}/>}
     {page===4&&<History key={identity(r)} row={r} disabled={loading||clone} inspectVersion={v=>void inspect(r,v,true)}/>}
     {page===3&&<>
       <label>策略版本　<select disabled={clone||loading} value={version} onChange={e=>void inspect(r,e.target.value)}>
       {detail.versions.map(x=><option key={x.seq} value={x.version}>{when(x.stamp)} · {short(x.version)}</option>)}</select></label>
       {!clone&&<ExecutionSummary value={detail.package.strategy.execution}/>}
       {!clone&&<MarketRules strategy={detail.package.strategy}/>}
       {(detail.package.strategy.mechanical??detail.package.strategy.composite??detail.package.strategy.nativeParameters)!=null&&<h3>作者说明</h3>}
       <p>{detail.package.guide}</p>
       <details><summary>完整策略文件</summary><pre>{JSON.stringify(detail.package,null,2)}</pre></details>
     </>}
   </div>:<>
     <p className="pm-note">{race?'比较原模拟盘连续六个交易日的收盘记录。以最近有有效上报的交易日为准，缺报不计名次。非交易日和服务器收盘前收到的当日记录不计入。涨停按客户端观察到的持仓股票去重，同一只股票只计一次。按北京时间 09:25–11:30、13:00–15:00 的报价统计，须在触板前已成交并持有。':'查看全网用户的公开策略、研究进度与模拟交易。可克隆策略，独立经营。'}</p>
     {!race&&accounts&&accounts.length>0&&<details className="pm-local">
       <summary>本机模拟账户（{accounts.length}） · 暂停、归档与恢复</summary>
       <p>归档保留原账本和已公开记录。恢复后继续使用原账户。</p>
       {accounts.map(a=><a key={a.id} href={a.href}>
         <strong>{a.name}</strong> <small>{a.id}</small> {a.archived?'查看归档账户':'管理模拟账户'}
       </a>)}
     </details>}
     {race&&list?.calendarThrough&&<small>交易日历截至 {list.calendarThrough}，之后的记录待日历更新后计分。</small>}
     {race?<nav><button onClick={()=>select('return5')} aria-pressed={kind==='return5'}>近五日收益率</button>
       <button onClick={()=>select('hits')} aria-pressed={kind==='hits'}>持仓命中涨停数</button>
       {from&&to&&<small>{from} 至 {to}</small>}</nav>:<button type="button" onClick={()=>{location.hash='/settings?tab=strategies&create=fund';}}>创建基金 Bot</button>}
     {race&&list&&list.bots.length>0&&<RaceReport key={list.bots.length===1?'single':'pair'} bots={list.bots}
       dates={list.dates??[]} cursor={list.cursor} offline={Boolean(list.offline)} restore={pair} inspect={(row,ids)=>{rememberPair(ids);void inspect(row);}}/>}
     <form className="pm-toolbar" onSubmit={e=>{
       e.preventDefault();
       if(shared&&!loading)void inspect({bot:shared[1]!,uid:shared[2]!},shared[3]!,true,true);
     }}><input type="search" aria-label="搜索 Bot" placeholder={race?'搜索 Bot、用户 ID 或模型':'搜索 Bot、用户 ID、模型或粘贴分享码'} value={query} onChange={e=>search(e.target.value)}/>
       {sharing?<button type="submit" disabled={loading||!shared}>打开分享策略</button>:<small>{rows.length} 个 Bot · 本地上报</small>}</form>
     {sharing&&!shared&&<p role="status">分享码不完整，请重新复制包含版本号的完整分享码。</p>}
     {loading&&<p role="status">正在读取详情…</p>}
     {!list&&!error&&<p role="status">正在读取公开记录…</p>}
     {list?.next&&<p role="status">{error?'部分公开记录未能载入，请刷新重试。':'正在读取后续页面，搜索结果会继续更新。'}</p>}
     {!sharing&&list&&!list.next&&!rows.length&&<p>{query?'没有匹配的 Bot。':'还没有公开记录。创建自己的 Bot 后会自动同步。'}</p>}
     <div className="pm-grid">{rows.map(item=><button key={identity(item)} className="pm-card" onClick={()=>void inspect(item)}>
       <div><strong>{item.name}</strong>{item.uid===owner&&<small>我的</small>}
       <span>{race?(kind==='return5'?(item.return5==null?'样本不足':(item.return5>0?'+':'')+(item.return5*100).toFixed(4)+'%'):item.hits==null?'待核':item.hits+' 只'):percent(item.equity==null?null:item.equity/item.initial-1)}</span></div>
       <small>{race?(item[kind==='hits'?'hitsRank':'return5Rank']?'第 '+item[kind==='hits'?'hitsRank':'return5Rank']+' 名 · ':'未排名 · '):''}{short(item.uid)} · {item.model}</small>
       <div>调研 {item.researching}　持仓 {item.holdings}　成交 {item.fills}</div>
       {race&&rankingNote(item)&&<small>{rankingNote(item)}</small>}
       <small>{accountState(item.status)} 上报于 {when(item.stamp)}</small>
     </button>)}</div>
   </>}
 </section>;
}
