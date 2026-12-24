import Markdown from 'react-markdown';
import {botPortraitUrl} from './BotPortraitPicker';
import {ideasEnabled} from '../appPath';
import {MarketIdea} from './IdeaCard';
import {ExecutionFields,ExecutionSummary,type Values} from './ExecutionFields';
import {BotHostStatus} from './HostNotice';
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {appPath} from '../appPath';
import {executionPolicy} from '@chives/server/combined';
import {MarketRules} from './MarketRules';
import {HitHistory} from './HitHistory';
import {RaceReport,rankingNote,type RankInfo} from './RaceReport';
import './PublicMarket.css';

const accountState=(s?:string)=>s==='running'?'模拟盘运行中':s==='paused'?'模拟盘已暂停':s==='archived'?'模拟盘已归档':s==='stopped'?'模拟盘已停止':'';
type Row=RankInfo&{clones?:number;followers?:number;strategyTitle?:string;strategyKind?:"single"|"composite";portrait?:string;introduction?:string;nickname?:string;avatar?:string;avatarVersion?:string;provider?:string;metrics?:Record<string,number|null>;status?:string;cursor?:number;seq:number;bot:string;uid:string;name:string;model:string;initial:number;cash:number;equity:number|null;holdings:number;fills:number;
 version:string;stamp:string;received:string;researching:number;return5?:number|null;hits?:number|null;hitsRank?:number;return5Rank?:number;
 parent?:{uid:string;bot:string;version:string}|null};
type Listing={available?:string[];bots:Row[];cursor:number;total?:number;legacy?:boolean;next?:number|null;offline?:boolean;dates?:string[];calendarThrough?:string;cachedAt?:string};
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
 package:{portrait?:string;guide:string;introduction:string;strategy:{title:string;rules:string;execution?:unknown;composite?:unknown;nativeParameters?:unknown;executor?:unknown;mechanical?:unknown;cadence?:unknown}};state:{
 journal?:{orders:{name:string;code:string;side:string;budget:number;reason:string}[];transitions?:{to:string;effectiveDay:string}[]};valuation?:{day:string;generated:string;phase:"live"|"settled"}|null;hits?:(Security&{date:string;at:string})[];modelTokens?:number|null;modelUsage?:ModelUsage[]|null;researchPhase?:'opening'|'close'|null;research:Security[];positions:(Security&{shares:number;cost:number;close:number})[];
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
function HostLabel({row}:{row:Row}){
 const host=row.provider||'宿主未报告';
 const model=row.model===host?'模型未报告':row.model.replace(/^gpt-6\.3-astra$/i,'GPT-6.3 Astra');
 return <>{model}@{host}</>;
}
const percent=(n:number|null|undefined)=>n==null?'样本不足':(n>0?'+':'')+(n*100).toFixed(2)+'%';
const tradingTime=(s:string)=>s.includes('T')&&Number.isFinite(Date.parse(s))?new Date(s).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):s;
const when=(d?:string)=>d?new Date(d).toLocaleString('zh-CN',{hour12:false}):'待同步';
function valuationLabel(v:Detail['state']['valuation']){
 if(!v)return '估值时点未提供';
 return v.day+' '+(v.phase==='live'?'盘中估值':'收盘结算')+' · 账本生成 '+when(v.generated);
}
class MissingRecord extends Error{}
class MarketPageExpired extends Error{}
async function api<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
 const r=await fetch(appPath('/api/chivesmcp/market/'+path),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store',signal:signal??null});
 const result=await r.json();
 if(result.error?.code==='market_missing')throw new MissingRecord(result.error.message);
 if(result.error?.code==='market_page_changed')throw new MarketPageExpired(result.error.message);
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
type TradePage={seq:number;items:Detail['state']['trades'];next:number|null};
function SiteTradeHistory({row}:{row:Row}){
 const [query,search]=useState(''),[side,choose]=useState('');
 const [trail,move]=useState<number[]>([]);
 const [page,setPage]=useState<TradePage>(),[error,report]=useState('');
 const revision=useRef<number>();
 useEffect(()=>{
   let active=true;
   const delay=setTimeout(()=>{
     const params=new URLSearchParams({q:query.trim(),side,size:'20'});
     const before=trail.at(-1);
     if(before!==undefined&&revision.current!==undefined){
       params.set('before',String(before));
       params.set('seq',String(revision.current));
     }
     void api<TradePage>('site-trades/'+row.uid+'/'+row.bot+'?'+params).then(data=>{
       if(!active)return;
       revision.current=data.seq;
       setPage(data);
       report('');
     }).catch(error=>{
       if(!active)return;
       if(error instanceof MarketPageExpired&&trail.length){move([]);return;}
       setPage(undefined);
       report(error.message);
     });
   },query?250:0);
   return ()=>{active=false;clearTimeout(delay);};
 },[row.uid,row.bot,query,side,trail]);
 function reset(){move([]);setPage(undefined);report('');}
 return <div className="pm-trades">
   <div className="pm-actions">
     <input type="search" aria-label="搜索成交" placeholder="股票名称、代码或日期" maxLength={100}
       value={query} onChange={e=>{search(e.target.value);reset();}}/>
     <select aria-label="成交方向" value={side} onChange={e=>{choose(e.target.value);reset();}}>
       <option value="">全部方向</option><option>买入</option><option>卖出</option>
     </select>
     <button disabled={!page||!trail.length} onClick={()=>{move(trail.slice(0,-1));setPage(undefined);}}>上一页</button>
     <button disabled={page?.next==null} onClick={()=>{if(page?.next!=null){move([...trail,page.next]);setPage(undefined);}}}>下一页</button>
   </div>
   {!page&&<p role="status">{error||'正在读取成交…'}</p>}
   {page&&!page.items.length&&<p>没有符合条件的模拟成交。</p>}
   {page?.items.map((trade,i)=><p key={i}>{trade.date}　{tradingTime(trade.at)}　{trade.side} {trade.name}（{trade.code}）　{trade.shares} 股 × {price(trade.price)}　费用 {price(trade.cost)}</p>)}
 </div>;
}
function SiteHitHistory({row,dates,score}:{row:Row;dates:string[]|undefined;score:number|null|undefined}){
 const [data,setData]=useState<Pick<Detail['state'],'hits'|'trades'>>(),[error,report]=useState('');
 useEffect(()=>{
   let active=true;
   void api<Pick<Detail['state'],'hits'|'trades'>>('site-hits/'+row.uid+'/'+row.bot).then(value=>{
     if(active){setData(value);report('');}
   }).catch(error=>{if(active)report(error.message);});
   return ()=>{active=false;};
 },[row.uid,row.bot,row.seq]);
 if(!data)return <p role="status">{error||'正在读取涨停记录…'}</p>;
 return <HitHistory hits={data.hits} trades={data.trades} dates={dates} score={score}/>;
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
function CreatorUpdates({author,open}:{author:string;open:(row:Pick<Row,'uid'|'bot'>,version:string)=>void}){
 const [expanded,setExpanded]=useState(false);
 const [result,setResult]=useState<{updates:{uid:string;bot:string;version:string;seq:number;stamp:string;name:string;title:string}[]}|null>();
 useEffect(()=>{
   if(!expanded)return;
   const request=new AbortController();
   setResult(undefined);
   void api<NonNullable<typeof result>>('site-creator-updates?'+new URLSearchParams({author}),undefined,request.signal)
     .then(value=>{if(!request.signal.aborted)setResult(value);})
     .catch(()=>{if(!request.signal.aborted)setResult(null);});
   return ()=>request.abort();
 },[expanded,author]);
 return <details onToggle={event=>setExpanded(event.currentTarget.open)}>
   <summary>最近公开策略更新</summary>
   {expanded&&(result===undefined?<p role="status">正在读取策略更新…</p>:result===null?
     <p role="alert">策略更新暂不可用，请收起后重试。</p>:result.updates.length?
       <ul>{result.updates.map(row=><li key={identity(row)+'/'+row.seq}>
         <button onClick={()=>open(row,row.version)}>{row.name} · {row.title}</button>
         {' · '+when(row.stamp)}
       </li>)}</ul>:<p>该创作者暂无公开策略更新。</p>)}
 </details>;
}

function MarketIdeaTopic({open}:{open:(row:Pick<Row,'uid'|'bot'>,version:string)=>void}){
 const [expanded,setExpanded]=useState(false);
 const [trail,setTrail]=useState<string[]>([]);
 const before=trail.at(-1);
 const [result,setResult]=useState<{ideas:{uid:string;bot:string;version:string;name:string;card:{start:string;end:string;mode:'strict'|'estimate';all:{valid:number}}}[];next:string|null}|null>();
 useEffect(()=>{
   if(!expanded)return;
   const request=new AbortController();
   setResult(undefined);
   void api<NonNullable<typeof result>>('site-ideas'+(before?'?'+new URLSearchParams({before}):''),undefined,request.signal)
     .then(value=>{if(!request.signal.aborted)setResult(value);})
     .catch(()=>{if(!request.signal.aborted)setResult(null);});
   return ()=>request.abort();
 },[expanded,before]);
 return <details onToggle={event=>setExpanded(event.currentTarget.open)}>
   <summary>公开观点验证</summary>
   {expanded&&(result===undefined?<p role="status">正在读取公开研究…</p>:result===null?
     <p role="alert">公开研究暂不可用，请收起后重试。</p>:<>
     {result.ideas.length?
       <ul>{result.ideas.map(row=><li key={identity(row)}>
         <button onClick={()=>open(row,row.version)}>{row.name}</button>
         {' · '+(row.card.mode==='strict'?'盘口回放':'日线估算')+' · '+row.card.start+' 至 '+row.card.end+' · '+row.card.all.valid+' 个有效信号'}
       </li>)}</ul>:<p>此页暂无公开观点验证摘要。</p>}
     {(trail.length>0||result.next)&&<nav aria-label="公开观点验证分页">
       <button disabled={!trail.length} onClick={()=>setTrail(trail.slice(0,-1))}>上一页</button>
       <span>第 {trail.length+1} 页</span>
       <button disabled={!result.next} onClick={()=>{if(result.next)setTrail([...trail,result.next]);}}>下一页</button>
     </nav>}
   </>)}
 </details>;
}

function SiteSecurityPage({row,section}:{row:Row;section:'positions'|'research'}){
 type Item=Detail['state']['positions'][number];
 type Page={seq:number;total:number;phase?:string;items:Item[];next:number|null};
 const [data,setData]=useState<Page>();
 const [trail,setTrail]=useState<number[]>([]);
 const [error,setError]=useState('');
 const [retry,setRetry]=useState(0);
 const before=trail.at(-1);
 const latestSeq=before===undefined?row.seq:undefined;
 const snapshot=useRef<number>();
 useEffect(()=>{
   const request=new AbortController();
   const params=new URLSearchParams({size:'20'});
   if(before!==undefined&&snapshot.current!==undefined){
     params.set('before',String(before));
     params.set('seq',String(snapshot.current));
   }
   setData(undefined);
   setError('');
   void api<Page>('site-'+section+'/'+row.uid+'/'+row.bot+'?'+params,undefined,request.signal)
     .then(value=>{if(!request.signal.aborted){snapshot.current=value.seq;setData(value);}})
     .catch(error=>{
       if(request.signal.aborted)return;
       if(error instanceof MarketPageExpired&&before!==undefined){setTrail([]);return;}
       setError(error.message);
     });
   return ()=>request.abort();
 },[row.uid,row.bot,section,before,retry,latestSeq]);
 const positions=section==='positions';
 const title=positions?'模拟持仓':researchLabel(data?.phase);
 return <section>
   <h2>{title}</h2>
   {positions&&row.equity==null&&<p>估值待核，标记价可能沿用上次有效报价。</p>}
   {error?<p role="alert">{error} <button onClick={()=>setRetry(value=>value+1)}>重试</button></p>:
     !data?<p role="status">正在读取{title}…</p>:
       data.items.length?data.items.map((item,index)=><p key={item.code+'/'+index}>
         {item.name}　{item.code}{positions&&<>　{item.shares} 股　成本 {price(item.cost)}　标记价 {price(item.close)}</>}
       </p>):<p>{positions?'当前没有持仓':'没有正在调研的股票'}</p>}
   {data&&(trail.length>0||data.next!==null)&&<nav aria-label={title+'分页'}>
     <button disabled={!trail.length} onClick={()=>setTrail(trail.slice(0,-1))}>上一页</button>
     <span>第 {trail.length+1} 页 · {data.total} 项</span>
     <button disabled={data.next===null} onClick={()=>{if(data.next!==null)setTrail([...trail,data.next]);}}>下一页</button>
   </nav>}
 </section>;
}

function MarketHoldingConsensus(){
 const [expanded,setExpanded]=useState(false);
 const [query,setQuery]=useState('');
 const [stocks,setStocks]=useState<{code:string;name:string;bots:number;creators:number;buyBots?:number;sellBots?:number}[]>();
 const [tradeDay,setTradeDay]=useState<string|null>();
 const [error,report]=useState('');
 const [refresh,tick]=useState(0);
 useEffect(()=>{
   if(!expanded)return;
   let active=true;
   const timer=setTimeout(()=>{
     void api<{stocks:NonNullable<typeof stocks>;tradeDay?:string|null}>('site-holdings?'+new URLSearchParams({q:query.trim()}))
       .then(value=>{if(active){setStocks(value.stocks);setTradeDay(value.tradeDay);report('');}})
       .catch(error=>{if(active){setStocks(undefined);report(error.message);}});
   },query?250:0);
   return ()=>{active=false;clearTimeout(timer);};
 },[expanded,query,refresh]);
 return <details onToggle={event=>setExpanded(event.currentTarget.open)}>
   <summary>市场模拟持仓共识</summary>
   {expanded&&<>
     <p>按各 Bot 最近一次公开上报汇总，创作者按用户 ID 去重。数据为模拟持仓。</p>
     <div className="pm-actions">
       <input type="search" aria-label="搜索模拟持仓共识" placeholder="股票名称或代码" maxLength={100}
         value={query} onChange={event=>{setStocks(undefined);report('');setQuery(event.target.value);}}/>
       <button type="button" onClick={()=>{report('');tick(n=>n+1);}}>刷新</button>
     </div>
     {!stocks&&<p role="status">{error||'正在读取模拟持仓…'}</p>}
     {stocks?.length===0&&<p>暂无匹配的公开模拟持仓。</p>}
     {!!stocks?.length&&<div className="pm-market-table"><table>
       {tradeDay&&<caption>最近公开成交日期 {tradeDay}</caption>}
       <thead><tr><th scope="col">股票</th><th scope="col">持仓 Bot</th><th scope="col">独立创作者</th>{tradeDay&&<><th scope="col">买入 Bot</th><th scope="col">卖出 Bot</th></>}</tr></thead>
       <tbody>{stocks.map(row=><tr key={row.code}><th scope="row"><a href={'#/bots/market/'+encodeURIComponent('holding/'+row.code)}>{row.name} · {row.code}</a></th><td>{row.bots}</td><td>{row.creators}</td>{tradeDay&&<><td>{row.buyBots??0}</td><td>{row.sellBots??0}</td></>}</tr>)}</tbody>
     </table></div>}
   </>}
 </details>;
}

export function PublicMarket({race,enter,accounts,publicId,publicVersion,lineageId,creatorId,holdingCode,askAdvisor}:{holdingCode?:string|undefined;askAdvisor?:(draft:string)=>void;creatorId?:string|undefined;lineageId?:string|undefined;publicId?:string|undefined;publicVersion?:string|undefined;race:boolean;enter:(s:string)=>void;accounts?:LocalAccount[]}){

 const [limits,setLimits]=useState<Values>({});
 const [list,setList]=useState<Listing>(),[detail,open]=useState<Detail>(),[owner,setOwner]=useState(''),[name,setName]=useState('');
 const [query,search]=useState(''),[kind,select]=useState<'return5'|'hits'>('return5');
 const [error,report]=useState(''),[loading,setLoading]=useState(false),[clone,showClone]=useState(false);
 const [version,setVersion]=useState(''),receipts=useRef(new Map<string,string>()),seq=useRef(0),fetchId=useRef(0);
 const [page,show]=useState(0);
 const [pair,rememberPair]=useState<string[]>([]);
 const refreshing=useRef(false);
 const marketRequest=useRef<AbortController>();
 const [pageTrail,setPageTrail]=useState<number[]>([]);
 const marketPane=useRef<HTMLElement>(null);
 const origin=useRef<{hash:string;top:number}>();
 const returnHash=origin.current?.hash??'#/bots/market';
 const returningToOrigin=origin.current?.hash===location.hash;
 const [marketQuery,setMarketQuery]=useState('');
 const [marketSort,setMarketSort]=useState('annual');
 const [minePage,myPage]=useState(false);
 const [historyVisible,showHistory]=useState(false);
 const [filters,setFilters]=useState<Record<string,string>>({});
 const [comparison,setComparison]=useState<Pick<Row,'uid'|'bot'|'name'>[]>([]);
 function toggleComparison(row:Row){
   const id=identity(row);
   setComparison(previous=>previous.some(item=>identity(item)===id)
     ?previous.filter(item=>identity(item)!==id):[...previous,row].slice(-2));
 }
 const [onlyFollowed,setOnlyFollowed]=useState(false);
 const [follows,setFollows]=useState<Record<string,string>>(()=>{
   try{
     const saved=JSON.parse(localStorage.getItem('chives.market.follows')??'{}');
     return Object.fromEntries(Object.entries(saved).filter((entry):entry is [string,string]=>
       /^u_[a-f0-9]{32}\/[a-z][a-z0-9_]{0,31}$/.test(entry[0])&&typeof entry[1]==='string') );
   }catch{return {};}
 });
 const followIds=Object.keys(follows).join(',');
 async function toggleFollow(item:Pick<Row,'uid'|'bot'|'name'>){
   const key=item.uid+'/'+item.bot;
   const next={...follows};
   if(key in next||onlyFollowed)delete next[key];
   else{

     next[key]=item.name;
   }
   try{
     await api('follow',{author:item.uid,bot:item.bot,enabled:key in next});
     localStorage.setItem('chives.market.follows',JSON.stringify(next));
     setFollows(next);if(onlyFollowed)void refresh(true,[]);
     report('');
   }catch{report('关注未能同步，请检查连接后重试。');}
 }
 const [marketLayout,setMarketLayout]=useState<'cards'|'list'>('cards');
 const [pinned,pin]=useState(false);
 const [syncError,syncFail]=useState('');
 function acceptListing(value:Listing){
   if(list&&value.cursor<list.cursor){report('收到较早的榜单，保留当前页。');return false;}
   setList(value);report('');return true;
 }
 async function refresh(force=false,trail=pageTrail){
   const id=++fetchId.current;
   refreshing.current=true;
   try{
     const params=new URLSearchParams({q:marketQuery});
     if(race){
       const result=await api<Listing>('rankings'+(force?'?refresh=1':''));
       if(id===fetchId.current)acceptListing(result);
       return;
     }
     marketRequest.current?.abort();
     const controller=new AbortController();
     marketRequest.current=controller;
     const endpoint='site-page';
     params.set('limit',minePage?'20':'100');
     if(minePage&&!onlyFollowed){if(!owner){setList(undefined);report('请连接本机身份后查看我的 Bot。');return;}params.set('author',owner);}
     if(marketSort!=='latest')params.set('sort',marketSort);
     if(onlyFollowed)params.set('following','1');
     if(creatorId)params.set('author',creatorId);
     if(lineageId)params.set('parent',lineageId);
     if(holdingCode)params.set('holding',holdingCode);
     for(const [key,value] of Object.entries(filters))params.set(key,value);
     const before=trail.at(-1);
     if(before!==undefined&&list){
       params.set('before',String(before));
       params.set('revision',String(list.cursor));
     }
     if(!list){
       const cached=await api<Listing|null>(endpoint+'?'+params+'&cache=only',undefined,controller.signal).catch(()=>null);
       if(id!==fetchId.current)return;
       if(cached)setList(cached);
     }
     const value=await api<Listing>(endpoint+'?'+params,undefined,controller.signal);
     if(id!==fetchId.current)return;
     if(before!==undefined&&list&&value.cursor!==list.cursor){report('分页版本不一致，请刷新后重试。');return;}
     if(acceptListing(value))setPageTrail(trail);
   }catch(e){
     if(id!==fetchId.current)return;
     if(e instanceof MarketPageExpired&&trail.length&&!force){
       await refresh(true,[]);
       return;
     }
     report((e as Error).message);
   }
   finally{if(id===fetchId.current)refreshing.current=false;}
 }
 useEffect(()=>{
   if(race||query.trim().startsWith('chivesmcp:'))return;
   const timer=setTimeout(()=>setMarketQuery(query.trim()),250);
   return ()=>clearTimeout(timer);
 },[query,race]);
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
       'bots/'+uid+'/'+bot+'?refresh=1'+(race?'':'&compact=2')+(cursor?'&known='+cursor+fills:''));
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
     if(e instanceof MissingRecord){open(undefined);showClone(false);syncFail('');setList(undefined);setPageTrail([]);report(e.message);}
     else syncFail('暂时无法更新，保留当前记录，稍后重试。');
   }
   finally{if(id===seq.current)refreshing.current=false;}
 }
 useEffect(()=>{
   if(!uid&&!publicId)void refresh(false,!race&&returningToOrigin?pageTrail:[]);
   return ()=>{fetchId.current++;seq.current++;marketRequest.current?.abort();refreshing.current=false;};
 },[race,uid,bot,marketQuery,creatorId,onlyFollowed,onlyFollowed?followIds:null,publicId,lineageId,holdingCode,filters,marketSort,minePage,minePage?owner:null]);
 useEffect(()=>{
   const tick=()=>{
     if(document.hidden||refreshing.current)return;
     if(uid)void updateDetail();else if(!publicId)void refresh();
   };
   const id=setInterval(tick,race||uid?10000:30000);
   const resume=()=>{
     if(document.hidden||refreshing.current)return;
     if(uid)void updateDetail();else if(!publicId)void refresh(true);
   };
   window.addEventListener('online',resume);
   document.addEventListener('visibilitychange',tick);
   return ()=>{clearInterval(id);window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',tick);};
 },[race,uid,bot,pinned,clone,version,loading,detail?.summary.seq,marketQuery,pageTrail,list?.cursor,creatorId,onlyFollowed,followIds,publicId,lineageId,holdingCode,filters,marketSort,minePage,minePage?owner:null]);
 async function inspect(r:Pick<Row,'uid'|'bot'>,ver='',fromHistory=false,shared=false){
   const id=++seq.current;refreshing.current=false;setLoading(true);report('');showClone(false);setName('');setLimits({});
   try{
     const result=await api<Detail>('bots/'+r.uid+'/'+r.bot+(ver?'/'+ver:'')+'?refresh=1'+(race?'':'&compact=2'));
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
 function showLineage(row:Pick<Row,'uid'|'bot'>){
   setOnlyFollowed(false);
   search('');
   setMarketQuery('');
   setFilters({});
   open(undefined);
   location.hash='/bots/market/'+encodeURIComponent('lineage/'+row.uid+'/'+row.bot);
 }
 function visit(row:Pick<Row,'uid'|'bot'>,targetVersion?:string){
   if(race){void inspect(row);return;}
   if(!publicId)origin.current={hash:location.hash,top:marketPane.current?.scrollTop??0};
   location.hash='/bots/market/'+encodeURIComponent(row.uid+'/'+row.bot+(targetVersion?'/'+targetVersion:''));
 }
 useEffect(()=>{
   if(race)return;
   if(!publicId){
     seq.current++;
     open(undefined);
     setLoading(false);
     return;
   }
   const [uid,bot]=publicId.split('/');
   if(uid&&bot)void inspect({uid,bot},publicVersion,Boolean(publicVersion),Boolean(publicVersion));
   return ()=>{seq.current++;};
 },[race,publicId,publicVersion]);
 useLayoutEffect(()=>{
   if(race||!marketPane.current)return;
   if(publicId){
     marketPane.current.scrollTop=0;
   }else if(!detail&&origin.current){
     if(origin.current.hash===location.hash)marketPane.current.scrollTop=origin.current.top;
     origin.current=undefined;
   }
 },[race,publicId,Boolean(detail)]);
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
 const rows=(list?.bots??[]).filter(row=>!race||
   (row.name+' '+identity(row)+' '+row.nickname+' '+row.provider+' '+row.model).toLowerCase().includes(query.trim().toLowerCase()));
 if(race)rows.sort((a,b)=>(b[kind]??-Infinity)-(a[kind]??-Infinity));
 const r=detail?.summary;
 const forks=r?list?.bots.filter(x=>x.parent&&identity(x.parent)===identity(r)&&x.parent.version===version):undefined;
 const standing=r&&race?list?.bots.find(item=>identity(item)===identity(r)&&item.seq===r.seq):undefined;
 const local=accounts?.find(a=>a.id===r?.bot&&r.uid===owner);
 const from=list?.dates?.[0],to=list?.dates?.at(-1);
 return <section className="public-market" ref={marketPane}>
   <header><div>{(detail||publicId)&&<button className="link-button" disabled={clone&&loading} onClick={()=>{if(publicId){location.hash=returnHash;return;}seq.current++;open(undefined);report('');setLoading(false);}}>‹ 返回{race?'榜单':'市场'}</button>}
   {(!r||race)&&<h1>{r?.portrait&&<img width={40} height={40} alt="" src={botPortraitUrl(r.portrait)}/>} {r?.name??(race?'AI 大逃杀':lineageId?'直接衍生作品':creatorId?(list?.bots[0]?.nickname??'创作者')+' 的公开作品':holdingCode?'模拟持仓 · '+holdingCode:minePage?'我的':'Bot 市场')}</h1>}</div>
   {!race&&!r&&!creatorId&&!lineageId&&!holdingCode&&<button className="primary" onClick={()=>{myPage(!minePage);setMarketLayout("cards");setOnlyFollowed(false);setFilters({});search('');setMarketSort('annual');}}>{minePage?'返回市场':'我的'}</button>}
   {!race&&!r&&<button type="button" onClick={()=>{location.hash='/settings?tab=strategies&create=fund';}}>创建基金 Bot</button>}
   <button disabled={loading} onClick={()=>r?void updateDetail():void refresh(true)}>刷新</button></header>
   {error&&<p role="alert">{error}</p>}
   {(detail?detail.offline:list?.offline)&&<p role="status">当前显示本机缓存，读取时间 {when((detail??list)?.cachedAt)}。恢复连接后可刷新。</p>}
   {detail&&r&&!race?<><PortalDetail key={identity(r)} detail={detail} code={shareCode} followed={!!follows[r.uid+'/'+r.bot]} toggle={()=>void toggleFollow(r)}/>
     {syncError&&<p role="status">{syncError}</p>}
     <details onToggle={e=>showHistory(e.currentTarget.open)}><summary>上报记录与模型用量</summary>
       <UsageBreakdown groups={detail.state.modelUsage}/>
       {historyVisible&&<History key={identity(r)} row={r} disabled={loading} inspectVersion={v=>visit(r,v)}/>}
     </details>
     <details><summary>策略交流与来源</summary>
       <div className="pm-actions"><a href={creatorLink(r.uid)}>创作者的其他作品</a><button onClick={()=>showLineage(r)}>直接衍生作品</button>
       {r.parent&&<button onClick={()=>visit(r.parent!,r.parent!.version)}>查看原策略</button>}
       {local&&<button onClick={()=>enter(r.bot)}>进入我的工作台</button>}</div>
       {ideasEnabled&&<MarketIdea strategy={detail.package.strategy} author={r.uid} bot={r.bot} version={version}/>}
       <Discussion key={shareCode} author={r.uid} bot={r.bot} version={version} owner={owner}/>
     </details></>:detail&&r?<div className="pm-details">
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
     {ideasEnabled&&!clone&&<MarketIdea strategy={detail.package.strategy} key={"idea"+shareCode} author={r.uid} bot={r.bot} version={version}/>}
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
       {!race&&<div className="pm-actions">
         <button type="button" onClick={()=>showLineage(r)}>查看直接衍生作品</button>
         {r.parent&&<button type="button" onClick={()=>showLineage(r.parent!)}>查看同源衍生作品</button>}
       </div>}
       {r.parent&&<p className="pm-id">克隆自 {identity(r.parent)} · {short(r.parent.version)}　<button className="link-button" disabled={loading||clone} onClick={()=>{if(race)void inspect(r.parent!,r.parent!.version,true,true);else visit(r.parent!,r.parent!.version);}}>查看克隆时的原策略</button></p>}
       {!!forks?.length&&<details><summary>从此版本克隆的公开 Bot（{forks.length}）</summary>
         {forks.map(x=><p className="pm-id" key={identity(x)}><button className="link-button" disabled={loading||clone} onClick={()=>void inspect(x,x.version,true,true)}>{x.name}</button>　{identity(x)}</p>)}
       </details>}
     </>}
     {page===0&&<>
       <div className="pm-facts">{[['模拟资产',price(r.equity)],['可用现金',price(r.cash)],['累计收益率',percent(r.equity==null?null:r.equity/r.initial-1)],['成交笔数',r.fills]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>
       {!clone&&<ExecutionSummary value={detail.package.strategy.execution}/>}
       {!clone&&<MarketRules strategy={detail.package.strategy}/>}
       {(detail.package.strategy.mechanical??detail.package.strategy.composite??detail.package.strategy.nativeParameters)!=null&&<small>作者说明</small>}
       <h2>{detail.package.strategy.title}</h2><p>{r.introduction??detail.package.introduction}</p><p>{detail.package.strategy.rules}</p>

       <UsageBreakdown groups={detail.state.modelUsage}/>
     <h2>每日模拟资产</h2>{detail.state.curve.length?detail.state.curve.slice().reverse().map(x=><div key={x.date}>{x.date}　{price(x.equity)}</div>):<p>首个交易日结算后显示净值记录。</p>}
     </>}
     {page===1&&!race&&<>
       <SiteSecurityPage key={identity(r)+'/positions'} row={r} section="positions"/>
       <SiteSecurityPage key={identity(r)+'/research'} row={r} section="research"/>
     </>}
     {page===1&&race&&<><h2>模拟持仓</h2>{r.equity==null&&<p>估值待核，标记价可能沿用上次有效报价。</p>}{detail.state.positions.length?detail.state.positions.map(x=><p key={x.code}>{x.name}　{x.code}　{x.shares} 股　成本 {price(x.cost)}　标记价 {price(x.close)}</p>):<p>当前空仓。</p>}
     <h2>{researchLabel(detail.state.researchPhase)}</h2>{detail.state.research.length?detail.state.research.map((x,i)=><p key={i}>{x.name}　{x.code}</p>):<p>暂未上报调研股票。</p>}</>}
     {page===5&&race&&<HitHistory key={identity(r)} hits={detail.state.hits} trades={detail.state.trades} dates={standing?list?.dates:undefined} score={standing?.hits}/>}
     {page===5&&!race&&<SiteHitHistory key={identity(r)} row={r}
       dates={standing?list?.dates:undefined} score={standing?.hits}/>}
     {page===2&&race&&<TradeHistory key={identity(r)} trades={detail.state.trades}/>}
     {page===2&&!race&&<SiteTradeHistory key={identity(r)} row={r}/>}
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
     {!race&&minePage&&accounts&&accounts.length>0&&<details className="pm-local">
       <summary>本机模拟账户（{accounts.length}） · 暂停、归档与恢复</summary>
       <p>归档保留原账本和已公开记录。恢复后继续使用原账户。</p>
       {accounts.map(a=><a key={a.id} href={a.href}>
         <strong>{a.name}</strong> <small>{a.id}</small> {a.archived?'查看归档账户':'管理模拟账户'}
       </a>)}
     </details>}
     {race&&list?.calendarThrough&&<small>交易日历截至 {list.calendarThrough}，之后的记录待日历更新后计分。</small>}
     {race&&<nav><button onClick={()=>select('return5')} aria-pressed={kind==='return5'}>近五日收益率</button>
       <button onClick={()=>select('hits')} aria-pressed={kind==='hits'}>持仓命中涨停数</button>
       {from&&to&&<small>{from} 至 {to}</small>}</nav>}
     {race&&list&&list.bots.length>0&&<RaceReport key={list.bots.length===1?'single':'pair'} bots={list.bots}
       dates={list.dates??[]} cursor={list.cursor} offline={Boolean(list.offline)} restore={pair}
       inspect={(row,ids)=>{rememberPair(ids);void inspect(row);}}/>}
     {!race&&(minePage?<nav><button aria-pressed={!onlyFollowed} onClick={()=>setOnlyFollowed(false)}>我的 Bot</button><button aria-pressed={onlyFollowed} onClick={()=>setOnlyFollowed(true)}>我的关注</button></nav>:<nav className="portal-tabs">{Object.entries(boards).map(([k,[label]])=><button key={k} aria-pressed={marketSort===k} onClick={()=>setMarketSort(k)}>{label}</button>)}</nav>)}
     {!race&&marketSort==='limits'&&<small>同股同日只计一次，连续三天涨停计三次。仅统计触板前已持仓的记录。</small>}
     {!race&&marketSort==='drawdown'&&<small>仅计入有超过 180 个交易日记录的 Bot。</small>}
     <form className="pm-toolbar" onSubmit={e=>{
       e.preventDefault();
       if(shared&&!loading){
         const target={bot:shared[1]!,uid:shared[2]!};
         if(race)void inspect(target,shared[3]!,true,true);
         else visit(target,shared[3]!);
       }
     }}><input type="search" aria-label="搜索 Bot" placeholder={race?'搜索 Bot、用户 ID 或模型':'搜索 Bot、用户 ID、模型或粘贴分享码'} value={query} onChange={e=>search(e.target.value)}/>
       {!race&&!minePage&&Object.entries(facets).map(([key,choices])=><select key={key} aria-label={choices[0]?.[1]} value={filters[key]??''} onChange={e=>{const next={...filters};if(e.target.value)next[key]=e.target.value;else delete next[key];setFilters(next);}}>{choices.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>)}
       {sharing?<button type="submit" disabled={loading||!shared}>打开分享策略</button>:<small>{rows.length} 个 Bot · 用户上报</small>}</form>
     {sharing&&!shared&&<p role="status">分享码不完整，请重新复制包含版本号的完整分享码。</p>}
     {loading&&<p role="status">正在读取详情…</p>}
     {!list&&!error&&<p role="status">正在读取公开记录…</p>}
     {!sharing&&list&&!list.next&&!rows.length&&<p>{(query||creatorId||Object.keys(filters).length)?'没有匹配的 Bot。':holdingCode?'暂无公开 Bot 持有该股票。':lineageId?'暂无公开的直接衍生作品。':onlyFollowed?'暂无仍公开的关注 Bot。':'还没有公开记录。创建自己的 Bot 后会自动同步。'}</p>}
     {!race&&creatorId&&<CreatorUpdates key={creatorId} author={creatorId} open={visit}/>}
     {!race&&<details className="portal-more"><summary>更多工具 · 发现、对比与高级筛选</summary>
     {!minePage&&!lineageId&&!creatorId&&!holdingCode&&<details><summary>发现 · 观点与持仓共识</summary>
       {ideasEnabled&&<MarketIdeaTopic open={visit}/>}
       <MarketHoldingConsensus/>
     </details>}
     {!race&&askAdvisor&&<button type="button" onClick={()=>askAdvisor(
       '请使用 chives_search_bots 在公开 Bot 市场帮我查找。'+
       (marketQuery?'关键词：'+marketQuery+'。':'')+
       (Object.keys(filters).length?'沿用当前筛选：'+JSON.stringify(filters)+'。':'')+
       (marketSort!=='latest'?'排序：'+marketSort+'。':'')+
       (!marketQuery&&!Object.keys(filters).length&&marketSort==='latest'?'请先问我想找哪种投资理念和业绩条件。':'')+
       ' 请说明筛选口径，并给出匹配 Bot 的公开名称和身份标识。'
     )}>请总顾问找 Bot</button>}
     {!race&&<details>
       <summary>筛选 Bot{Object.keys(filters).length>0&&' · 已启用'}</summary>
       <form className="pm-actions" onSubmit={event=>{
         event.preventDefault();
         const input=new FormData(event.currentTarget);
         setFilters(Object.fromEntries(['strategy','strategy_kind','host','model','min_ytd'].flatMap(key=>{
           const value=String(input.get(key)??'').trim();
           return value?[[key,value]]:[];
         })));
       }} onReset={()=>setFilters({})}>
         <label>策略类型 <select name="strategy_kind"><option value="">全部</option><option value="single">单一策略</option><option value="composite">复合策略</option></select></label>
         <label>策略名称 <input name="strategy" placeholder="例如布林带" maxLength={100}/></label>
         <label>宿主 <input name="host" placeholder="例如 Codex" maxLength={64}/></label>
         <label>模型 <input name="model" placeholder="例如 Astra" maxLength={64}/></label>
         <label>最低今年收益（%） <input name="min_ytd" inputMode="decimal" pattern="-?[0-9]{1,6}([.][0-9]{1,4})?"/></label>
         <button type="submit">应用筛选</button><button type="reset">清除筛选</button>
       </form>
     </details>}
     {!race&&<nav aria-label="市场浏览方式">
       {(lineageId||creatorId||holdingCode)&&<a href="#/bots/market">返回全部市场</a>}
       <button aria-pressed={marketLayout==='cards'} onClick={()=>setMarketLayout('cards')}>卡片</button>
       <button aria-pressed={marketLayout==='list'} onClick={()=>setMarketLayout('list')}>列表</button>
     </nav>}
     {!race&&onlyFollowed&&Object.keys(follows).length>0&&<details>
       <summary>管理关注名单</summary>
       <div className="pm-actions">{Object.entries(follows).map(([key,name])=>{
         const [uid,bot]=key.split('/');
         return <button key={key} onClick={()=>toggleFollow({uid:uid!,bot:bot!,name})}>取消关注 {name}</button>;
       })}</div>
     </details>}
     </details>}
     {!race&&comparison.length>0&&<MarketComparison
       key={comparison.map(identity).join(',')} bots={comparison} {...(askAdvisor?{askAdvisor}:{})}
       remove={item=>setComparison(previous=>previous.filter(row=>identity(row)!==identity(item)))}/>}
     {!race&&marketLayout==='list'?<div className="pm-market-table"><table>
       <thead><tr><th scope="col">Bot</th><th scope="col">创作者</th><th scope="col">当日涨跌</th><th scope="col">今年收益</th><th scope="col">净值</th><th scope="col">关注</th><th scope="col">对比</th></tr></thead>
       <tbody>{rows.map(item=><tr key={identity(item)}>
         <td><button onClick={()=>visit(item)}>{item.name}</button></td>
         <td><a href={creatorLink(item.uid)}>{item.nickname||'无名老韭菜'+item.uid.slice(-4)}</a></td>
         <td>{percent(item.metrics?.daily)}</td><td>{percent(item.metrics?.ytd)}</td><td>{percent(item.metrics?.nav)}</td><td><button onClick={()=>toggleFollow(item)}>{onlyFollowed||follows[item.uid+'/'+item.bot]?'取消关注':'关注'}</button></td><td><button onClick={()=>toggleComparison(item)}>{comparison.some(row=>identity(row)===identity(item))?'移出对比':'加入对比'}</button></td>
       </tr>)}</tbody>
     </table></div>:     <div className="pm-grid">{rows.map(item=>{
       const rank=item[kind==='hits'?'hitsRank':'return5Rank'];
       const note=race?rankingNote(item):null;
       return <div className="pm-entry" key={identity(item)}>
         {race&&<div className="pm-score">
           <b>{rank?'第 '+rank+' 名':'未排名'}</b>
           {note&&<small>{note}</small>}
         </div>}
         <MarketCard board={race?null:minePage?"mine":marketSort} item={item} mine={item.uid===owner} open={()=>visit(item)}/>
         {!race&&<div className="portal-controls"><button type="button" onClick={()=>toggleComparison(item)}>
           {comparison.some(row=>identity(row)===identity(item))?'移出对比':'加入对比'}
         </button>
         <button type="button" onClick={()=>toggleFollow(item)}>
           {onlyFollowed||follows[item.uid+'/'+item.bot]?'取消关注':'关注'}
         </button>
         {!creatorId&&<a href={creatorLink(item.uid)}>创作者作品</a>}</div>}
       </div>;
     })}</div>}
     {!race&&list&&!sharing&&<nav aria-label="市场分页">
       <button disabled={!pageTrail.length} onClick={()=>void refresh(false,pageTrail.slice(0,-1))}>上一页</button>
       <span>第 {pageTrail.length+1} 页</span>
       <button disabled={!list.next} onClick={()=>{if(list.next)void refresh(false,[...pageTrail,list.next]);}}>下一页</button>
       {pageTrail.length>0&&<button onClick={()=>void refresh(true,[])}>返回首页</button>}
     </nav>}
   </>}
 </section>;
}


type ComparisonBot=Pick<Row,'uid'|'bot'|'name'>;
export function MarketComparison({bots,remove,askAdvisor}:{bots:ComparisonBot[];remove:(bot:ComparisonBot)=>void;askAdvisor?:(draft:string)=>void}){
 const [data,save]=useState<Detail[]>();
 const [status,report]=useState('');
 const [loading,wait]=useState(false);
 async function compare(){
   wait(true);report('');save(undefined);
   try{
     const result=await Promise.all(bots.map(bot=>api<Detail>('bots/'+bot.uid+'/'+bot.bot+'?refresh=1&compact=1')));
     if(result.some((detail,index)=>identity(detail.summary)!==identity(bots[index]!)))throw Error('返回的 Bot 身份不符。');
     if(result.some(detail=>detail.offline))throw Error('暂未取得在线业绩，请联网后重试。');
     save(result);
   }catch(error){report(error instanceof Error?error.message:'无法读取对比数据。');}
   finally{wait(false);}
 }
 const series=data?.map(detail=>new Map(detail.state.curve.flatMap(({date,equity})=>
   typeof equity==='number'&&Number.isFinite(equity)&&equity>0?[[date,equity] as const]:[])));
 const first=series?.[0],second=series?.[1];
 const dates=first&&second?[...first.keys()].filter(date=>second.has(date)).sort():[];
 const start=dates[0],end=dates.at(-1);
 const comparable=Boolean(start&&end&&start!==end);
 const normalized=comparable?series!.map(points=>dates.map(date=>points.get(date)!/points.get(start!)!-1)):[];
 const names=data?.map(detail=>detail.summary.name)??[];
 const sendDraft=()=>{
   if(!askAdvisor||!data||!comparable)return;
   const lines=data.map((detail,i)=>detail.summary.name+'（'+identity(detail.summary)+'） '+percent(normalized[i]?.at(-1)));
   askAdvisor(['请比较以下两只公开 Bot 的模拟经营表现。共同结算区间 '+start+' 至 '+end+'，共有 '+dates.length+' 个结算日。',
     ...lines,'请按公开策略和账本解释差异、日期覆盖和风险暴露。证据不足时请明确说明。'].join('\n'));
 };
 return <section className="pm-comparison" aria-label="市场 Bot 对比">
   <div className="pm-actions">
     {bots.map(bot=><button type="button" key={identity(bot)} onClick={()=>remove(bot)}>移除 {bot.name}</button>)}
     <button type="button" disabled={bots.length!==2||loading} onClick={()=>void compare()}>{loading?'读取中…':'比较两只 Bot'}</button>
   </div>
   {status&&<p role="status">{status}</p>}
   {data&&(!comparable?<p>需要至少两个共有的有效结算日。</p>:<>
     <p>共同区间 {start} 至 {end} · {dates.length} 个共有结算日</p>
     <ComparisonChart curves={normalized} names={names}/>
     {askAdvisor&&<button type="button" onClick={sendDraft}>请总顾问分析</button>}
     <table><thead><tr><th scope="col">Bot</th><th scope="col">区间收益率</th></tr></thead>
       <tbody>{data.map((detail,index)=>{
         const points=series![index]!;
         return <tr key={identity(detail.summary)}><th scope="row">{detail.summary.name}</th>
           <td>{percent(points.get(end!)!/points.get(start!)!-1)}</td></tr>;
       })}</tbody>
     </table>
   </>)}
 </section>;
}

const comparisonColors=['#2475c8','#bd522d'];
function ComparisonChart({curves,names}:{curves:number[][];names:string[]}){
 const canvas=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{
   const context=canvas.current?.getContext('2d');
   if(!context)return;
   const width=context.canvas.width,height=context.canvas.height;
   const padding=34;
   let low=0,high=0;
   for(const curve of curves)for(const point of curve){low=Math.min(low,point);high=Math.max(high,point);}
   if(high===low){low=-0.01;high=0.01;}
   const y=(value:number)=>height-padding-(height-2*padding)*(value-low)/(high-low);
   context.clearRect(0,0,width,height);
   context.strokeStyle='#8b909a';
   context.fillStyle='#747985';
   context.font='14px sans-serif';
   for(const mark of new Set([low,0,high])){
     context.beginPath();
     context.moveTo(padding*2,y(mark));
     context.lineTo(width-padding,y(mark));
     context.stroke();
     context.fillText(percent(mark),4,y(mark)-4);
   }
   curves.forEach((curve,index)=>{
     context.strokeStyle=comparisonColors[index]!;
     context.lineWidth=3;
     context.setLineDash(index===0?[]:[8,4]);
     context.beginPath();
     curve.forEach((value,point)=>{
       const x=padding*2+(width-3*padding)*point/(curve.length-1);
       if(point===0)context.moveTo(x,y(value));else context.lineTo(x,y(value));
     });
     context.stroke();
   });
   context.setLineDash([]);
 },[curves]);
 return <figure className="pm-comparison-chart">
   <canvas ref={canvas} width={720} height={240} role="img" aria-label="共同结算日归一化累计收益曲线"/>
   <figcaption>{names.map((name,index)=><span key={index} style={{color:comparisonColors[index]}}>{index===0?'实线':'虚线'} · {name}</span>)}</figcaption>
 </figure>;
}

function creatorLink(uid:string){
 return '#/bots/market/'+encodeURIComponent('creator/'+uid);
}

function MarketCard({item,mine,open,board}:{board:string|null;item:Row;mine:boolean;open:()=>void}){
 const avatar=item.avatarVersion?appPath('/api/chivesmcp/market/site-avatar/'+item.uid+'/'+item.avatarVersion):item.avatar;
 const [failedAvatar,setFailedAvatar]=useState<string>();
 return <button className="pm-card" onClick={open}>
       {board==="mine"&&item.portrait&&<img src={botPortraitUrl(item.portrait)} alt="" width={44} height={44}/>}
       {board&&boards[board]&&<div className="portal-grade">{item.portrait&&<img width={44} height={44} loading="lazy" alt="Bot 头像" src={botPortraitUrl(item.portrait)}/>}<span>{boards[board]?.[1]}：<b>{grade(item,board)}</b></span></div>}
       <div><strong>{item.name}@{item.nickname||'无名老韭菜'+item.uid.slice(-4)}</strong>
       {avatar&&failedAvatar!==avatar?<img className="pm-owner" alt="用户头像" src={avatar} loading="lazy" onError={()=>setFailedAvatar(avatar)}/>:<i className="pm-owner">{(item.nickname||'无')[0]}</i>}{mine&&<small>我的</small>}
       </div>
       {item.strategyTitle&&<small>{item.strategyKind&& (item.strategyKind==="composite"?"复合策略 · ":"单一策略 · ")}{item.strategyTitle}</small>}
       {board&&item.introduction&&<small className="portal-intro">{item.introduction}</small>}
       <small><HostLabel row={item}/></small>
       <div className="pm-metrics">{[['daily','当日涨跌'],['ytd','今年累计收益率'],['annual','平均年化收益率'],['nav','基金净值']].map(([key,label])=>{
         const n=item.metrics?.[key!];
         return <div key={key}><small>{label}</small><b>{n==null?'—':(n*100).toFixed(2)+'%'}</b></div>;
       })}</div>
       <div>调研 {item.researching}　持仓 {item.holdings}　成交 {item.fills}</div>
       <small>{accountState(item.status)} 上报于 {when(item.stamp)}</small>
 </button>;
}

const boards:Record<string,string[]>={
 annual:['综合收益榜','平均年化收益率'],nav:['业绩王者榜','基金净值'],month:['月度绩效榜','近30天收益率'],
 quarter:['季度绩效榜','近90天收益率'],limits:['涨停预言榜','近90天押中涨停股数'],
 drawdown:['回撤王者榜','最大回撤'],clones:['克隆榜','被克隆次数'],followers:['关注榜','被关注次数']
};
function grade(r:Row,k:string){
 const n=r.metrics?.[k]??(r as unknown as Record<string,number>)[k];
 if(n==null)return '样本不足';
 return k==='nav'?n.toFixed(4):k==='limits'?n+'个':['clones','followers'].includes(k)?n+'次':(n*100).toFixed(2)+'%';
}
const facets:Record<string,string[][]>={
 strategy_kind:[['','全部策略'],['single','单一策略'],['composite','复合策略']],
 host:[['','全部宿主'],...['Codex','Claude','OpenCode','Hermes','DeepSeek Harness','CodeBuddy','WorkBuddy','豆包','Trae','MCP'].map(x=>[x,x])],
 family:[['','全部模型'],...['ChatGPT','Claude','Gemini','DeepSeek','Qwen','MiniMax'].map(x=>[x.toLowerCase(),x]),['other','其他']],
 band:[['','全部净值'],['10','大于 2.0'],...Array.from({length:10},(_,i)=>[String(9-i),((9-i)/5).toFixed(1)+' – '+((10-i)/5).toFixed(1)])]
};
function PortalDetail({detail,code,followed,toggle}:{detail:Detail;code:string;followed:boolean;toggle:()=>void}){
 const r={...detail.summary,portrait:detail.summary.portrait||detail.package.portrait||''},base=r.uid+'/'+r.bot;
 const [info,put]=useState<Row>(),[tab,choose]=useState(0),[page,go]=useState(0),[notice,say]=useState('');
 const [report,score]=useState<Record<string,{value:number;total:number;wins:number}>>();
 const [span,period]=useState(0);
 useEffect(()=>{
   let active=true;
   void api<Row>('site-info/'+base).then(v=>{if(active)put(v);}).catch(()=>{if(active)say('作者与关注信息暂不可用');});
   return ()=>{active=false;};
 },[base,followed,r.seq]);
 useEffect(()=>{
   if(tab!==7)return;
   let active=true;
   void api<NonNullable<typeof report>>('site-report/'+base).then(v=>{if(active)score(v);}).catch(()=>{if(active)say('评测暂不可用');});
   return ()=>{active=false;};
 },[tab,base,r.seq]);
 async function download(){
   say('正在打包公开仓库…');
   try{
     const {zip}=await api<{zip:string}>('site-archive/'+base);
     const a=document.createElement('a');
     a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(zip),c=>c.charCodeAt(0))],{type:'application/zip'}));
     a.download=identity(r)+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);say('已生成公开仓库 ZIP');
   }catch{say('下载失败，请重试');}
 }
 const curve=detail.state.curve.filter((x):x is {date:string;equity:number}=>x.equity!=null);
 const end=Date.parse(curve.at(-1)?.date??'');
 const shown=curve.filter(x=>!span||Date.parse(x.date)>=end-span*86400000);
 const vs=shown.map(x=>x.equity/r.initial),lo=Math.min(...vs,1),hi=Math.max(...vs,1);
 const points=vs.map((n,i)=>[64+i*424/Math.max(1,vs.length-1),175-150*(n-lo)/(hi-lo||1)]);
 const plans=(detail.state.journal?.orders??[]).filter(x=>['买入','buy','BUY'].includes(x.side));

 const total=tab===1?plans.length:0;
 const names:Record<string,string>={nav:'基金净值',annual:'平均年化收益率',ytd:'今年累计收益率',daily:'当日收益率',week:'近一周收益率',month:'近一月收益率',drawdown:'最大回撤'};
 return <article className="portal-detail">
 <div className="portal-head">
 {r.portrait&&<img width="92" height="92" src={botPortraitUrl(r.portrait)} alt="Bot 头像"/>}
 <div><h2>{r.name}@{info?.nickname??r.nickname??'…'} {info?.avatar&&<img className="pm-owner" src={info.avatar} alt=""/>}</h2>
 <small>{identity(r)}</small><div>数据更新于 {when(r.stamp)}</div>
 <div>模型与宿主　<HostLabel row={r}/></div>
 <div>{info?.clones??'—'} 次克隆　{info?.followers??'—'} 人关注</div></div>
 <div className="portal-actions">
 <button onClick={()=>{try{sessionStorage.setItem('market.clone',code);location.hash='/settings?tab=strategies&create=fund';}catch{say('当前浏览器禁用了会话存储，请复制分享码到创建页。');}}}>Bot克隆</button>
 <button onClick={async()=>{try{await navigator.clipboard.writeText(code);say('已复制策略分享码');}catch{say(code);}}}>策略分享</button>
 <button onClick={()=>void download()}>下载ZIP包</button><button onClick={toggle}>{followed?'取消关注':'关注'}</button></div></div>
 {notice&&<p role="status">{notice}</p>}
 <p>{r.introduction||detail.package.introduction}</p>
 {code.split('/').at(-1)!==r.version&&<p>正在查看分享的历史策略，业绩与持仓为最新公开记录。</p>}
 <div className="portal-performance">
 <dl>{Object.entries({'资产总额':price(r.equity),'基金净值':grade(r,'nav'),'持仓市值':price(r.metrics?.marketValue??null),'现金余额':price(r.cash),'平均年化收益率':grade(r,'annual'),'今年累计收益':grade(r,'ytd'),'当日涨跌':grade(r,'daily'),'最大回撤':grade(r,'drawdown')}).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
 <div><nav>{[0,365,90,30].map((n,i)=><button key={n} aria-pressed={span===n} onClick={()=>period(n)}>{['历史净值','近1年','近3月','近1月'][i]}</button>)}</nav>
 {shown.length?<><svg viewBox="0 0 500 195" role="img" aria-label="基金净值曲线">{[25,75,125,175].map(y=><path key={y} d={'M64 '+y+'H488'} stroke="currentColor" opacity=".09"/>)}<g fontSize="12" fill="currentColor"><text x="0" y="179">{lo.toFixed(4)}</text>{hi!==lo&&<text x="0" y="30">{hi.toFixed(4)}</text>}</g><polyline points={points.join(' ')} stroke="#dc4444" strokeWidth="2.5" fill="none"/>{points.map(([x,y],i)=><circle key={i} cx={x} cy={y} r="3" fill="#dc4444"><title>{shown[i]?.date} · {vs[i]?.toFixed(4)}</title></circle>)}</svg>
 <small>{shown[0]?.date}　至　{shown.at(-1)?.date}　净值 {vs.at(-1)?.toFixed(4)}</small></>:<p>暂无净值记录</p>}</div></div>
 <nav className="portal-tabs">{['当前持仓','计划买入','正在调研','交易历史','策略详解','版本迭代','参赛荣誉','评测报告'].map((label,i)=><button key={label} aria-pressed={tab===i} onClick={()=>{choose(i);go(0);}}>{label}</button>)}</nav>
 {tab===0&&<SiteSecurityPage row={r} section="positions"/>}
 {tab===1&&(plans.length?plans.slice(page*20,page*20+20).map((x,i)=><p key={i}>{x.name}　{x.code}　预算 {price(x.budget)}　{x.reason}</p>):<p>暂无买入计划</p>)}
 {tab===2&&<SiteSecurityPage row={r} section="research"/>}
 {tab===3&&<SiteTradeHistory row={r}/>}
 {tab===4&&<section><h2>{detail.package.strategy.title}</h2>
 <p>{detail.package.strategy.rules}</p><MarketRules strategy={detail.package.strategy}/><ExecutionSummary value={detail.package.strategy.execution}/><Markdown skipHtml components={{img:({src,alt})=>typeof src==='string'&&src.startsWith('data:image/svg+xml;base64,')?<img src={src} alt={alt}/>:<span>{alt}</span>}} urlTransform={url=>url.startsWith('data:image/svg+xml;base64,')?url:''}>{detail.package.guide}</Markdown><details><summary>完整策略文件</summary><pre>{JSON.stringify(detail.package,null,2)}</pre></details></section>}
 {(tab===5||tab===6)&&<PortalLog key={base+tab+r.seq} path={'site-'+(tab===5?'timeline':'honors')+'/'+base} honors={tab===6}/>}
 {tab===7&&<><h2>Chives 模拟业绩评测</h2><small>与市场其他有数据的 Bot 比较，同值不计击败，回撤越小越好。</small>{Object.entries(names).map(([k,label])=>{
 const a=report?.[k],n=a?.total?100*a.wins/a.total:null;
 return <div className="portal-bar" key={k}><div>{label}　{a?k==='nav'?a.value.toFixed(4):percent(a.value):'—'}<strong>{n==null?'样本不足':'击败 '+n.toFixed(1)+'% 的 Bot'}</strong></div><meter min={0} max={100} value={n??0}/></div>;
 })}</>}
 {total>20&&<nav><button disabled={!page} onClick={()=>go(page-1)}>上一页</button>第 {page+1} 页<button disabled={(page+1)*20>=total} onClick={()=>go(page+1)}>下一页</button></nav>}
 </article>;
}

function PortalLog({path,honors}:{path:string;honors:boolean}){
 const [page,move]=useState(0);
 const [data,load]=useState<{items:{day?:string;stamp?:string;title:string;version?:string;changes?:string[]}[];next:number|null}>();
 const [error,fail]=useState('');
 useEffect(()=>{
   let active=true;
   load(undefined);fail('');
   void api<NonNullable<typeof data>>(path+'?before='+page*20).then(x=>{if(active)load(x);}).catch(e=>{if(active)fail(e.message);});
   return ()=>{active=false;};
 },[page,path]);
 if(error)return <p role="alert">{error}</p>;
 if(!data)return <p>正在读取…</p>;
 return <>{data.items.length?data.items.map((v,i)=><div key={i} className="portal-log"><small>{v.day??when(v.stamp)}　{v.version&&short(v.version)}</small><div><b>{v.title}</b></div>
 {v.changes?.map((x,j)=><p key={j}>{x}</p>)}</div>):<p>{honors?'暂无参赛荣誉':'暂无版本记录'}</p>}
 {(page>0||data.next!==null)&&<nav><button disabled={!page} onClick={()=>move(page-1)}>上一页</button>第 {page+1} 页<button disabled={data.next===null} onClick={()=>move(page+1)}>下一页</button></nav>}</>;
}
