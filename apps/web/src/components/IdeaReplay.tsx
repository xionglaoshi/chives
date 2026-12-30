import {IdeaStrict,EquityPlot,type StrictPair} from './IdeaStrict';
import {useRef,useState} from 'react';
import {desk} from './deskApi';
type Lookup=(code:string,date:string)=>Promise<React.ReactNode>;
type Ledger={complete:boolean;stopped?:string;curve:{date:string;positions:number;cash:number;equity:number}[];
 trades:{signal?:string;budget?:number;roundTrip?:{signal:string;bought:string;entry:number;entryCost:number;adjustment:number;
 exitSignal:string;exitClose:number;exitMean:number;grossChange:number;net:number};date:string;action:string;code:string;reason:string;price?:number;shares?:number;cost?:number}[];
 returnPct:number|null;fees:number;drawdown:number;empty:number;missing:number;turnover:number};
const labels={maxSinglePct:'单票上限 %',maxTotalPct:'总仓上限 %',maxPositions:'持股上限',fixedAllocationPct:'每只目标 %',exitDays:'退出均线天数',slippage:'单边滑点（基点）'};
const keys=Object.keys(labels) as (keyof typeof labels)[];
type Params=Record<keyof typeof labels,number>;
const money=(v:number)=>v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
type Entry={digest:string;mode:string;created:string};
type Saved={params:Params;basket:{date:string;equity:number}[]|null}&(
 {mode:'strict'}&StrictPair|{mode:'estimate';baseline:Ledger;filtered:Ledger});
export function IdeaReplay({id,trial,history,events,evidenceFor}:{evidenceFor:Lookup;events:{code:string;date:string;change:number|null}[];id:string;trial:string;history:Entry[]}){
 const cursor=useRef<HTMLHeadingElement>(null);
 const [versions,remember]=useState(history);
 const [active,open]=useState<string>();
 const [benchmark,compare]=useState<number|null>(null);
 const [params,set]=useState<Params>({maxSinglePct:10,maxTotalPct:50,maxPositions:5,fixedAllocationPct:8,exitDays:10,slippage:5});
 const [books,strict]=useState<StrictPair>();
 const [data,show]=useState<{baseline:Ledger;filtered:Ledger}>();
 const [side,select]=useState<'filtered'|'baseline'>('filtered');
 const [index,seek]=useState(0);
 const [busy,wait]=useState(false);
 const [error,notice]=useState('');
 const book=data?.[side],day=book?.curve[index];
 async function create(){
   if(!active||busy)return;
   wait(true);notice('');
   try{
     if(sessionStorage.getItem('chives.workshop.current'))throw Error('还有未结束的创建会议，请先在 Bot 管理中继续或重新开始。');
     const meeting=await desk<{id:string}>('bot-workshop','POST',{action:'start',mode:'new',idea:{trial,digest:active}});
     sessionStorage.setItem('chives.workshop.current',meeting.id);
     window.location.hash='/settings?tab=strategies&create=fund';
   }catch(e){notice(String(e));}finally{wait(false);}
 }
 async function run(mode=false,digest?:string){
   wait(true);notice('');show(undefined);strict(undefined);open(undefined);
   try{
     const response=digest?await desk<{saved:Saved;digest:string}>('ideas','POST',{action:'book',id,trial,digest}):
       await desk<Saved&{digest:string}>('ideas','POST',{action:mode?'strict':'estimate',id,trial,params});
     const r='saved' in response?response.saved:response;
     if(r.mode==='strict')strict(r);else show(r);
     seek(0);set(r.params);open(response.digest);
     compare(r.basket?.at(-1)?.equity??null);
     if(!versions.some(v=>v.digest===response.digest))remember([{digest:response.digest,mode:r.mode,created:new Date().toISOString()},...versions]);
   }catch(e){notice(String(e));}finally{wait(false);}
 }
 return <details className="idea-replay"><summary>如果照做 · 交易回放</summary>
 <p>以下规则是实验设定。初始 100 万，每日收盘筛选，按筛选指标从高到低、同分按代码排序。两组都需要排序数据，缺失时拒买。次日开盘估算买入，收盘跌破均线后下次开盘尝试退出。连续符合时仍可再次入选。</p>
 <small>无盘口验证。用开盘价加减滑点，单一价日跳过买入、顺延卖出，复权变动作现金近似。采用统一模拟费率，未还原历史费用变更、风险状态与排队成交。不会开户或发布。</small>
 <fieldset disabled={busy} className="idea-compare">
 {keys.map(k=><label key={k}>{labels[k]} <input type="number" value={Number.isNaN(params[k])?'':params[k]} onChange={e=>{show(undefined);strict(undefined);set({...params,[k]:e.target.valueAsNumber});}}/></label>)}
 </fieldset>
 <button className="idea-primary" disabled={busy} onClick={()=>void run()}>确认假设，比较日线估算</button>
 <button disabled={busy} onClick={()=>void run(true)}>严格回放历史盘口</button>
 <p>严格回放使用本机开盘盘口和模拟交易引擎，忽略滑点输入。请选择 2 至 31 个交易日。信号由历史日线重算，结果仅用于研究。</p>
 {busy&&<button onClick={()=>void desk('ideas','POST',{action:'stopTrial',id})}>停止试算</button>}
 {!!versions.length&&<details><summary>已保存的回放 · {versions.length}</summary>
 {versions.map(v=><button key={v.digest} disabled={busy} onClick={()=>void run(false,v.digest)}>
 {v.mode==='strict'?'历史盘口':'日线估算'} · {new Date(v.created).toLocaleString()} · {v.digest.slice(0,10)}</button>)}</details>}
 {active&&(books||data)&&<p>版本 {active.slice(0,10)} · 同期等权持有全部样本（首日收盘起，不计费用）{benchmark==null?'缺少完整报价':((benchmark/1e6-1)*100).toFixed(2)+'%'}</p>}
 {active&&(books?.filtered.complete||data?.filtered.complete)&&<section>
 <p>沿用加入筛选的固定规则。创建会议会将规则和股票清单交给宿主，最终确认后清单与策略将公开。原文、视频与回放账本留在本机。模拟成交使用盘口，日线估算滑点不带入。</p>
 <button disabled={busy} className="idea-primary" onClick={()=>void create()}>让 Bot 持续模拟</button>
 </section>}
 {books&&<IdeaStrict books={books}/>}
 {error&&<p role="alert">{error}</p>}
 {data&&<div className="idea-compare">{(['filtered','baseline'] as const).map(k=>{
  const b=data[k];
  return <button key={k} aria-pressed={side===k} className="idea-group" onClick={()=>{select(k);seek(0);}}>
   {k==='filtered'?'加入筛选':'仅基础条件'} · 日线估算
   {b.complete&&b.returnPct!=null?<><strong>{b.returnPct.toFixed(2)}%</strong>最大回撤 {(b.drawdown*100).toFixed(2)}%<br/>
   费用 {money(b.fees)} 元 · 空仓 {b.empty} 天<br/>成交额 {money(b.turnover)} 元<br/>缺失 {b.missing} 个标的日</>:<p>{b.stopped??'资料不足'}</p>}
  </button>;
 })}</div>}
 {book&&day&&<>
 <EquityPlot curve={book.curve}/>
 <TradeReview evidenceFor={evidenceFor} key={String(active)+side} book={book} events={events} seek={i=>{
   seek(i);requestAnimationFrame(()=>cursor.current?.scrollIntoView({block:'center'}));
 }} exitDays={params.exitDays}/>
 <h3 ref={cursor}>{side==='filtered'?'加入筛选':'仅基础条件'} · {day.date}</h3>
 <p>净资产 {money(day.equity)} 元&#x3000;现金 {money(day.cash)} 元&#x3000;持股 {day.positions} 只</p>
 <input style={{width:'100%'}} type="range" min={0} max={book.curve.length-1} value={index} aria-label="历史交易日" onChange={e=>seek(+e.target.value)}/>
 <footer><button disabled={!index} onClick={()=>seek(index-1)}>前一日</button>
 <button disabled={index>=book.curve.length-1} onClick={()=>{const next=book.curve.findIndex((v,i)=>i>index&&book.trades.some(t=>t.date===v.date));seek(next<0?book.curve.length-1:next);}}>下一次决策</button>
 <button disabled={index>=book.curve.length-1} onClick={()=>seek(index+1)}>后一日</button></footer>
 {!book.trades.some(t=>t.date===day.date)&&<p>当日没有交易动作。</p>}
 {book.trades.filter(t=>t.date===day.date).map((t,i)=><p key={i}><b>{t.action} · {t.code}</b>&#x3000;{t.reason} {t.price&&t.shares?' · '+t.price+' 元 × '+t.shares+' 股 · 费用 '+t.cost+' 元':''}</p>)}
 </>}
 </details>;
}

function TradeReview({book,events,seek,exitDays,evidenceFor}:{evidenceFor:Lookup;book:Ledger;events:{code:string;date:string;change:number|null}[];seek:(i:number)=>void;exitDays:number}){
 const [page,flip]=useState(0);
 const [mode,select]=useState<'loss'|'miss'|'closed'>('loss');
 const days=new Map(book.curve.map((d,i)=>[d.date,i]));
 const changes=new Map(events.map(e=>[e.date+e.code,e.change]));
 const jump=(label:string,date:string)=>days.has(date)?<button onClick={()=>seek(days.get(date)!)}>{label} {date}</button>:null;
 const closed=book.trades.filter(t=>t.roundTrip);
 const losses=closed.filter(t=>t.roundTrip!.net<0);
 const misses=book.trades.filter(t=>(t.action==='拒买'||t.action==='未买')&&(changes.get((t.signal??t.date)+t.code)??0)>0);
 const rows={loss:losses,miss:misses,closed}[mode];
 if(!closed.length&&book.trades.some(t=>t.action==='卖出'))return <p>旧回放没有逐笔盈亏明细，重新估算后可查看。</p>;
 return <details><summary>逐笔复盘 · 亏损 {losses.length} 笔 · 上涨但未买 {misses.length} 次</summary>
 <footer>{([['loss','为什么亏损'],['miss','为什么涨了没买到'],['closed','全部已平仓']] as const).map(([key,name])=>
 <button key={key} aria-pressed={mode===key} onClick={()=>{select(key);flip(0);}}>{name}</button>)}</footer>
 <small>{mode==='miss'?'仅列有到期上涨信号且明确拒买或未买的记录。涨幅从次日开盘计算，未计费用，不代表本可获得的收益。':'按实际估算买卖价计算，滑点已含在价格中。只统计已平仓交易。'}</small>
 {!rows.length&&<p>这段回放没有匹配记录。</p>}
 {rows.slice(page*8,page*8+8).map(t=>{
   const r=t.roundTrip;
   const signal=r?.signal??t.signal??t.date;
   return <details className="idea-trade-entry" key={t.code+t.date+t.action}>
     <summary>{t.code} · {t.date} · {r?'净盈亏 '+money(r.net)+' 元':t.action+' · 观察期上涨 '+changes.get(signal+t.code)!.toFixed(2)+'%'}</summary>
     {r?<><p>{r.bought} 以 {r.entry} 元买入 {t.shares} 股。{r.exitSignal} 收盘 {r.exitClose} 元，低于 {exitDays} 日均线 {r.exitMean.toFixed(4)} 元。{t.date} 以 {t.price} 元卖出。</p>
       <p>价差 {money(r.grossChange)} 元 · 复权现金估算 {money(r.adjustment)} 元 · 买入费用 {money(r.entryCost)} 元 · 卖出费用 {money(t.cost!)} 元</p>
       <p>{r.net<0?(r.grossChange+r.adjustment>=0?'扣除双边费用后转亏。':'计入复权现金后，卖出所得仍低于买入金额。'):'扣除双边费用后未亏损。'}</p></>:<p>{t.reason}</p>}
     <SignalEvidence code={t.code} date={signal} lookup={evidenceFor}/>
     <footer>{jump('信号日',signal)}{r&&jump('买入',r.bought)}{r&&jump('退出信号',r.exitSignal)}{signal!==t.date&&jump(t.action,t.date)}</footer>
   </details>;
 })}
 {rows.length>8&&<footer><button disabled={!page} onClick={()=>flip(page-1)}>上一组交易</button>
 <button disabled={(page+1)*8>=rows.length} onClick={()=>flip(page+1)}>下一组交易</button></footer>}
 </details>;
}

function SignalEvidence({code,date,lookup}:{code:string;date:string;lookup:Lookup}){
 const [detail,set]=useState<React.ReactNode>();
 const [busy,wait]=useState(false);
 const [error,notice]=useState('');
 return <div>{detail??<button disabled={busy} onClick={async()=>{
   wait(true);notice('');
   try{set(await lookup(code,date));}catch(e){notice(String(e));}finally{wait(false);}
 }}>{busy?'正在读取…':'看入选依据'}</button>}{error&&<p role="alert">{error}</p>}</div>;
}
