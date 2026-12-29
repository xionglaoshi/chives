import {describe,it,expect} from 'vitest';
import {gzipSync} from 'node:zlib';
import {join} from 'node:path';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {overnightExample,minuteExecution,intradayRule} from '../src/api/intraday.js';
import {initialAccount,minuteDay} from '../src/strategies/minute-engine.js';
import {type Tape,sha,minuteCoverage} from '../src/strategies/minute-tape.js';
import {runMinuteStudy,verifyStudy} from '../src/strategies/minute-replay.js';
import {researchDraft,sampleAllocation as allocation} from '../src/bots/minute-workshop.js';
import {fundStrategySchema} from '../src/strategies/catalog.js';
import {installFundPackage} from '../src/bots/fund-install.js';
import {randomUUID} from 'node:crypto';

const rule={...overnightExample,benchmark:'main-equal' as const,holdLimit:true};
const code='600001.SH';
const day1='2024-01-02',day2='2024-01-03';
function tape(date=day1,price=(t:number)=>t===870?10.45:t>870?10.41:10.4):Tape{
 const times=Array.from({length:241},(_,i)=>570+i+(i>120?90:0));
 const bytes=Buffer.alloc(32*times.length);
 times.forEach((t,i)=>{
   const a=price(t),v=a?10000:0;
   [t,a*100,a*100,a*100,a*100,v].forEach((x,k)=>bytes.writeUInt32LE(Math.round(x),i*32+k*4));
   bytes.writeDoubleLE(a*v,i*32+24);
 });
 return {date,schema:1,bytes,source:'test',estimated:false,universe:1,uncertain:0,sealed:1,touched:1,
   stocks:[{code,prev:10,age:20,hit:1,eligible:true,lo:9,up:11,total:1e9,floating:3e7,adv:2e6,
     off:0,count:241,mark:price(900)||null}],market:times.map(t=>[t,.5,1]),audit:{},sha:'test'};
}
const run=(t:Tape,prior=initialAccount(),r=rule,at=900)=>minuteDay(t,r,allocation,prior,at);
describe('minute clock',()=>{
 it('requires the high and retest on separate bars, sizes at next minute and never sells same day',()=>{
   const t=tape();
   const out=run(t);
   expect(out.events.map(x=>[x.time,x.action])).toEqual([[871,'signal'],[872,'buy']]);
   expect(out.account.positions[code]!.shares).toBe(500);
   expect(out.account.cash).toBeLessThan(1e6-500*10.4);
   expect(run(t,initialAccount(),rule,870).events).toEqual([]);
   expect(run(t,initialAccount(),rule,871).events).toEqual(out.events.slice(0,1));
   const changed=tape(day1,n=>n>871?9:n===870?10.45:n>870?10.41:10.4);
   expect(run(changed).events[0]).toEqual(out.events[0]);
   expect(run(tape(day1,()=>10.4)).events).toHaveLength(0);
   expect(()=>run(t,out.account)).toThrow(/时钟/);
 });
 it('tracks the prior close limit, support breaches, 5% exclusion, benchmark gaps and a blocked fill',()=>{
   const old=tape();old.stocks[0]!.age=21;
   expect(run(old).eligible).toBe(0);
   expect(run(old,initialAccount(),{...rule,limitStyle:'hit'}).events).toHaveLength(2);
   expect(run(tape(day1,t=>t===600?10:t===870?10.45:t>870?10.41:10.4)).counts['均线失守']).toBe(1);
   expect(run(tape(day1,t=>t===870?10.55:10.5)).events).toHaveLength(0);
   const gap=tape();gap.market=[];
   expect(run(gap).counts['基准缺失']).toBe(1);
   const late=tape(day1,t=>t===896?10.45:10.4);
   expect(run(late).events).toHaveLength(0);
   const locked=tape(day1,t=>t===872?11:t===870?10.45:t>870?10.41:10.4);
   expect(run(locked).events.at(-1)!.action).toBe('miss');
 });
 it('sells after the opening reversal, defers at the lower limit and resumes the next session',()=>{
   const entry=run(tape()).account;
   const sale=run(tape(day2,t=>t<576?10.7:10.5),entry);
   expect(sale.events.map(e=>[e.action,e.time])).toEqual([['exit',576],['sell',577]]);
   expect(sale.account.positions).toEqual({});
   const deferred=run(tape(day2,()=>9),entry);
   expect(deferred.account.positions[code]?.delayed).toBe(true);
   const next=run(tape('2024-01-04',()=>9.5),deferred.account);
   expect(next.events.at(1)?.action).toBe('sell');
   expect(next.events.at(1)?.time).toBe(572);
   const missing=tape(day2);missing.stocks=[];
   expect(run(missing,entry).account.positions[code]!.shares).toBe(500);
 });
 it('distinguishes a one-price lock, release, no exception, and a timed exit',()=>{
   const entry=run(tape()).account;
   const locked=run(tape(day2,()=>11),entry);
   expect(locked.events.map(e=>e.action)).toEqual(['hold']);
   expect(locked.account.positions[code]?.delayed).toBe(false);
   expect(run(tape(day2,t=>t<610?11:10.95),entry).events.map(e=>e.action)).toEqual(['hold','exit','sell']);
   expect(run(tape(day2,()=>11),entry,{...rule,holdLimit:false}).events[0]?.time).toBe(600);
   expect(run(tape(day2,()=>10.38),entry).events[1]?.time).toBe(601);
 });
 it('rejects incompatible rules, policy fields and installation of research results',()=>{
   expect(()=>intradayRule.parse({...rule,last:899})).toThrow();
   expect(()=>minuteExecution({...allocation,stopLossPct:5})).toThrow();
   const draft:any={mode:'new',profile:{name:'盘中研究员',portrait:'man-01',id:'minute_case_fund',introduction:'分时回踩研究'}};
   researchDraft(draft,rule,allocation);
   expect(()=>fundStrategySchema.parse({...draft.ready.package.strategy,executor:'fscore'})).toThrow();
   const dir=mkdtempSync(join(tmpdir(),'minute-refuse-'));
   try{
     expect(()=>installFundPackage({...draft.ready,requestId:randomUUID()},
       {installationRoot:dir,ownerId:'local',reservedIds:[],reservedNames:[],now:new Date(),catalogWorkshop:true})).toThrow(/分钟研究/);
   }finally{rmSync(dir,{recursive:true,force:true});}
 });
 it('reads hashed tapes, replays deterministically and rejects gaps or evidence edits',async()=>{
   const dir=mkdtempSync(join(tmpdir(),'minute-proof-'));
   try{
     const days=[tape(),tape(day2,t=>t<576?10.7:10.5)].map(({bytes,...h})=>{
       const data=gzipSync(Buffer.concat([Buffer.from(JSON.stringify(h)+'\n'),bytes]));
       writeFileSync(join(dir,h.date+'.bin.gz'),data);
       return {date:h.date,sha:sha(data),rows:241,stocks:1,estimated:false};
     });
     writeFileSync(join(dir,'2024-01.json'),JSON.stringify({days}));
     const input={dir,dates:[day1,day2],paths:16,plans:[{rule,execution:{...allocation,fixedAllocationPct:0.4},label:'样本'}],signal:new AbortController().signal,years:1,binding:'case'};
     const [a]=await runMinuteStudy(input),[b]=await runMinuteStudy(input);
     expect(a!.minute!.digest).toBe(b!.minute!.digest);
     expect(a!.minute!.simulation).toMatchObject({paths:16,book:0,gaps:2});
     expect(a!.trades).toBe(2);expect(a!.minute!.prefixes).toBe(4);
     expect(minuteCoverage(dir,[day1,day2],day2,3)).toMatchObject({ready:false,issue:expect.stringContaining('交易日历不足')});
     expect(()=>minuteCoverage(dir,[day1,day2],day2,0)).toThrow(/一至五年/);
     expect(minuteCoverage(dir,['2023-01-02','2023-01-03',day1,day2],day2,1).ready).toBe(false);
     await expect(runMinuteStudy({...input,dates:[...input.dates,'2024-01-04']})).rejects.toThrow(/补齐/);
     a!.minute!.records[0]!.events[0]!.time++;
     expect(()=>verifyStudy(a!,input.dates,'case')).toThrow();
     writeFileSync(join(dir,day1+'.bin.gz'),'x');
     await expect(runMinuteStudy(input)).rejects.toThrow(/指纹/);
   }finally{rmSync(dir,{recursive:true,force:true});}
 });
});
it('rejects future or stale live snapshots and stays idempotent after reopening a checkpoint',async()=>{
 const {advanceShadow}=await import('../src/strategies/minute-shadow.js');
 const dir=mkdtempSync(join(tmpdir(),'minute-live-'));
 const clock=(at:number)=>new Date(Date.parse(day1+'T00:00:00+08:00')+at*60000);
 const t=tape();
 const tick=(m:number)=>advanceShadow(dir,t,m,new Map(),[day1,day2],rule,allocation,clock(m));
 try{
   expect(()=>tick(570)).toThrow(/时钟/);
   t.stocks[0]!.count=1;t.stocks[0]!.mark=null;t.market=[[570,1,1]];
   expect(tick(570).repeated).toBe(false);
   expect(tick(570).repeated).toBe(true);
   t.market.push([572,1,1]);
   expect(()=>tick(572)).toThrow(/中断/);
   t.market=[[570,2,1],[571,1,1]];
   expect(()=>tick(571)).toThrow(/已见行情/);
   t.market[0]![1]=1;t.stocks[0]!.count++;
   expect(tick(571).repeated).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('uses a timestamped opposing book for shadow orders and cannot fall back to a bar',()=>{
 const t=tape();
 const empty=minuteDay(t,rule,allocation,initialAccount(),900,new Map());
 expect(empty.events.at(-1)?.action).toBe('miss');
 const tick={code,price:10.41,volume_shares:10000,prev_close:10,limit_down:9,limit_up:11,
   quote_time:day1+'T14:36:00+08:00',order_book:{bids:[],asks:[{price:10.41,shares:200}]}};
 const out=minuteDay(t,rule,allocation,initialAccount(),900,new Map([[code+'@876',tick]]));
 expect(out.events.at(-1)?.action).toBe('miss');
 tick.quote_time=day1+'T14:32:00+08:00';
 const good=minuteDay(t,rule,allocation,initialAccount(),900,new Map([[code+'@872',tick]]));
 expect(good.events.at(-1)?.shares).toBe(200);
 tick.order_book.asks[0]!.shares=6000;tick.volume_shares=1e6;
 const capped=()=>minuteDay(t,rule,allocation,initialAccount(),900,new Map([[code+'@872',tick]])).events.at(-1);
 expect(capped()?.shares).toBe(500);
 tick.price=10.43;
 expect(capped()?.action).toBe('miss');
});
it('uses the CSI 300 close of this minute only and never substitutes an equal-weight bar',async()=>{
 const {withCSI,csi300}=await import('../src/strategies/minute-tape.js');
 const dir=mkdtempSync(join(tmpdir(),'minute-csi-'));
 const prices=Array(240).fill(400000);
 const parts=[day1,400000,prices,400000,'test'];
 const file=join(dir,'000300.SH.json');
 const save=(digest:string)=>writeFileSync(file,JSON.stringify({schema:1,code:'000300.SH',days:[[...parts,digest]]}));
 try{
   expect(csi300(dir).size).toBe(0);
   expect(()=>minuteDay(tape(),overnightExample,allocation,initialAccount())).toThrow(/基准/);
   save('bad');
   expect(()=>csi300(dir)).toThrow(/指纹/);
   prices[211]=420000; // 14:32. At 14:31 the change is still 0%.
   save(sha(JSON.stringify(parts)));
   const indexed=withCSI(tape(),csi300(dir).get(day1)!);
   expect(indexed.market[119]?.[0]).toBe(690);
   expect(indexed.market[120]?.[0]).toBe(781);
   expect(indexed.market[210]).toEqual([871,0,1]);
   expect(minuteDay(indexed,overnightExample,allocation,initialAccount()).events[0]?.time).toBe(871);
   prices[210]=420000;
   const blocked=withCSI(tape(),{...csi300(dir).get(day1)!,prices});
   expect(minuteDay(blocked,overnightExample,allocation,initialAccount(),872).events).toEqual([]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('reopens every shadow checkpoint across two sessions, consumes one book per order and leaves no duplicates',async()=>{
 const {advanceShadow}=await import('../src/strategies/minute-shadow.js');
 const dir=mkdtempSync(join(tmpdir(),'minute-cross-'));
 const events:string[]=[];
 const limits={...rule,benchmark:'csi300' as const};
 try{
  for(const date of [day1,day2]){
   const first=date===day1,t=first?tape():tape(day2,t=>t<576?10.7:10.5);
   t.benchmark='csi300';
   const fillAt=first?872:577,price=first?10.41:10.5;
   const level={price,shares:1500};
   const tick={code,price,prev_close:10,volume_shares:30000,limit_up:11,limit_down:9,
     quote_time:date+(first?'T14:32:00+08:00':'T09:37:00+08:00'),
     order_book:{asks:first?[level]:[],bids:first?[]:[level]}};
   for(const [i,[at]] of t.market.entries()){
    if(at===898||at===899)continue;
    const partial={...t,bytes:t.bytes.subarray(0,(i+1)*32),market:t.market.slice(0,i+1),
      stocks:t.stocks.map(s=>({...s,count:i+1,mark:at===900?s.mark:null}))};
    const depth=at>=fillAt?new Map([[code+'@'+fillAt,tick]]):new Map();
    const stamp=new Date(Date.parse(date+'T00:00:00+08:00')+at*60000);
    const tickOnce=()=>advanceShadow(dir,partial,at,depth,[day1,day2],limits,allocation,stamp);
    const state=tickOnce();
    events.push(...state.events.map(e=>e.action));
    if(at===fillAt)expect(tickOnce().events).toEqual([]);
    if(at===900)expect(Object.keys(state.checkpoint.account.positions)).toEqual(first?[code]:[]);
   }
  }
  expect(events).toEqual(['signal','buy','exit','sell']);
 }finally{rmSync(dir,{recursive:true,force:true});}
},20000);
