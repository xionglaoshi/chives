import {bookLoader,view} from './minute-books.js';
import {morningDay,morningSignals} from './morning.js';
import {paperPath,drawEvent} from './liquidity-dice.js';
import {factorLoader} from './morning-factors.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {intradayRule,minuteExecution,minuteScope,type IntradayRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {TrialSummary} from './creation-history.js';
import {initialAccount,minuteDay,afternoonSignals,clock,type MinuteEvent,type MinuteAccount} from './minute-engine.js';
import {cashCalendar,inventory,readTape,sha,csi300,withCSI,type Tape} from './minute-tape.js';

type Plan={rule:IntradayRule;execution:ExecutionPolicy;label:string};
export type MinuteRecord={date:string;sha:string;cashActions?:Tape['cashActions'];depthSha?:string;factorSha?:string;benchmarkSha?:string;universe:number;eligible:number;uncertain:number;
  estimated:boolean;audit:Record<string,number>;counts:Record<string,number>;events:MinuteEvent[];equity:number;
  cash:number;holdings:number;positions:{code:string;shares:number;mark:number}[];prefixes:number};
export type MinuteStudy={kind:'minute-research-v1';scope:string;rule:IntradayRule;execution:ExecutionPolicy;
  label:string;digest:string;proxies:number;prefixes:number;signals:number;missed:number;
  simulation?:{seed:string;paths:number;source:string;allowEstimates:boolean;draws:number;uncertain:number;
    rejected:number;book:number;gaps:number;limit:number;nav:number[];dd:number[];buys:number[];gapCounts:number[];gapExamples:string[]};
  records:MinuteRecord[];alternatives?:{label:string;annual:number;total:number;dd:number;trades:number;digest:string}[]};
const text=(e:MinuteEvent)=>clock(e.time)+' '+e.code+' '+(e.action==='buy'?'买入':'卖出')+' '+e.shares+' 股 × '+e.price+
  '，费用 '+e.cost+' 元，委托 '+clock(e.order!);
const signature=(study:MinuteStudy)=>sha(JSON.stringify([study.kind,study.rule,study.execution,study.records,...(study.simulation?[study.simulation]:[])]));
export function verifyStudy(t:TrialSummary,dates:string[],binding:string){
  const s=t.minute;
  if(!s||s.kind!=='minute-research-v1'||!dates.length||s.records.length!==dates.length||
     signature(s)!==s.digest||sha(binding+s.digest)!==t.receipt||t.daily?.length!==dates.length||
     t.phase!=='research'||!t.allowed||t.days!==dates.length||t.expected!==t.days||
     t.equity!==s.records.at(-1)?.equity)throw Error('盘中研究证据不完整或规则不一致');
  let peak=1e6,dd=0,trades=0;
  const opened=new Map<string,string>();
  for(const [i,d] of s.records.entries()){
    const day=t.daily[i]!;
    if(d.date!==dates[i]||day.date!==d.date||day.equity!==d.equity||d.cash!==day.cash||d.cash<0||
       !Number.isFinite(d.equity)||d.holdings!==day.holdings||!d.prefixes||
       Math.abs(d.cash+d.positions.reduce((a,p)=>a+p.shares*p.mark,0)-d.equity)>.01)
      throw Error('盘中日结对账失败 '+d.date);
    peak=Math.max(peak,d.equity);dd=Math.max(dd,1-d.equity/peak);
    const orders=new Map<string,MinuteEvent>();
    const fills:string[]=[];
    for(const e of d.events){
      if(e.draw){
        const a=e.draw;
        if(!s.simulation||a.path!==0||a.seed!==s.simulation.seed||a.event!==[e.code,a.at,a.side].join('/')||
           a.probability<0||a.probability>1||!Number.isFinite(a.probability)||drawEvent(a.event,a)!==a.draw||
           a.filled!==(a.draw<a.probability)||a.filled!==(e.action==='buy'||e.action==='sell')||
           a.filled&&(a.side!==e.action||e.shares!==a.tradable))throw Error('概率撮合回执无效 '+d.date);
      }
      if(e.action==='signal'||e.action==='exit')orders.set(e.code,e);
      if(e.action!=='buy'&&e.action!=='sell')continue;
      const o=orders.get(e.code);
      if(!o||e.order!==o.time||e.order>=e.time||e.time>896||
        (e.action==='buy'?o.action!=='signal'||opened.has(e.code):o.action!=='exit'||(opened.get(e.code)??d.date)>=d.date))
        throw Error('盘中成交时序或可售日期不符 '+d.date);
      if(e.action==='buy')opened.set(e.code,d.date);
      if(e.action==='sell'&&e.reason==='完成退出')opened.delete(e.code);
      fills.push(text(e));trades++;
    }
    if(!isDeepStrictEqual(day.fills,fills)||opened.size!==d.holdings)throw Error('逐笔回读不一致 '+d.date);
  }
  if(s.simulation&&(s.simulation.nav.length!==s.simulation.paths||s.simulation.nav[0]!==t.equity!/1e6||
      s.simulation.dd[0]!==dd))throw Error('模拟路径与主账不一致');
  if(dd!==t.drawdown||trades!==t.trades)throw Error('盘中研究成绩校验失败');
}
function cutTape(t:Tape,at:number):Tape{
  const stocks=t.stocks.map(s=>{
    let count=s.count;
    while(count&&t.bytes.readUInt32LE((s.off+count-1)*32)>at)count--;
    return {...s,count,mark:null};
  });
  // Strip future bytes, not just the corresponding lengths. This also catches accidental look-ahead
  // through a row index in a later refactor.
  const bytes=Buffer.alloc(stocks.reduce((n,s)=>n+s.count,0)*32);
  let off=0;
  for(const s of stocks){
    if(s.count)t.bytes.copy(bytes,off*32,s.off*32,(s.off+s.count)*32);
    s.off=off;off+=s.count;
  }
  return {...t,bytes,stocks,...(t.morning?{morning:{...t.morning,frames:Object.fromEntries(
    Object.entries(t.morning.frames).filter(([m])=>Number(m)<=at))}}:{}),market:t.market.filter(a=>a[0]<=at)};
}
type Replica={account:MinuteAccount;peak:number;dd:number;equity:number;buys:number;gaps:number;examples:Set<string>};
function append(t:Tape,plan:Plan,prior:MinuteAccount,check:boolean,archive:ReturnType<ReturnType<typeof bookLoader>['read']>,
                seed:string,estimate:boolean,replicas:Replica[]){
  const {books,digest}=archive;
  const depth=(path:number,at=900)=>view(books,{seed,path},estimate,at);
  const {account,equity,eligible,events,counts}=minuteDay(t,plan.rule,plan.execution,prior,900,depth(0));
  // Scores and the tape are immutable across paths. Never share cash, order
  // outcomes or carried positions. Path zero is always the recorded account.
  if(replicas.length){
    const r=plan.rule,p=plan.execution;
    const runner=()=>{
      if(r.version==='morning-v1'){
        const pool=morningSignals(t,r,p,900);
        return (a:MinuteAccount,i:number)=>morningDay(t,r,p,a,900,depth(i),pool);
      }
      const pool=afternoonSignals(t,r,p,900);
      return (a:MinuteAccount,i:number)=>minuteDay(t,r,p,a,900,depth(i),pool);
    };
    const run=runner();
    for(const [i,rep] of replicas.entries()){
      const out=run(rep.account,i+1);
      rep.account=out.account;rep.equity=out.equity;rep.peak=Math.max(rep.peak,out.equity);
      rep.dd=Math.max(rep.dd,1-out.equity/rep.peak);
      for(const e of out.events){if(e.action==='buy')rep.buys++;if(e.gap){
        rep.gaps++;
        if(rep.examples.size<32)rep.examples.add([t.date,e.code,e.gap].join(' '));
      }}
    }
  }
  const cuts=new Set([Math.min(895,plan.rule.start+5)]);
  if(check){
    for(const e of events)if(e.action==='signal'||e.action==='exit'||e.draw&&e.draw.limit)cuts.add(e.time);
    for(const at of cuts){
      const prefix=minuteDay(cutTape(t,at),plan.rule,plan.execution,prior,at,depth(0,at));
      if(!isDeepStrictEqual(prefix.events,events.filter(e=>e.time<=at)))throw Error('截断重放结果不同 '+t.date+' '+clock(at));
    }
  }
  const positions=Object.values(account.positions).map(({code,shares,mark})=>({code,shares,mark}));
  const record:MinuteRecord={date:t.date,sha:t.sha,...(t.cashActions?{cashActions:t.cashActions}:{}),...(digest?{depthSha:digest}:{}),...(t.morning?{factorSha:t.morning.sha}:{}),...(t.benchmarkSha?{benchmarkSha:t.benchmarkSha}:{}),universe:t.universe,eligible,uncertain:t.uncertain,estimated:t.estimated,
    audit:t.audit,counts,events,equity,cash:account.cash,holdings:positions.length,positions,prefixes:check?cuts.size:0};
  return {account,record};
}
function summarize(plan:Plan,records:MinuteRecord[],years:number,binding:string,replicas:Replica[],seed:string,source:string,estimate:boolean):TrialSummary{
  let peak=1e6,drawdown=0,trades=0;
  const daily=records.map(d=>{
    peak=Math.max(peak,d.equity);drawdown=Math.max(drawdown,1-d.equity/peak);
    const fills=d.events.filter(e=>e.action==='buy'||e.action==='sell').map(text);
    trades+=fills.length;
    return {date:d.date,equity:d.equity,cash:d.cash,holdings:d.holdings,
      selected:d.events.filter(e=>e.action==='signal').map(e=>e.code),fills};
  });
  const events=records.flatMap(r=>r.events);
  const minute:MinuteStudy={kind:'minute-research-v1',scope:minuteScope,...plan,digest:'',records,
    proxies:records.filter(r=>r.estimated).length,prefixes:records.reduce((n,r)=>n+r.prefixes,0),
    signals:events.filter(e=>e.action==='signal').length,missed:events.filter(e=>e.action==='miss').length};
  const draws=events.flatMap(e=>e.draw?[e.draw]:[]),gaps=events.filter(e=>e.gap).length;
  minute.simulation={seed,paths:replicas.length+1,source,allowEstimates:estimate,
    draws:draws.length,uncertain:draws.filter(a=>a.probability>0&&a.probability<1).length,
    rejected:draws.filter(a=>!a.filled).length,limit:draws.filter(a=>a.limit).length,
    book:draws.filter(a=>a.model==='depth-imbalance-v1').length,gaps,
    nav:[daily.at(-1)!.equity/1e6,...replicas.map(r=>r.equity/1e6)],
    dd:[drawdown,...replicas.map(r=>r.dd)],gapCounts:[gaps,...replicas.map(r=>r.gaps)],
    gapExamples:[...new Set([...records.flatMap(r=>r.events.filter(e=>e.gap).map(e=>[r.date,e.code,e.gap].join(' '))),
        ...replicas.flatMap(r=>[...r.examples])])].slice(0,64),
    buys:[events.filter(e=>e.action==='buy').length,...replicas.map(r=>r.buys)]};
  minute.digest=signature(minute);
  return {id:randomUUID(),phase:'research',years,from:daily[0]!.date,through:daily.at(-1)!.date,
    expected:daily.length,days:daily.length,trades,equity:daily.at(-1)!.equity,drawdown,allowed:true,
    reason:minuteScope,receipt:sha(binding+minute.digest),daily,minute};
}
export async function runMinuteStudy(input:{dir:string;dates:string[];plans:Plan[];signal:AbortSignal;
  capture?:(t:Tape,books:ReadonlyMap<string,import("./fund-execution.js").Tick>,day:MinuteRecord,account:MinuteAccount)=>void;
  paths?:number;seed?:string;books?:string;requireBooks?:boolean;binding:string;years:number;progress?:(n:number,total:number)=>void;output?:string}){
  const {dir,dates,signal,binding,years}=input;
  if(dates.length<2||dates.some((d,i)=>i&&dates[i-1]!>=d)||!input.plans.length)throw Error('缺少盘中回放日期或方案');
  const paths=input.paths??1,seed=input.seed??paperPath.seed,estimate=!input.requireBooks;
  if(!Number.isSafeInteger(paths)||paths<1||paths>2048)throw Error('模拟路径数须在 1 到 2048 之间');
  drawEvent('validate',{seed,path:0});
  const loader=bookLoader(input.books??join(dir,'books'));
  if(!estimate&&!loader.source)throw Error('未提供五档盘口档案');
  const index=inventory(dir),payouts=cashCalendar(dir,dates);
  const missing=dates.filter(d=>!index.has(d));
  if(missing.length)throw Error('分钟行情待补齐 '+missing[0]+' 等 '+missing.length+' 日，已保留原稿');
  const states=input.plans.map(plan=>({plan:{label:plan.label,rule:intradayRule.parse(plan.rule),execution:minuteExecution(plan.execution,plan.rule)},
    replicas:Array.from({length:paths-1},()=>({account:initialAccount(),peak:1e6,equity:1e6,dd:0,buys:0,gaps:0,examples:new Set<string>()})),
    account:initialAccount(),records:[] as MinuteRecord[]}));
  const factors=states.some(s=>s.plan.rule.version==='morning-v1')?factorLoader(dir,dates):undefined;
  const csi=states.some(s=>s.plan.rule.benchmark==='csi300')?csi300(dir):undefined;
  const gap=csi&&dates.find(date=>!csi.has(date));
  if(gap)throw Error('沪深300同步分钟待补齐 '+gap);
  const hash=createHash('sha256');
  for(const [i,date] of dates.entries()){
    signal.throwIfAborted();
    const tape=await readTape(dir,index.get(date)!);
    const actions=payouts.get(date);
    if(actions){tape.cashActions=actions;hash.update(JSON.stringify(actions));}
    const series=csi?.get(date),indexed=series?withCSI(tape,series):undefined;
    if(series&&i&&series.prev!==csi!.get(dates[i-1]!)?.close)throw Error('沪深300昨收与前一结算日不符 '+date);
    if(factors&&indexed){indexed.morning=factors(indexed);hash.update(indexed.morning.sha);}
    hash.update(tape.sha);
    if(series)hash.update(series.digest);
    const archive=loader.read(tape);
    if(archive.digest)hash.update(archive.digest);
    for(const state of states){
      const {account,record}=append(state.plan.rule.benchmark==='csi300'?indexed!:tape,state.plan,state.account,true,archive,seed,estimate,state.replicas);
      state.account=account;state.records.push(record);
      if(input.capture){
        if(states.length!==1||estimate||seed!==paperPath.seed||!indexed)throw Error("独立回执要求单账户、固定路径、真实盘口和沪深300");
        input.capture(indexed,archive.books,record,account);
      }
    }
    input.progress?.(i+1,dates.length);
  }
  signal.throwIfAborted();
  const fingerprint=hash.digest('hex');
  const results=states.map(({plan,records,replicas})=>summarize(plan,records,years,binding,replicas,seed,loader.source??"无盘口档案",estimate));
  for(const t of results){
    verifyStudy(t,dates,binding);
    if(!input.output)continue;
    const path=join(input.output,t.id),tmp=path+'.partial';
    mkdirSync(tmp,{recursive:true,mode:0o700});
    try{
      writeFileSync(join(tmp,'minute.json'),JSON.stringify({fingerprint,trial:t}),{mode:0o600});
      verifyStudy(JSON.parse(readFileSync(join(tmp,'minute.json'),'utf8')).trial,dates,binding);
      renameSync(tmp,path);
    }catch(e){rmSync(tmp,{force:true,recursive:true});throw e;}
  }
  return results;
}
