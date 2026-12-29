import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {intradayRule,minuteExecution,minuteScope,type IntradayRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {TrialSummary} from './creation-history.js';
import {initialAccount,minuteDay,clock,type MinuteEvent,type MinuteAccount} from './minute-engine.js';
import {inventory,readTape,sha,csi300,withCSI,type Tape} from './minute-tape.js';

type Plan={rule:IntradayRule;execution:ExecutionPolicy;label:string};
export type MinuteRecord={date:string;sha:string;benchmarkSha?:string;universe:number;eligible:number;uncertain:number;
  estimated:boolean;audit:Record<string,number>;counts:Record<string,number>;events:MinuteEvent[];equity:number;
  cash:number;holdings:number;positions:{code:string;shares:number;mark:number}[];prefixes:number};
export type MinuteStudy={kind:'minute-research-v1';scope:string;rule:IntradayRule;execution:ExecutionPolicy;
  label:string;digest:string;proxies:number;prefixes:number;signals:number;missed:number;
  records:MinuteRecord[];alternatives?:{label:string;annual:number;total:number;dd:number;trades:number;digest:string}[]};
const text=(e:MinuteEvent)=>clock(e.time)+' '+e.code+' '+(e.action==='buy'?'买入':'卖出')+' '+e.shares+' 股 × '+e.price+
  '，费用 '+e.cost+' 元，委托 '+clock(e.order!);
const signature=(study:MinuteStudy)=>sha(JSON.stringify([study.kind,study.rule,study.execution,study.records]));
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
  return {...t,bytes,stocks,market:t.market.filter(a=>a[0]<=at)};
}
function append(t:Tape,plan:Plan,prior:MinuteAccount,check:boolean){
  const {account,equity,eligible,events,counts}=minuteDay(t,plan.rule,plan.execution,prior);
  const cuts=new Set([Math.min(895,plan.rule.start+5)]);
  if(check){
    for(const e of events)if(e.action==='signal'||e.action==='exit')cuts.add(e.time);
    for(const at of cuts){
      const prefix=minuteDay(cutTape(t,at),plan.rule,plan.execution,prior,at);
      if(!isDeepStrictEqual(prefix.events,events.filter(e=>e.time<=at)))throw Error('截断重放结果不同 '+t.date+' '+clock(at));
    }
  }
  const positions=Object.values(account.positions).map(({code,shares,mark})=>({code,shares,mark}));
  const record:MinuteRecord={date:t.date,sha:t.sha,...(t.benchmarkSha?{benchmarkSha:t.benchmarkSha}:{}),universe:t.universe,eligible,uncertain:t.uncertain,estimated:t.estimated,
    audit:t.audit,counts,events,equity,cash:account.cash,holdings:positions.length,positions,prefixes:check?cuts.size:0};
  return {account,record};
}
function summarize(plan:Plan,records:MinuteRecord[],years:number,binding:string):TrialSummary{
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
  minute.digest=signature(minute);
  return {id:randomUUID(),phase:'research',years,from:daily[0]!.date,through:daily.at(-1)!.date,
    expected:daily.length,days:daily.length,trades,equity:daily.at(-1)!.equity,drawdown,allowed:true,
    reason:minuteScope,receipt:sha(binding+minute.digest),daily,minute};
}
export async function runMinuteStudy(input:{dir:string;dates:string[];plans:Plan[];signal:AbortSignal;
  binding:string;years:number;progress?:(n:number,total:number)=>void;output?:string}){
  const {dir,dates,signal,binding,years}=input;
  if(dates.length<2||dates.some((d,i)=>i&&dates[i-1]!>=d)||!input.plans.length)throw Error('缺少盘中回放日期或方案');
  const index=inventory(dir);
  const missing=dates.filter(d=>!index.has(d));
  if(missing.length)throw Error('分钟行情待补齐 '+missing[0]+' 等 '+missing.length+' 日，已保留原稿');
  const states=input.plans.map(plan=>({plan:{label:plan.label,rule:intradayRule.parse(plan.rule),execution:minuteExecution(plan.execution)},
    account:initialAccount(),records:[] as MinuteRecord[]}));
  const csi=states.some(s=>s.plan.rule.benchmark==='csi300')?csi300(dir):undefined;
  const gap=csi&&dates.find(date=>!csi.has(date));
  if(gap)throw Error('沪深300同步分钟待补齐 '+gap);
  const hash=createHash('sha256');
  for(const [i,date] of dates.entries()){
    signal.throwIfAborted();
    const tape=await readTape(dir,index.get(date)!);
    const series=csi?.get(date),indexed=series?withCSI(tape,series):undefined;
    if(series&&i&&series.prev!==csi!.get(dates[i-1]!)?.close)throw Error('沪深300昨收与前一结算日不符 '+date);
    hash.update(tape.sha);
    if(series)hash.update(series.digest);
    for(const state of states){
      const {account,record}=append(state.plan.rule.benchmark==='csi300'?indexed!:tape,state.plan,state.account,true);
      state.account=account;state.records.push(record);
    }
    input.progress?.(i+1,dates.length);
  }
  signal.throwIfAborted();
  const fingerprint=hash.digest('hex');
  const results=states.map(({plan,records})=>summarize(plan,records,years,binding));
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
