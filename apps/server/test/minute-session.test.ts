import {describe,it,expect,vi,afterEach} from 'vitest';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {morningRule} from '../src/api/intraday.js';
import {liveSession,minuteSlot,firstBook,type MinuteSession} from '../src/strategies/minute-session.js';
import {auditMinuteMatches} from '../src/strategies/minute-ledger.js';
import {initialAccount,clock} from '../src/strategies/minute-engine.js';
import {WaveFund,auditOpeningBalances,type FundDay} from '../src/strategies/fund.js';
import {sha} from '../src/strategies/minute-tape.js';
import * as feed from '../src/strategies/morning-feed.js';
import * as archive from '../src/strategies/minute-archive.js';
const code='600001.SH',a='2026-01-08',b='2026-01-09';
const calendar=['2025-12-31','2026-01-05','2026-01-06','2026-01-07',a,b,'2026-01-12'];
const rule=morningRule.parse({version:'morning-v1',benchmark:'csi300',frequency:'1m',start:576,last:599,limitDays:5,
 capMin:50,capMax:500,gainAbove:7.5,gapMax:3,indexMin:-1,openingBreadth:50,volumePct:10,minRatio:.5,pullPct:.4,
 devPct:8,minScore:.35,pvFloor:.325,burst:5,burstPct:50,weakPct:10,trimGain:7,softLoss:8,hardLoss:9,
 sealedBy:571,otherBy:571,slipBps:10,capacityBps:1000});
const limits={maxSinglePct:100,maxTotalPct:100,maxPositions:1,maxDailyBuys:1};
const fields='m age cap gap gain pull dev impulse lvol todayhit last5 lvolshrink lvr5 push thrust osc slope lturnover idx hot market ym yp peerret peerpos lpeerup lpeerhit firsttouch lbreaks lockbars prevsealed yseal r1 r5 r20 sig20 lto1 lh20 persist streak'.split(' ');
function model(n:number){
 const v=Array(n).fill(0);
 return {columns:fields.slice(0,n),median:v,lo:v,hi:v,mean:v,sd:Array(n).fill(1),beta:[0,...v]};
}
const roots:string[]=[];
const temp=()=>{const dir=mkdtempSync(join(tmpdir(),'paper-clock-'));roots.push(dir);return dir;};
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true});});
const quote=(date:string,at:number,second=3)=>({code,prev_close:date===a?10:10.8,price:10.8,limit_up:11,limit_down:9,
 volume_shares:1e7,quote_time:date+'T'+clock(at)+':0'+second+'+08:00',
 order_book:{bids:[{price:10.8,shares:200000}],asks:[{price:10.8,shares:200000}]}});
function setup(){
 vi.useFakeTimers({toFake:['Date']});
 const dir=temp();
 const initial={date:calendar[3]!,cash:1e6,positions:[],trades:[],equity:1e6,pending:[]} as unknown as FundDay;
 const args:MinuteSession={repo:dir,base:dir,calendar,rule,limits,last:initial,opening:{...initialAccount(),last:initial.date},
   date:a,at:576,enabled:()=>true,gateway:{baseUrl:'http://localhost',fetchImpl:async()=>Response.json(
    {status:'ok',data:{quotes:[quote(args.date,args.at)]}})}};
 vi.spyOn(archive,'minuteNames').mockReturnValue(()=>code);
 vi.spyOn(feed,'sessionContext').mockResolvedValue({sourceDay:'2026-01-07',refs:{[code]:{hit:1,age:1,prior:10,
   total:1e9,floating:5e8,industry:'31',asOf:'2026-01-07',touchDay:'2026-01-07',adv:1e6,history:[1e6,...Array(13).fill(1)]}},
   model:{firstSignal:'2026-01-07',month:'2026-01',lastTraining:'2025-12-31',samples:200,seal1:model(18),seal2:model(40)}});
 vi.spyOn(feed,'currentIndex').mockImplementation(async()=>({...quote(a,576),price:4100,prev_close:4100}));
 vi.spyOn(feed,'quotes').mockImplementation(async(_,d)=>({[code]:{price:10.8,open:d===a?10.1:10.8,high:10.82,
   prev:d===a?10:10.8,up:11,lo:9,stamp:new Date().toISOString()}}));
 vi.spyOn(feed,'barsAt').mockImplementation(async(_,symbol,d,at)=>{
   const rows:feed.Row[]=[];
   for(let t=571;t<=at;t++){
     if(t>690&&t<=780)continue;
     const price=symbol!==code?4100:d===a&&t<=575?10.1+(t-571)*.18:10.8;
     rows.push({t,price,open:price,low:price,high:price,volume:1e6,amount:price*1e6});
   }
   return rows;
 });
 const run=(at:number,sec=1)=>{
   args.at=at;vi.setSystemTime(Date.parse(args.date+'T'+clock(at)+':00+08:00')+sec*1000);
   return liveSession(args);
 };
 return {args,run,initial,dir};
}
describe('immediate minute paper operation',()=>{
 it('opens a new ledger running, reconciles a next-minute buy and next-session sell, and respects manual pause',async()=>{
   const {args,run,initial,dir}=setup();
   const signal=await run(576);
   expect(signal?.day.pending[0]?.side).toBe('买入');
   expect(signal?.readings?.stocks.get(code)).toMatchObject({price:10.8,support:1});
   expect(signal?.readings?.minute).toBe(576);
   expect(signal?.day).not.toHaveProperty('readings');
   expect(signal?.day.trades).toHaveLength(0);
   await run(576,6);
   const buy=await run(577);
   expect(buy?.day.positions).toHaveLength(1);
   expect(buy?.day.trades[0]?.draw?.filled).toBe(true);
   expect(await run(577,8)).toBeUndefined();
   const today=(await run(900))!;
   expect(today.day.trades).toHaveLength(1);
   expect(auditMinuteMatches(today.day)).toBe(true);
   expect(auditOpeningBalances(today.day,[initial]).complete).toBe(true);
   args.last=today.day;args.opening=today.end;args.date=b;
   const exit=await run(571);
   expect(exit?.day.pending[0]?.side).toBe('卖出');
   expect(exit?.readings?.held?.code).toBe(code);
   expect(exit?.readings?.held?.mean).toBeGreaterThan(0);
   await run(571,6);
   const sale=(await run(572))!;
   expect(sale.day.positions).toHaveLength(0);
   expect(sale.day.trades[0]?.side).toBe('卖出');
   const tomorrow=(await run(900))!;
   expect(auditMinuteMatches(tomorrow.day)).toBe(true);
   expect(auditOpeningBalances(tomorrow.day,[today.day]).complete).toBe(true);
   const make=()=>new WaveFund(dir,dir,'early_fund','early',true,{intraday:rule,execution:limits});
   const fresh=make();
   const {day}=today;
   day.previous='';
   tomorrow.day.previous=sha(JSON.stringify(day));
   fresh.change('clone',new Date(),[day,tomorrow.day]);
   expect(fresh.running).toBe(true);expect(fresh.minutePending).toBe(false);
   expect(day.benchmark).toBe(410000);
   expect(fresh.workbenchOverview(true).series.map(row=>row[2])).toEqual([null,null]);
   const folder=join(dir,'runtime','marketdata');
   mkdirSync(folder,{recursive:true});
   writeFileSync(join(folder,'H00985.json'),JSON.stringify({code:'H00985',
     provider:'https://www.csindex.com.cn/csindex-home/perf/index-perf',closes:{[a]:6600,[b]:6610}}));
   expect(fresh.workbenchOverview(true).series.map(row=>row[2])).toEqual([6600,6610]);
   expect(fresh.workbenchContext().days[0]?.benchmark).toBe(410000);
   fresh.change('pause',new Date());
   expect(make().running).toBe(false);
   fresh.change('resume',new Date());
   expect(make().running).toBe(true);
   const file=join(fresh.directory,'account.json'),{state}=JSON.parse(readFileSync(file,'utf8'));
   state.status='paused';state.minutePending=true;
   writeFileSync(file,JSON.stringify({state,hash:sha(JSON.stringify(state))}));
   const old=make();
   expect(old.running).toBe(false);
   old.change('resume',new Date());
   expect(make().running).toBe(true);expect(make().minutePending).toBe(false);
   expect(make().report().trades).toHaveLength(2);
   expect(()=>old.change('resume',new Date())).toThrow();
 });
 it('does not infer a fill from missing depth or trade a signal observed before launch',async()=>{
   const {run}=setup();
   await run(576);
   const noBook=(await run(577))!;
   expect(noBook.day.trades).toHaveLength(0);
   expect(noBook.day.omissions.some(x=>x.reason.includes('盘口'))).toBe(true);
   const late=(await run(850))!;
   expect(late.day.trades).toHaveLength(0);expect(late.day.pending).toHaveLength(0);
   expect(late.note).toContain('未补单');
 });
 it('settles only observed positions on waking without backdating any order',async()=>{
   const {args,run}=setup();
   await run(576);await run(576,6);
   const intraday=(await run(577))!;
   expect(intraday.day.trades).toHaveLength(1);
   args.at=900;args.recovery=true;
   vi.setSystemTime(Date.parse(b+'T08:00:00+08:00'));
   args.gateway.fetchImpl=async(_,options)=>{
     const {args:{code:symbol}}=JSON.parse(String(options?.body));
     return Response.json({status:'ok',data:{adjust:'none',code:symbol,bars:[{time:a,close:symbol===code?10.9:4050}]}});
   };
   const recovered=(await liveSession(args))!;
   expect(recovered.day.trades).toEqual(intraday.day.trades);
   expect(recovered.day.positions[0]!.close).toBe(10.9);
   expect(recovered.day.benchmark).toBe(405000);
   expect(auditMinuteMatches(recovered.day)).toBe(true);
 });
 it('never converts an order into a retroactive purchase when the next minute was missed',async()=>{
   const {run}=setup();
   await run(576);await run(576,6);
   const later=(await run(578))!;
   expect(later.day.trades).toHaveLength(0);expect(later.day.positions).toHaveLength(0);
   expect(later.day.omissions.length).toBeGreaterThan(0);
 });
 it('does not start a disabled clock and checks the last, actually observed entry time',async()=>{
   const {args,run}=setup();
   args.enabled=()=>false;
   expect(await run(576)).toBeUndefined();
   args.enabled=()=>true;
   expect((await run(850))!.day.minuteMatch?.events).toHaveLength(0);
 });
 it('uses only the post-decision book, only completed bars, and the Shanghai trading clock',()=>{
   const q=quote(a,576),t=Date.parse(q.quote_time);
   expect(firstBook(q,code,t,t+1,t+1000)).toBe(false);
   expect(firstBook(q,code,t-1,t-1,t+1000)).toBe(false);
   expect(firstBook(q,code,t-1,t+1,t+1000)).toBe(true);
   const bar={time:a+'T09:31:00+08:00',open:10,low:10,high:10,close:10,volume_shares:1000,amount_yuan:10000};
   expect(feed.completedBars([bar,{...bar,time:a+'T09:32:00+08:00'}],a,571)).toHaveLength(1);
   expect(()=>feed.completedBars([bar],a,572)).toThrow();
   expect(minuteSlot(new Date(a+'T12:59:00+08:00')).at).toBeNull();
   expect(minuteSlot(new Date(a+'T13:01:00+08:00')).at).toBe(781);
 });
});
