import {existsSync,readFileSync,mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {callGateway,type GatewayOptions} from '../dashboard/gateway.js';
import type {MorningRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import {type FundDay} from './fund.js';
import {type Tick,verifiedBook} from './fund-execution.js';
import {type MinuteAccount,type MinuteEvent,clock,minuteDay} from './minute-engine.js';
import {cashCalendar,minuteRoot,sha} from './minute-tape.js';
import {minuteNames} from './minute-archive.js';
import {settleMinute} from './minute-ledger.js';
import {neededQuotes} from './shadow-quotes.js';
import {type Stream,type Quotes,barsAt,currentIndex,liveTape,midnight,peers,quotes,sessionContext} from './morning-feed.js';

export type MinuteSession={repo:string;base:string;calendar:readonly string[];date:string;at:number;
  rule:MorningRule;limits:ExecutionPolicy;last:FundDay;opening:MinuteAccount;enabled:()=>boolean;gateway:GatewayOptions;recovery?:boolean};
type RecordOfDay={date:string;through:number;anchor:string;events:MinuteEvent[];stream:Stream;
  decisions:number[];requested:string[];sentAt:number;books:Tick[];note:string};
const hash=(v:unknown)=>sha(JSON.stringify(v));

function readCheckpoint(file:string,date:string,anchor:string){
  if(!existsSync(file))return;
  const {body,digest}=JSON.parse(readFileSync(file,'utf8')) as {body:RecordOfDay;digest:string};
  if(digest!==hash(body)||body.date!==date||body.anchor!==anchor)throw Error('分钟模拟检查点与日初账户不符');
  return body;
}
// Display evidence only. A heartbeat outside the selection window is not a scan.
export function scanSummary(file:string,date:string,rule:Pick<MorningRule,'start'|'last'>){
  try{
    const {body,digest}=JSON.parse(readFileSync(file,'utf8')) as {body:RecordOfDay;digest:string};
    if(digest!==hash(body)||body.date!==date)return;
    const times=[...new Set(body.decisions.filter(t=>t>=rule.start&&t<=rule.last))].sort((a,b)=>a-b);
    const signal=body.events.find(e=>e.action==='signal');
    const first=Math.min(...Object.keys(body.stream.index).map(Number));
    const count=times.length,total=rule.last-rule.start+1;
    if(signal)return date+' '+clock(signal.time)+' 已记录策略信号，之后停止选股。';
    if(!count)return date+(first>rule.last&&first<=900?' 首条指数记录在 '+clock(first)+'，已错过选股时段。':' 未取得完整的分钟筛选记录。');
    return date+' 最近一次完整筛选 '+clock(times.at(-1)!)+'，覆盖 '+count+'/'+total+' 分钟。'+
      (count<total?'未覆盖时段无法判断。':'未记录完整买点。');
  }catch{return;}
}
function save(file:string,body:RecordOfDay){
  const data=JSON.stringify({body,digest:hash(body)});
  writeFileSync(file+'.tmp',data,{mode:0o600,flush:true});
  renameSync(file+'.tmp',file);
}
export function firstBook(q:Tick,code:string,sentAt:number,received:number,until:number){
  const stamp=Date.parse(q.quote_time);
  return q.code===code&&stamp>sentAt&&stamp<=received&&received<until&&!!verifiedBook(q);
}
async function capture(s:MinuteSession,checkpoint:RecordOfDay,file:string){
  if(!checkpoint.requested.length||!s.enabled())return;
  const response=await callGateway<{quotes:Tick[]}>(s.gateway,'market_quote',{codes:checkpoint.requested});
  if(!s.enabled()||response.stale)return;
  const received=Date.now(),until=midnight(s.date)+(s.at+1)*60000;
  for(const code of [...checkpoint.requested]){
    const match=response.data.quotes.find(q=>firstBook(q,code,checkpoint.sentAt,received,until));
    if(!match)continue;
    checkpoint.books.push(match);
    checkpoint.requested=checkpoint.requested.filter(c=>c!==code);
  }
  save(file,checkpoint);
}
export function minuteSlot(now:Date){
  const stamp=new Date(+now+28800000).toISOString(),date=stamp.slice(0,10);
  const m=Number(stamp.slice(11,13))*60+Number(stamp.slice(14,16));
  return {date,at:m>=900?900:m>=570&&m<=690||m>=781&&m<=897?m:null};
}
function fresh(data:Quotes,date:string,at:number){
  const base=midnight(date)+at*60000;
  return Object.fromEntries(Object.entries(data).filter(([,q])=>{
    const stamp=Date.parse(q.stamp);
    return stamp>=base-(at===900?0:60000)&&stamp<=Date.now();
  }));
}

async function closePrice(gateway:GatewayOptions,date:string,code:string){
  const result=await callGateway<{code:string;adjust:string;bars:{time:string;close:number}[]}>(gateway,'market_bars',
    {code,interval:'1d',adjust:'none',start:date,end:date,limit:1});
  const row=result.data.bars.find(v=>v.time.slice(0,10)===date);
  if(!row||!Number.isFinite(row.close)||row.close<=0||result.data.code!==code||result.data.adjust!=='none'||
    result.stale)throw Error('未取得 '+date+' 的可核实收盘价');
  return row.close;
}

export async function liveSession(s:MinuteSession){
  const {repo,date,at,base,opening,last,calendar,gateway,rule,limits}=s;
  const dir=join(base,date),file=join(dir,'session.json'),anchor=hash([opening,rule,limits]);
  const saved=readCheckpoint(file,date,anchor);
  const current=()=>{
    const stamp=minuteSlot(new Date());
    return s.enabled()&&(s.recovery?stamp.date>date&&at===900:stamp.date===date&&stamp.at===at);
  };
  if(s.recovery&&!saved)throw Error('未找到上次模拟检查点，保留已记账的成交');
  if(saved&&saved.through>at)throw Error('分钟交易时钟倒退');
  if(saved?.through===at&&at<900){
    if(saved.requested.length)await capture(s,saved,file);
    return;
  }
  const bought=saved?.events.find(e=>e.action==='buy')?.code;
  const held=Object.keys(opening.positions)[0];
  const risk=held&&!saved?.events.some(e=>e.action==='sell'&&e.reason==='完成退出')?held:bought;
  const waiting=saved?.events.find(e=>e.time===saved.through&&e.action==='signal')?.code;
  const scan=at<=rule.last&&!saved?.events.some(e=>e.action==='signal');
  // Outside the entry window a flat account has no intraday decisions left.
  // Keep a real index heartbeat, without scanning thousands of stocks.
  if(saved&&!scan&&!risk&&!waiting&&at<900&&at%5)return;
  const prior=calendar[calendar.indexOf(date)-1]!;
  const [ctx,index]=await Promise.all([sessionContext(repo,date,prior),s.recovery?
    closePrice(gateway,date,'000300.SH').then(price=>({price,prev_close:saved!.stream.previous})):currentIndex(gateway,date,at)]);
  const {refs}=ctx;
  const stream:Stream=saved?.stream??{open:{},series:{},frames:{},index:{},observed:{},previous:index.prev_close};
  if(stream.previous!==index.prev_close)throw Error('沪深300昨收发生变化');
  const pool=Object.keys(refs).filter(k=>refs[k]!.hit<=rule.limitDays||refs[k]!.age===1);
  const ids=[...new Set([...pool,...(held?[held]:[])])];
  const bucket=570+5*Math.floor((at-570)/5);
  const frame=scan&&bucket>=575&&!stream.frames[bucket];
  const needed=scan||!saved;
  const [snapshot,barIndex]=await Promise.all([
    needed?quotes(repo,date,frame?Object.keys(refs):ids).then(q=>fresh(q,date,at)):Promise.resolve({} as Quotes),
    scan&&at>570?barsAt(gateway,'000300.SH',date,at):undefined]);
  const benchmark=barIndex?.at(-1)?.price??index.price;
  if(at>570)stream.index[at]=benchmark;
  if(!saved){
    for(const code of ids)if(snapshot[code])stream.open[code]=snapshot[code]!;
    if(pool.length&&Object.keys(stream.open).length<.95*pool.length)throw Error('早盘候选行情覆盖不足');
    if(held&&!stream.open[held])throw Error('持仓今日开盘行情缺失');
  }
  if(frame)stream.frames[bucket]=peers(refs,snapshot);
  // Day high is a necessary prefilter only. No current quote can be used as a
  // completed bar, as an execution price, or to backdate a signal.
  const codes=new Set<string>();
  if(scan&&at>=rule.start){
    for(const [code,q] of Object.entries(snapshot)){
      const v=refs[code],o=stream.open[code];
      if(!o||!v?.hit||v.hit>rule.limitDays||o.prev!==q.prev||o.open!==q.open||
         100*(q.open/q.prev-1)>rule.gapMax+1e-7||100*(q.high/q.prev-1)<=rule.gainAbove||
         q.high*v.total<rule.capMin*1e8||q.prev*(1+rule.gainAbove/100)*v.total>rule.capMax*1e8)continue;
      codes.add(code);
    }
  }
  const passedScreen=new Set(codes);
  if(risk)codes.add(risk);
  if(waiting)codes.add(waiting);
  let missing=0;
  const work=[...codes];
  // Bounded work even for a broad rule. Reuse bars across managers and keep
  // already observed rows immutable on provider revisions or restarts.
  if(at!==570&&!s.recovery)await Promise.all(Array.from({length:Math.min(work.length,3)},async()=>{
    while(work.length&&current()){
      const code=work.shift()!;
      try{
        const series=await barsAt(gateway,code,date,at);
        const previous=stream.series[code]??[],end=previous.at(-1)?.t??570;
        const more=series.filter(x=>x.t>end);
        if(!more.length)throw Error('缺持仓分钟行情');
        stream.series[code]=[...previous,...more];
        (stream.observed[code]??=[]).push(at);
      }catch{
        if(code===risk||code===waiting)throw Error('委托或持仓分钟行情尚未更新');
        missing++;
      }
    }
  }));
  if(!current())return;
  const tape=liveTape(date,at,calendar,ctx,stream);
  if(s.recovery&&risk){
    const stock=tape.stocks.find(x=>x.code===risk);
    if(!stock)throw Error('上次模拟持仓不完整');
    stock.mark=await closePrice(gateway,date,risk);
    tape.sha=hash([tape.sha,risk,stock.mark]);
    tape.morning!.marketSha=tape.sha;
    const f:Partial<typeof tape.morning>=tape.morning!;
    delete f.sha;
    tape.morning!.sha=hash(f);
  }
  const payouts=cashCalendar(minuteRoot(repo),calendar).get(date);
  if(payouts)tape.cashActions=payouts;
  const depth=new Map<string,Tick>();
  for(const tick of saved?.books??[]){
    const m=Math.ceil((Date.parse(tick.quote_time)-midnight(date))/60000);
    const k=tick.code+'@'+m;
    if(depth.has(k)||m>at||m<571||!verifiedBook(tick))throw Error('分钟盘口序号或内容异常');
    depth.set(k,tick);
  }
  const decision=minuteDay(tape,rule,limits,opening,at,depth);
  const {account:end,equity,events}=decision;
  if(saved&&!isDeepStrictEqual(events.slice(0,saved.events.length),saved.events))throw Error('已记录的交易决定发生变化');
  const decisions=saved?.decisions??[];
  if(scan&&at>=rule.start&&!missing&&pool.filter(c=>snapshot[c]).length>=pool.length*.95)decisions.push(at);
  const complete=events.some(e=>e.action==='signal')||decisions.length>=rule.last-rule.start+1;
  const note=date+' '+clock(at)+' · '+(at===900?'分钟模拟已结算':scan?'正在观察早盘信号':risk||waiting?'正在跟踪持仓与委托':'今日买入时段已结束，未补单')+
    ' · 沪深300 '+benchmark.toFixed(2)+(missing?' · '+missing+' 只缺分钟行情':'');
  const checkpoint:RecordOfDay={date,through:at,anchor,stream,events,decisions,note,sentAt:Date.now(),
    requested:neededQuotes(events,at),books:saved?.books??[]};
  if(!current())return;
  const {day,frame:selection,readings}=settleMinute(tape,depth,rule,limits,minuteNames(repo),last,events,end,equity,Math.round(benchmark*100),{at,complete});
  if(!current())return;
  mkdirSync(dir,{recursive:true,mode:0o700});
  save(file,checkpoint);
  if(readings&&'heldReading' in decision&&decision.heldReading)readings.held=decision.heldReading;
  if(readings&&scan&&at>=rule.start){
    // Reuse the quotes obtained by the prefilter. Quotes can explain an emerging
    // signal but must never stand in for a completed bar or authorize a trade.
    for(const code of pool){
      const q=snapshot[code],ref=refs[code];
      if(!q||!ref||readings.stocks.has(code)||!ref.hit||ref.hit>rule.limitDays||q.prev<=0||q.price<=0)continue;
      readings.stocks.set(code,{quote:1,prefilter:Number(passedScreen.has(code)),price:q.price,gain:100*(q.price/q.prev-1),
        gap:100*(q.open/q.prev-1),cap:q.price*ref.total/1e8,up:q.up});
    }
  }
  return {day,frame:selection,end,note,live:at<900,readings,
    partial:scan&&at>=rule.start&&!decisions.includes(at)&&!events.some(e=>e.action==='signal')};
}
