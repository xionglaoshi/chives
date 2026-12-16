import { expect,it,vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync,renameSync,rmSync,writeFileSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WaveFund,auditFundOpenings,auditFundSession,openingQuoteReceipts,lot,type Tick,type Planner } from '../src/strategies/fund.js';
import type { WaveDay } from '../src/api/protocol.js';
import { SignalHub } from '../src/events/signals.js';
import { Store } from '../src/store/index.js';
import { fixtureBook } from './fund-fixtures.js';
import { FundUsage } from '../src/settings/fund-usage.js';
import { fundCatalog } from '../src/strategies/catalog.js';
import { fileURLToPath } from 'node:url';
const dates=['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11'];
const code=(i:number)=>'60000'+i+'.SH';
const board=(date:string):WaveDay=>({date,generated:date,version:'v1',picks:[],coverage:{expected:6,valid:6,status:'complete'},
  stocks:Array.from({length:6},(_,i)=>({code:code(i),name:'样本'+i,round:1,events:date===dates[0]?['启动']:i?[]:date===dates[1]?['确认失败移出']:['主升浪移出'],price:10,change:0,gap:0,volumeRatio:1}))});
const plan:Planner=async input=>input.candidates.map((x,i)=>({code:x.code,budget:i?10000:400000,reason:'验证自主仓位'}));
function fixture(publishSignals=false){
 const dir=mkdtempSync(join(tmpdir(),'wave-local-')),daily=join(dir,'test.db'),db=new DatabaseSync(daily);
 db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
 for(const date of dates)for(let i=0;i<6;i++)db.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run(code(i),date);
 db.close();
 let fund=new WaveFund('',dir,'wave_fund','zhushenglang',publishSignals),at=new Date(dates[0]+'T09:00:00+08:00');
 fund.change('clone',at);
 return {dir,get at(){return at;},get fund(){return fund;},restart(){fund=new WaveFund('',dir,'wave_fund','zhushenglang',publishSignals);},cleanup(){rmSync(dir,{recursive:true,force:true});},
 async run(i:number,time:string,planner:Planner=plan,overrides:Partial<Tick>={}){
   at=new Date(dates[i]+'T'+time+':00+08:00');
   await fund.tick(()=>at,dates,async d=>board(d),daily,async codes=>codes.map(code=>({code,quote_time:at.toISOString(),price:10,prev_close:10,limit_up:11,limit_down:9,volume_shares:3000000,order_book:fixtureBook(10),...overrides})),planner);
   return fund.report().last!;
 }};
}
it.each([1_001_000,1_000_000,999_000])('annualizes the first live and settled valuation at %i',async equity=>{
 const f=fixture();
 try{
  await f.run(0,'16:00');
  const file=join(f.fund.directory,'account.json');
  const {state}=JSON.parse(readFileSync(file,'utf8'));
  const first={...state.days[0],equity};
  for(const live of [true,false]){
   state.days=live?[]:[first];
   state.live=live?first:undefined;
   writeFileSync(file,JSON.stringify({state,hash:createHash('sha256').update(JSON.stringify(state)).digest('hex')}));
   f.restart();
   const summary=f.fund.performanceSummary();
   expect(summary.fundAnnualizedReturn).toBeCloseTo((equity/1_000_000)**365.25-1,10);
   const report=f.fund.report();
   expect(report).toMatchObject(summary);
   expect(report.drawdown).toBeCloseTo(Math.max(0,1-equity/1_000_000));
   expect(report.liveAsOf).toBe(live?first.generated:undefined);
   expect(report.curve).toHaveLength(live?0:1);
  }
 }finally{f.cleanup();}
});

it('uses verified valuations for the same net value and annual return in the roster and report',async()=>{
 const f=fixture();
 try{
  expect(f.fund.performanceSummary()).toEqual({fundNetAssetValue:1,fundAnnualizedReturn:null});
  await f.run(0,'16:00');
  const file=join(f.fund.directory,'account.json');
  const {state}=JSON.parse(readFileSync(file,'utf8'));
  const first=state.days[0];
  const latest={...first,date:'2027-12-07',equity:1_127_800};
  state.days=[first,latest];
  function reloadLedger(){
   writeFileSync(file,JSON.stringify({state,hash:createHash('sha256').update(JSON.stringify(state)).digest('hex')}));
   f.restart();
  }
  reloadLedger();
  const performance=f.fund.performanceSummary();
  expect(performance.fundNetAssetValue).toBe(1.1278);
  expect(performance.fundAnnualizedReturn).toBeCloseTo(1.1278 ** (365.25/365)-1,10);
  expect(f.fund.report()).toMatchObject(performance);
  first.equity=null;
  reloadLedger();
  expect(f.fund.performanceSummary()).toEqual({fundNetAssetValue:1.1278,fundAnnualizedReturn:null});
  latest.equity=null;
  reloadLedger();
  expect(f.fund.performanceSummary()).toEqual({fundNetAssetValue:null,fundAnnualizedReturn:null});
 }finally{f.cleanup();}
});

it('preserves accepted orders and applies the entry rule to their positions across a rule switch and restart',async()=>{
 const f=fixture();
 try{
  const official=fundCatalog(fileURLToPath(new URL('../../../',import.meta.url))).find(row=>row.id==='zhushenglang')!;
  const previous={...official,id:'wave_test',botId:'wave_test_fund',executor:'zhushenglang' as const,
    nativeParameters:{minimumEntryVolumeRatio:0,minimumTrendScore:0}};
  const next={...previous,nativeParameters:{...previous.nativeParameters,minimumEntryVolumeRatio:2}};
  let fund=new WaveFund('',f.dir,previous.botId,previous.id,false,previous);
  const date=(day:number,time:string)=>new Date(dates[day]+'T'+time+':00+08:00');
  fund.change('clone',date(0,'09:00'));
  const snapshot=(d:string,old:boolean)=>{
   const input=board(d);
   return {...input,version:'wave_test-v1',stocks:input.stocks.map((stock,i)=>({
    ...stock,events:old?i!==0?[]:d===dates[0]?['启动']:['主升浪移出']:i===1?['启动']:[],
   }))};
  };
  const historical=vi.fn(async (_rules,d:string)=>snapshot(d,true));
  const run=(day:number,time:string,old=false)=>{
   const at=date(day,time);
   return fund.tick(()=>at,dates,async d=>snapshot(d,old),join(f.dir,'test.db'),async codes=>codes.map(code=>({
    code,quote_time:at.toISOString(),price:10,prev_close:10,limit_up:11,limit_down:9,
    volume_shares:3000000,order_book:fixtureBook(10),
   })),plan,undefined,undefined,undefined,undefined,undefined,historical);
  };
  await run(0,'16:00',true);
  const settled=fund.report().last;
  const version=fund.report().version;
  expect(settled?.pending.map(order=>order.code)).toEqual([code(0)]);
  const receipt='a'.repeat(64);
  expect(()=>fund.activateRules(previous,next,dates[1],dates,receipt,date(1,'09:00'))).toThrow('开盘准备');
  fund.activateRules(previous,next,dates[1],dates,receipt,date(1,'08:00'));
  const newVersion=fund.report().version;
  expect(newVersion).not.toBe(version);
  expect(fund.report().last).toEqual(settled);
  fund=new WaveFund('',f.dir,next.botId,next.id,false,next);
  fund.activateRules(previous,next,dates[1],dates,receipt,date(1,'08:00'));
  expect(fund.report().ruleTransitions).toEqual([
   expect.objectContaining({from:version,to:newVersion,effectiveDay:dates[1],receipt}),
  ]);
  await run(1,'09:30');
  await run(1,'16:00');
  expect(historical).toHaveBeenCalledExactlyOnceWith(previous,dates[1]);
  expect(fund.report().last?.pending).toEqual([
   expect.objectContaining({code:code(0),side:'卖出',ruleVersion:version}),
   expect.objectContaining({code:code(1),side:'买入',ruleVersion:newVersion}),
  ]);
 }finally{f.cleanup();}
});

it('links buy explanations to the accepted input and labels legacy settlement evidence',async()=>{
 const f=fixture();
 try{
  await f.run(0,'16:00');
  const file=join(f.fund.directory,'account.json');
  const closing=f.fund.report().last!;
  const planned=closing.pending.find(order=>order.code===code(0))!;
  expect(planned.strategyBasis).toMatchObject({
    source:'decision', snapshot:closing.snapshot, events:['启动'], modelReason:'验证自主仓位',
    checks:[{stage:'买入',label:'启动',passed:true,actual:null,threshold:null}],
  });
  await f.run(1,'09:30');
  const past=readFileSync(file,'utf8');
  expect(f.fund.report().trades.find(order=>order.code===planned.code)?.strategyBasis)
    .toEqual(planned.strategyBasis);
  const context=f.fund.context(planned.code+' '+dates[1]);
  expect(context).toContain('"strategyBasis":{"source":"decision"');
  expect(readFileSync(file,'utf8')).toBe(past);

  const {state}=JSON.parse(past);
  const historical = state.days[0];
  const legacyPlan = historical.pending.find((order:{code:string})=>order.code===planned.code);
  const legacyTrade = state.live.trades.find((order:{code:string})=>order.code===planned.code);
  delete legacyPlan.decisionId;
  delete legacyTrade.decisionId;
  delete historical.evidence.find((stock:{code:string})=>stock.code===planned.code).entryChecks;
  const write = () => writeFileSync(file, JSON.stringify({
    state, hash:createHash('sha256').update(JSON.stringify(state)).digest('hex'),
  }));
  write();
  f.restart();
  expect(f.fund.report().trades.find(order=>order.code===planned.code)?.strategyBasis).toEqual({
    source:'settlement', snapshot:closing.snapshot, events:['启动'], checks:[],
  });

  legacyTrade.reason = '另一笔委托的文字';
  write();
  f.restart();
  expect(f.fund.report().trades.find(order=>order.code===planned.code)?.strategyBasis).toBeUndefined();
 }finally{f.cleanup();}
});

it('reads historical omissions by the recorded settlement date after restart',async()=>{
 const f=fixture();
 try{
  const closed=await f.run(0,'16:00',async()=>[]);
  expect(closed.omissions).toHaveLength(6);
  await f.run(1,'16:00');
  expect(f.fund.report().last?.omissions).toEqual([]);
  f.restart();
  expect(f.fund.omissionHistory(dates[0])).toEqual({dates:[dates[0]],records:closed.omissions});
  expect(f.fund.omissionHistory(dates[1])).toEqual({dates:[dates[0]],records:[]});
  expect(new WaveFund('',f.dir,'turtle_fund','turtle').omissionHistory(dates[0])).toEqual({dates:[],records:[]});
 }finally{f.cleanup();}
});
it('recovers only unfinished close allocations after restart, preserving the original buy and mechanical exit',async()=>{
 const f=fixture(true);
 const dir=f.dir;
 const fundFile=()=>join(f.fund.directory,'account.json');
 const candidates=Array.from({length:25},(_,i)=>({...board(dates[0]!).stocks[0]!,
   code:'6010'+String(i).padStart(2,'0')+'.SH',name:'候选'+i}));
 const buyFirst:Planner=async input=>input.candidates.map((stock,i)=>
   ({code:stock.code,budget:i?0:100_000,reason:i?'暂观望':'保留原计划'}));
 const run=(i:number,time:string,planner:Planner)=> {
   const date=dates[i]!,at=new Date(date+'T'+time+':00+08:00');
   return f.fund.tick(()=>at,dates,async day=>day===dates[1]?{...board(day),stocks:[
     {...board(day).stocks[0]!,events:['主升浪移出']},...candidates,
   ]}:day===dates[2]?{...board(day),stocks:[board(dates[0]!).stocks[2]!]}:board(day),
   join(dir,'test.db'),async codes=>codes.map(code=>({code,quote_time:at.toISOString(),price:10,
     prev_close:10,limit_up:11,limit_down:9,volume_shares:3_000_000,order_book:fixtureBook(10)})),planner);
 };
 try{
   await f.run(0,'16:00',buyFirst);
   await f.run(1,'09:31',buyFirst);
   const failSecond:Planner=async (input,runtime)=>{
     if(input.batch.index===2)throw Error('model unavailable');
     return buyFirst(input,runtime);
   };
   await run(1,'16:00',failSecond);
   const original=f.fund.decisionEvidence(dates[1])!;
   const originalClose=JSON.parse(readFileSync(fundFile(),'utf8')).state.days[1];
   expect(original.outcome).toBe('partial');
   expect(originalClose.pending).toMatchObject([
     {code:code(0),side:'卖出'},{code:candidates[0]!.code,side:'买入',decisionId:original.id},
   ]);
   f.restart();
   const never=vi.fn<Planner>(async()=>[]);
   await run(1,'16:01',never);
   expect(never).not.toHaveBeenCalled();
   const retry=vi.fn<Planner>(async input=>{
     expect(input.date).toBe(dates[1]);
     expect(input.candidates.map(candidate=>candidate.code)).toEqual([candidates[24]!.code]);
     expect(input.reserved).toMatchObject([{code:candidates[0]!.code,budget:100_000}]);
     expect(input.cash).toBeCloseTo(originalClose.cash-100_000,2);
     return [{code:candidates[24]!.code,budget:60_000,reason:'核对剩余现金后建仓'}];
   });
   await run(2,'09:22',retry);
   expect(retry).toHaveBeenCalledOnce();
   const recovered=f.fund.decisionEvidence(dates[2])!;
   expect(recovered).toMatchObject({phase:'close',snapshot:original.snapshot,outcome:'complete',plannedCash:60_000});
   expect(recovered.id).not.toBe(original.id);
   expect(JSON.parse(readFileSync(fundFile(),'utf8')).state.days[1]).toEqual(originalClose);
   expect(f.fund.report().last?.omissions.some(row=>row.code===candidates[24]!.code)).toBe(false);
   expect(f.fund.report().reservedBuyBudget).toBe(160_000);
   expect(f.fund.context(candidates[24]!.code)).toContain('核对剩余现金后建仓');
   expect(f.fund.radarScope(dates[1],dates[2]!).orders).toEqual([code(0),candidates[0]!.code,candidates[24]!.code]);
   f.restart();
   await run(2,'09:31',never);
   await run(2,'09:32',never);
   expect(never).not.toHaveBeenCalled();
   expect(f.fund.report().trades.filter(trade=>trade.date===dates[2])).toMatchObject([
     {code:candidates[24]!.code,side:'买入',decisionId:recovered.id,price:10},
     {code:candidates[0]!.code,side:'买入',decisionId:original.id,price:10},
     {code:code(0),side:'卖出',price:10},
   ]);
   expect(f.fund.decisionEvidence(undefined,original.id)).toEqual(original);
   expect(f.fund.decisionEvidence(undefined,recovered.id)).toEqual(recovered);
   // Simulated holdings must have a close mark before a separate new close decision.
   const daily=new DatabaseSync(join(dir,'test.db'));
   for(const stock of [candidates[0]!,candidates[24]!])
     daily.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run(stock.code,dates[2]!);
   daily.close();
   await run(2,'16:00',buyFirst);
   f.restart();
   expect(f.fund.report().last?.pending).toMatchObject([{code:code(2),signal:dates[2],side:'买入'}]);
   expect(f.fund.decisionEvidence(undefined,recovered.id)).toEqual(recovered);
   const events:unknown[]=[];
   f.fund.flushSignals(batch=>events.push(...batch));
   expect(events).toEqual(expect.arrayContaining([
     expect.objectContaining({kind:'trade.plan',payload:expect.objectContaining({
       phase:'close-retry',plannedFor:dates[2],snapshot:original.snapshot,decisionId:recovered.id,
     })}),
   ]));
 }finally{f.cleanup();}
});

it.each(['open passed','paused then resumed'] as const)('expires unfinished allocations if %s',async mode=>{
 const f=fixture();
 try{
   await f.run(0,'16:00',async()=>{throw Error('model unavailable');});
   if(mode==='paused then resumed'){
     f.fund.change('pause',new Date(dates[0]+'T16:01:00+08:00'));
     f.fund.change('resume',new Date(dates[0]+'T16:02:00+08:00'));
   }
   f.restart();
   const planner=vi.fn<Planner>(plan);
   await f.run(1,mode==='open passed'?'09:30':'09:20',planner);
   expect(planner).not.toHaveBeenCalled();
   expect(f.fund.report()).toMatchObject({trades:[],reservedBuyBudget:0});
   expect(f.fund.decisionEvidence(dates[0])?.outcome).toBe('rejected');
 }finally{f.cleanup();}
});
it('keeps a three-session volume fade as an observation in the account and daily review',async()=>{
 const f=fixture();
 const account=new WaveFund('',f.dir,'volume_fund','volume');
 const d=join(f.dir,'test.db');
 const first=new Date(dates[0]+'T09:00:00+08:00');
 account.change('clone',first);
 const run=async(date:string,time:string)=>{
   const stamp=new Date(date+'T'+time+':00+08:00');
   await account.tick(()=>stamp,dates,async day=>{
     const sample=board(day);
     return {...sample,stocks:[{...sample.stocks[0]!,events:day===dates[0]?['可买入']:[],
       evidence:{signalVolume:3000,signalHigh:11,factor:1,recentVolumeMax3:999,recentHigh3:11}}]};
   },d,async()=>[{code:code(0),quote_time:stamp.toISOString(),price:10,prev_close:10,limit_up:11,limit_down:9,
     volume_shares:3_000_000,order_book:fixtureBook(10)}],plan);
 };
 try{
   await run(dates[0]!,'16:00');
   await run(dates[1]!,'09:34');
   await run(dates[1]!,'16:00');
   await run(dates[2]!,'16:00');
   expect(account.report().last?.positions[0]?.trend).not.toBe('量能衰减观察');
   await run(dates[3]!,'16:00');
   expect(account.report().last?.positions[0]?.trend).toBe('量能衰减观察');
   expect(account.report().last?.pending).toEqual([]);
   expect(account.report().reviews[0]?.lines.join(' ')).toContain('成交量低于信号量三分之一');
 }finally{f.cleanup();}
});
it('recovers a delayed close after restart without changing the settlement, trades or sell plan',async()=>{
 const f=fixture(true),store=Store.open(f.dir);
 const hub=new SignalHub(store.db,()=>f.at);
 const daily=join(f.dir,'test.db'),file=join(f.fund.directory,'account.json');
 const rawDay=()=>JSON.parse(readFileSync(file,'utf8')).state.days[2];
 const modifyBar=(sql:string,...args:(string|number)[])=>{
  const db=new DatabaseSync(daily);
  try{db.prepare(sql).run(...args);}finally{db.close();}
 };
 const noPlan=vi.fn<Planner>(async()=>{throw Error('估值补记不应调用模型');});
 try{
  await f.run(0,'15:30');
  await f.run(1,'09:30');
  await f.run(1,'15:30');
  modifyBar('DELETE FROM bars WHERE code=? AND date=?',code(0),dates[2]!);
  const missing=await f.run(2,'15:30');
  const settled=rawDay();
  expect(missing).toMatchObject({equity:null,pending:[{code:code(0),side:'卖出'}]});
  expect(missing.gaps).toHaveLength(1);
  f.fund.flushSignals(events=>hub.publishMany(events));
  expect(hub.read({kinds:['fund.settlement']})).toHaveLength(3);
  f.restart();
  // A different adjustment factor still requires the company action to be verified.
  modifyBar('INSERT INTO bars VALUES(?,?,?,?,?)',code(0),dates[2]!,11,2,3_000_000);
  expect((await f.run(2,'16:15',noPlan)).equity).toBeNull();
  expect(f.fund.report().valuationCorrections).toHaveLength(0);
  modifyBar('UPDATE bars SET adj_factor=1 WHERE code=? AND date=?',code(0),dates[2]!);
  const recovered=await f.run(2,'16:30',noPlan);
  const bumped=missing.positions[0]!.shares;
  expect(recovered).toMatchObject({cash:missing.cash,equity:missing.cash+
    missing.positions.reduce((sum,pos)=>sum+pos.close*pos.shares,0)+bumped,pending:missing.pending,gaps:[]});
  expect(recovered.positions[0]).toMatchObject({close:11});
  expect(rawDay()).toEqual(settled);
  expect(f.fund.report().reviews[0]?.details?.checks.find(row=>row.label==='估值与公司行动')?.state).toBe('已核对');
  expect(f.fund.report().valuationCorrections).toMatchObject([{date:dates[2],source:'cn-daily-store',
    prices:[{code:code(0),close:11,factor:1,volume:3_000_000}]}]);
  f.fund.flushSignals(events=>hub.publishMany(events));
  f.restart();
  expect((await f.run(2,'17:00',noPlan)).equity).toBe(recovered.equity);
  f.fund.flushSignals(events=>hub.publishMany(events));
  expect(hub.read({kinds:['fund.valuation']})).toHaveLength(1);
  expect(hub.read({kinds:['fund.settlement']})).toHaveLength(3);
  expect(hub.read({kinds:['trade.plan']})).toHaveLength(3);
  const next=await f.run(3,'09:31',noPlan,{prev_close:11,limit_up:12.1,limit_down:9.9});
  expect(next.trades).toMatchObject([{code:code(0),side:'卖出',status:'已成交'}]);
  expect(noPlan).not.toHaveBeenCalled();
  expect(rawDay()).toEqual(settled);
  expect(auditFundOpenings(file,dates[3])).toMatchObject({complete:true,receipts:[{orders:1,fills:1}]});
 }finally{store.close();f.cleanup();}
});

it('keeps a later accounting checkpoint while backfilling an earlier session with delayed bars',async()=>{
 const f=fixture();
 try{
   await f.run(0,'15:30');
   await f.run(1,'09:30');
   const daily=join(f.dir,'test.db'),aside=join(f.dir,'offline.db');
   const db=new DatabaseSync(daily);
   try{db.prepare('DELETE FROM bars WHERE date=?').run(dates[1]!);}finally{db.close();}
   renameSync(daily,aside);
   expect((await f.run(1,'15:30')).equity).toBeNull();
   renameSync(aside,daily);
   const following=await f.run(2,'15:30');
   expect(following.equity).not.toBeNull();
   const stored=JSON.parse(readFileSync(join(f.fund.directory,'account.json'),'utf8')).state.days;
   const restored=new DatabaseSync(daily);
   try{for(let i=0;i<6;i++)restored.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run(code(i),dates[1]!);}
   finally{restored.close();}
   f.restart();
   expect(await f.run(2,'17:00')).toEqual(following);
   expect(JSON.parse(readFileSync(join(f.fund.directory,'account.json'),'utf8')).state.days).toEqual(stored);
   expect(f.fund.report().curve).toMatchObject([{date:dates[0],equity:1_000_000},
     {date:dates[1],equity:following.equity},{date:dates[2],equity:following.equity}]);
   expect(f.fund.report().valuationCorrections[0]?.prices).toHaveLength(6);
 }finally{f.cleanup();}
});
it('publishes saved plans and fills once when a restart interrupts outbox acknowledgement',async()=>{
 const f=fixture(true),store=Store.open(f.dir);
 const hub=new SignalHub(store.db,()=>f.at);
 try{
  await f.run(0,'16:00');
  expect(()=>f.fund.flushSignals(events=>{
   hub.publishMany(events);
   throw Error('interrupted before ledger acknowledgement');
  })).toThrow(/interrupted/);
  f.restart();
  const decision=f.fund.decisionEvidence(dates[0]);
  expect(decision).toMatchObject({phase:'close',candidateCodes:Array.from({length:6},(_,i)=>code(i)),plannedCash:450000});
  expect(f.fund.report().last?.pending.every(order=>order.decisionId===decision?.id)).toBe(true);
  f.fund.flushSignals(events=>expect(hub.publishMany(events)).toBe(0));
  expect(hub.read({kinds:['trade.plan']})).toMatchObject([{payload:{date:dates[0],orders:expect.arrayContaining([{code:code(0),name:'样本0',side:'买入',signal:dates[0],budget:400000,reason:expect.any(String)}])}}]);
  await f.run(1,'09:30');
  f.fund.flushSignals(events=>expect(hub.publishMany(events)).toBe(1));
  const delivery=hub.consume('test.fills',['trade.execution'],event=>{
   const trades=event.payload.trades as Array<{quoteAt:string;status:string}>;
   expect(trades).toHaveLength(6);
   expect(trades.every(trade=>trade.quoteAt===f.at.toISOString()&&trade.status==='已成交')).toBe(true);
   expect(event.payload.openingMatchHash).toMatch(/^[0-9a-f]{64}$/);
  });
  expect(delivery.delivered).toBe(1);
  expect(f.fund.report().trades.every(trade=>trade.decisionId===decision?.id)).toBe(true);
  await f.run(1,'15:30');
  f.fund.flushSignals(events=>hub.publishMany(events));
  expect(hub.read({kinds:['trade.execution']})).toHaveLength(1);
  expect(hub.consume('test.fills',['trade.execution'],()=>{throw Error('duplicate fill');}).delivered).toBe(0);
 }finally{store.close();f.cleanup();}
});
it('audits opening matches after a restart, and distinguishes missing inputs from tampering',async()=>{
 const f=fixture(true);
 const file=join(f.fund.directory,'account.json');
 try{
  await f.run(0,'16:00');
  await f.run(1,'09:30',plan,{order_book:fixtureBook(10,100)});
  expect(f.fund.report().last?.openingMatch).toBeUndefined();
  const intraday=auditFundOpenings(file,dates[1]);
  expect(intraday).toMatchObject({complete:true,receipts:[{status:'逐笔一致',orders:6,fills:6}]});
  expect(f.fund.report().trades.every(trade=>trade.status==='部分成交')).toBe(true);
  f.restart();
  await f.run(1,'15:30');
  expect(auditFundOpenings(file,dates[1])).toEqual(intraday);
  await f.run(2,'15:30');
  await f.run(3,'09:35');
  expect(auditFundOpenings(file,dates[3])).toMatchObject({complete:true,receipts:[{status:'逐笔一致',orders:1,fills:0}]});
  expect(()=>auditFundOpenings(file,'2026-12-04')).toThrow(/无账本记录/);

  const state=JSON.parse(readFileSync(file,'utf8')).state;
  const matched=state.days.find((day:{date:string})=>day.date===dates[1]);
  const original=structuredClone(matched.openingMatch);
  const originalOutputHash=original.outputHash;
  const rewrite=()=>writeFileSync(file,JSON.stringify({state,hash:createHash('sha256').update(JSON.stringify(state)).digest('hex')}));
  matched.openingMatch.input.quotes.pop();
  rewrite();
  expect(auditFundOpenings(file)).toMatchObject({complete:false,receipts:[{status:'撮合输入摘要不符'},{status:'逐笔一致'}]});
  matched.openingMatch=original;
  matched.openingMatch.outputHash='0'.repeat(64);
  rewrite();
  expect(auditFundOpenings(file,dates[1])).toMatchObject({complete:false,receipts:[{status:'现金、持仓或剩余委托不一致'}]});
  matched.openingMatch.outputHash=originalOutputHash;
  matched.trades[0].shares++;
  rewrite();
  expect(auditFundOpenings(file,dates[1])).toMatchObject({complete:false,receipts:[{status:'成交回执不一致'}]});
  delete matched.openingMatch;
  rewrite();
  expect(auditFundOpenings(file,dates[1])).toMatchObject({complete:false,receipts:[{status:'旧成交缺少撮合输入'}]});
 }finally{f.cleanup();}
});

it('requires an original timely quote for each confirmed opening fill and reports accounts before the session',async()=>{
 const f=fixture(true),date=dates[1]!,file=join(f.fund.directory,'account.json');
 try{
   await f.run(0,'16:00');
   const none=openingQuoteReceipts(date,[]);
   expect(auditFundSession(file,date,none)).toMatchObject({phase:'尚无当日账本',complete:false,waiting:6,confirmedFills:0});
   await f.run(1,'09:31');
   const fills=f.fund.report().trades;
   const quotes=fills.flatMap(trade=>trade.quote?[trade.quote]:[]);
   expect(quotes).toHaveLength(6);
   const archive={at:f.at.toISOString(),source:'Chives 数据站 market_quote',quotes};
   const failed=openingQuoteReceipts(date,[
     {...archive,at:new Date(+f.at+1000).toISOString()},
     {...archive,source:'历史数据文件'},
     {...archive,quotes:quotes.map(quote=>({...quote,volume_shares:1}))},
   ]);
   expect(auditFundSession(file,date,failed)).toMatchObject({phase:'缺少对应原始盘口',complete:false,confirmedFills:0});
   const received=openingQuoteReceipts(date,[archive]);
   const accepted=auditFundSession(file,date,received);
   expect(accepted).toMatchObject({complete:true,phase:'已核验模拟成交',orders:6,confirmedFills:6,
     fills:expect.arrayContaining([expect.objectContaining({receivedAt:archive.at,decisionId:fills[0]!.decisionId})]),
     consistency:[{status:'逐笔一致',orders:6,fills:6}],
     accounting:{complete:true,cash:{prior:1_000_000,actual:f.fund.report().last?.cash,matched:true},
       holdings:{matched:true,discrepancies:[]}}});
   const conflicting={...archive,quotes:[{...quotes[0]!,volume_shares:1}]};
   expect(auditFundSession(file,date,openingQuoteReceipts(date,[conflicting,archive]))).toMatchObject({
     complete:false,confirmedFills:5,phase:'缺少对应原始盘口',
   });
   const laterConflict={...conflicting,at:new Date(+f.at+1000).toISOString()};
   expect(auditFundSession(file,date,openingQuoteReceipts(date,[laterConflict,archive]))).toEqual(accepted);
   f.restart();
   expect(auditFundSession(file,date,received)).toEqual(accepted);
   await f.run(1,'15:30');
   expect(auditFundSession(file,date,received)).toMatchObject({complete:true,confirmedFills:6,accounting:{complete:true}});
   const {state}=JSON.parse(readFileSync(file,'utf8'));
   const day=state.days.find((row:{date:string})=>row.date===date);
   day.cash+=1;
   day.positions[0].shares++;
   writeFileSync(file,JSON.stringify({state,hash:createHash('sha256').update(JSON.stringify(state)).digest('hex')}));
   const incorrect=auditFundSession(file,date,received);
   expect(incorrect).toMatchObject({complete:false,confirmedFills:0,phase:'账本余额或持仓待核',
     accounting:{previousMatches:true,cash:{matched:false},holdings:{matched:false,
       discrepancies:[{code:day.positions[0].code}]}},
     consistency:[{status:'逐笔一致',orders:6,fills:6}]});
 }finally{f.cleanup();}
});
it('models more than five positions, trades once at a live print and distinguishes both pools',async()=>{
 const f=fixture();try{
  expect((await f.run(0,'16:00')).pending).toHaveLength(6);
  expect(f.fund.radarScope(dates[0],dates[1]!)).toEqual({positions:[],candidates:Array.from({length:6},(_,i)=>code(i)),orders:Array.from({length:6},(_,i)=>code(i))});
  expect(f.fund.radarScope(dates[1],dates[2]!).orders).toEqual([]);
  const open=await f.run(1,'09:30');
  expect(open.positions).toHaveLength(6);expect(open.positions[0]!.cost).toBeGreaterThan(200000);
  expect(f.fund.radarScope(dates[0],dates[1]!).positions).toHaveLength(6);
  expect(f.fund.radarScope(dates[0],dates[1]!).orders).toEqual([]);
  expect(open.positions[0]!.shares%100).toBe(0);expect(open.cash).toBeGreaterThan(0);
  f.restart();expect((await f.run(1,'09:32')).cash).toBe(open.cash);
  expect((await f.run(1,'15:30')).pending).toEqual([]);
  expect((await f.run(2,'15:30')).pending[0]?.side).toBe('卖出');
  expect((await f.run(3,'09:31')).positions).toHaveLength(5);
 }finally{f.cleanup();}
});
it('missed buys expire, missed exits retain the shares until another live opening',async()=>{
 const a=fixture(),b=fixture();try{
  await a.run(0,'15:30');await b.run(0,'15:30');
  await a.run(1,'09:30');
  expect((await b.run(1,'09:35')).positions).toEqual([]);
  expect((await a.run(3,'16:00')).positions).toHaveLength(6);
  expect(a.fund.report().trades.filter(t=>t.side==='卖出'&&t.price!==null)).toHaveLength(0);
  expect((await a.run(4,'09:30')).positions).toHaveLength(5);
 }finally{a.cleanup();b.cleanup();}
});
it('waits through a weekend for a missing wave snapshot, then carries its saved exit into the next opening',async()=>{
 const f=fixture(true);
 const friday=dates[4]!,saturday='2026-12-12',monday='2026-12-14',calendar=[...dates,monday];
 const file=join(f.fund.directory,'account.json');
 const quote=vi.fn(async(codes:string[],at:Date)=>codes.map(code=>({code,quote_time:at.toISOString(),price:10,
   prev_close:10,limit_up:11,limit_down:9,volume_shares:3_000_000,order_book:fixtureBook(10)})));
 const latePlan=vi.fn<Planner>(async()=>[]);
 try{
  await f.run(0,'15:30');await f.run(1,'09:30');await f.run(1,'15:30');
  await f.run(2,'15:30');
  const lastComplete=await f.run(3,'15:30');
  expect(lastComplete.pending).toMatchObject([{code:code(0),side:'卖出',signal:dates[2]}]);
  const check=(day:string,time:string)=>{
    const at=new Date(day+'T'+time+':00+08:00');
    return f.fund.tick(()=>at,calendar,async date=>date===friday?undefined:board(date),join(f.dir,'test.db'),
      codes=>quote(codes,at),latePlan);
  };
  await check(friday,'16:10');
  const waiting=readFileSync(file,'utf8');
  await check(saturday,'10:00');
  await check(monday,'09:29');
  expect(readFileSync(file,'utf8')).toBe(waiting);
  expect(f.fund.report().check).toMatchObject({date:friday,phase:'等待数据'});
  expect(quote).not.toHaveBeenCalled();
  f.restart();
  await check(monday,'09:31');
  const opened=f.fund.report();
  expect(opened.last?.trades).toMatchObject([{code:code(0),side:'卖出',status:'已成交',signal:dates[2]}]);
  expect(opened.last?.positions).toHaveLength(5);
  expect(opened.reviews.find(row=>row.date===friday)).toMatchObject({lines:expect.arrayContaining([
    expect.stringContaining('该日策略资料缺失'),
  ]),details:{checks:expect.arrayContaining([{label:'数据覆盖',state:'待核',detail:'0 / 1 · missing'}])}});
  expect(latePlan).not.toHaveBeenCalled();
  expect(auditFundOpenings(file,monday)).toMatchObject({complete:true,receipts:[{orders:1,fills:1}]});
  f.restart();
  await check(monday,'09:32');
  expect(f.fund.report().trades.filter(trade=>trade.date===monday)).toHaveLength(1);
 }finally{f.cleanup();}
});

it('records a late Friday opportunity on Saturday without creating a buy order for the missed run',async()=>{
 const f=fixture(),friday=dates[4]!,monday='2026-12-14';
 try{
  await f.run(0,'15:30');await f.run(1,'09:30');await f.run(1,'15:30');
  await f.run(2,'15:30');await f.run(3,'15:30');
  const candidate={...board(friday).stocks[0]!,code:'600007.SH',events:['启动']};
  const latePlan=vi.fn<Planner>(async()=>[{code:candidate.code,budget:100000,reason:'本例不能生成该委托'}]);
  await f.fund.tick(()=>new Date('2026-12-12T10:00:00+08:00'),[...dates,monday],
    async date=>({...board(date),stocks:[candidate]}),join(f.dir,'test.db'),async()=>[],latePlan);
  const close=f.fund.report().last;
  expect(close).toMatchObject({date:friday,pending:[{code:code(0),side:'卖出'}],
    omissions:[{code:candidate.code,reason:expect.stringContaining('错过信号')}]});
  expect(latePlan).not.toHaveBeenCalled();
 }finally{f.cleanup();}
});

it('keeps pending buys when opening quotes fail, then expires them without another gateway request',async()=>{
 const f=fixture(true);
 try{
  await f.run(0,'15:30');
  const daily=join(f.dir,'test.db');
  const offline=vi.fn(async()=>{throw Error('分笔行情网关离线');});
  const tick=(time:string)=>f.fund.tick(()=>new Date(dates[1]+'T'+time+':00+08:00'),dates,
    async d=>board(d),daily,offline,plan);
  await tick('09:31');
  expect(f.fund.report().check?.phase).toBe('等待开盘行情');
  expect(f.fund.report().last?.pending).toHaveLength(6);
  f.restart();
  await tick('12:00');
  expect(offline).toHaveBeenCalledTimes(1);
  expect(f.fund.report().last).toMatchObject({date:dates[1],cash:1_000_000,pending:[],positions:[]});
  expect(f.fund.report().trades).toHaveLength(6);
  expect(f.fund.report().trades.every(trade=>trade.price===null&&trade.status==='错过交易窗口')).toBe(true);
  expect(auditFundOpenings(join(f.fund.directory,'account.json'),dates[1])).toMatchObject({complete:true,
    receipts:[{orders:6,fills:0,status:'逐笔一致'}]});
  expect((await f.run(1,'13:00')).trades).toHaveLength(6);
 }finally{f.cleanup();}
});

it('caps a hung quote at the opening deadline and publishes no late fill',async()=>{
 const f=fixture(true);
 try{
  await f.run(0,'15:30');
  const start=new Date(dates[1]+'T09:34:58+08:00');
  vi.useFakeTimers({now:start});
  const request=vi.fn(async()=>new Promise<Tick[]>(()=>{}));
  const done=f.fund.tick(()=>new Date(),dates,async d=>board(d),join(f.dir,'test.db'),request,plan);
  await vi.advanceTimersByTimeAsync(2_000);
  await done;
  expect(request).toHaveBeenCalledOnce();
  expect(f.fund.report().trades).toHaveLength(6);
  expect(f.fund.report().trades.every(trade=>trade.price===null&&trade.status==='错过交易窗口')).toBe(true);
 }finally{vi.useRealTimers();f.cleanup();}
});

it('executes independently verified opening orders across snapshots and restart',async()=>{
 const f=fixture(true), file=join(f.fund.directory,'account.json');
 try{
  await f.run(0,'15:30');
  expect(f.fund.hasOpeningOrders(dates[0],dates[1]!)).toBe(true);
  const request=vi.fn(async(codes:string[])=>codes);
  const tick=(time:string,available:string[])=>{
   const at=new Date(dates[1]+'T'+time+'+08:00');
   return f.fund.tick(()=>at,dates,async d=>board(d),join(f.dir,'test.db'),async codes=>{
    await request(codes);
    return available.map(code=>({code,price:10,prev_close:10,limit_up:11,limit_down:9,
      quote_time:at.toISOString(),volume_shares:3_000_000,order_book:fixtureBook(10)}));
   },plan);
  };
  await tick('09:30:20',[code(0)]);
  expect(f.fund.report().last).toMatchObject({date:dates[1],positions:[{code:code(0)}]});
  expect(f.fund.report().last?.pending).toHaveLength(5);
  expect(f.fund.report().check?.phase).toBe('等待开盘行情');
  f.restart();
  expect(f.fund.hasOpeningOrders(dates[0],dates[1]!)).toBe(true);
  await tick('09:34:40',[code(0),code(1)]);
  expect(f.fund.report().last?.positions.map(position=>position.code)).toEqual([code(0),code(1)]);
  expect(f.fund.report().last?.pending).toHaveLength(4);
  const calls=request.mock.calls.length;
  await tick('09:35:01',[code(2)]);
  expect(request).toHaveBeenCalledTimes(calls);
  const report=f.fund.report();
  expect(report.last?.pending).toEqual([]);
  expect(report.last?.trades.map(trade=>trade.code)).toEqual(Array.from({length:6},(_,i)=>code(i)));
  expect(report.last?.trades.slice(2).every(trade=>trade.status==='错过交易窗口')).toBe(true);
  expect(auditFundOpenings(file,dates[1])).toMatchObject({complete:true,
    receipts:[{orders:6,fills:2,status:'逐笔一致'}]});
  const ledger=JSON.parse(readFileSync(file,'utf8')).state.live;
  expect(ledger.openingMatches).toHaveLength(2);
  const tradeEvents=JSON.parse(readFileSync(file,'utf8')).state.signalOutbox.filter((event:{kind:string})=>event.kind==='trade.execution');
  expect(tradeEvents.map((event:{payload:{trades:unknown[]}})=>event.payload.trades.length)).toEqual([1,1,4]);
 }finally{f.cleanup();}
});

it('marks stale holding valuations unavailable, recovers quotes without replaying a missed sell, then exits next opening',async()=>{
 const f=fixture();
 try{
  await f.run(0,'15:30');
  await f.run(1,'09:30');
  await f.run(1,'15:30');
  const close=await f.run(2,'15:30');
  expect(close.pending).toMatchObject([{code:code(0),side:'卖出'}]);
  await f.fund.tick(()=>new Date(dates[3]+'T09:34:00+08:00'),dates,async d=>board(d),join(f.dir,'test.db'),
    async()=>{throw Error('行情断连');},plan);
  expect(f.fund.report().check?.phase).toBe('等待开盘行情');
  await f.fund.tick(()=>new Date(dates[3]+'T09:35:00+08:00'),dates,async d=>board(d),join(f.dir,'test.db'),
    async()=>{throw Error('窗口外不应请求委托行情');},plan);
  expect(f.fund.report().last).toMatchObject({cash:close.cash,equity:null,
    pending:[{code:code(0),side:'卖出'}],trades:[{code:code(0),price:null}]});
  expect(f.fund.report().check?.phase).toBe('盘中行情待核');
  f.restart();
  const recovered=await f.run(3,'09:36');
  expect(recovered.equity).not.toBeNull();
  expect(recovered.trades).toHaveLength(1);
  expect(recovered.positions).toHaveLength(6);
  await f.run(3,'15:30');
  expect((await f.run(4,'09:30')).positions).toHaveLength(5);
 }finally{f.cleanup();}
});
it.each([{price:11},{quote_time:'2026-12-07T09:30:00+08:00'},{volume_shares:0},{limit_up:0}])('rejects unavailable or blocked prints %j',async tick=>{
 const f=fixture();try{await f.run(0,'15:30');expect((await f.run(1,'09:34',plan,tick)).positions).toEqual([]);}finally{f.cleanup();}
});
it('never invents sizing if the model is unavailable or injects new symbols',async()=>{
 for(const bad of [async()=>{throw Error();},async()=>[{code:'999999.SH',budget:10000,reason:'伪造'}]]){
  const f=fixture();try{const day=await f.run(0,'16:00',bad);expect(day.pending).toEqual([]);expect(day.omissions).toHaveLength(6);}finally{f.cleanup();}
 }
});
it('applies separate A-share minimums, steps and individual limit-order caps',()=>{
 expect(lot('600519.SH')).toMatchObject({min:100,step:100});
 expect(lot('688001.SH')).toEqual({min:200,step:1,max:100000});
 expect(lot('300750.SZ')?.max).toBe(300000);
 expect(lot('302132.SZ')).toEqual({min:100,step:100,max:300000});
 expect(lot('920001.BJ')).toMatchObject({min:100,step:1});expect(lot('510300.SH')).toBeUndefined();
});

it('leaves a corrupt ledger untouched and isolates the manager',()=>{
 const f=fixture();try{
  const file=join(f.fund.directory,'account.json');
  writeFileSync(file,'truncated');f.restart();
  expect(f.fund.active).toBe(false);expect(()=>f.fund.report()).toThrow(/校验失败/);
  expect(()=>f.fund.change('clone',new Date())).toThrow(/校验失败/);
  expect(readFileSync(file,'utf8')).toBe('truncated');
 }finally{f.cleanup();}
});
it('stops a live opening if its ledger was replaced while quotes were in flight',async()=>{
 const f=fixture(true);
 try{
  await f.run(0,'16:00');
  const file=join(f.fund.directory,'account.json');
  const opening=new Date(dates[1]+'T09:32:00+08:00');
  await expect(f.fund.tick(()=>opening,dates,async day=>board(day),join(f.dir,'test.db'),async codes=>{
    renameSync(file,join(f.fund.directory,'preserved.json'));
    writeFileSync(file,'truncated');
    return codes.map(code=>({code,quote_time:opening.toISOString(),price:10,prev_close:10,limit_up:11,limit_down:9,
      volume_shares:3000000,order_book:fixtureBook(10)}));
  },plan)).rejects.toThrow(/校验失败/);
  expect(f.fund.active).toBe(false);
  expect(readFileSync(file,'utf8')).toBe('truncated');
  expect(f.fund.context(code(0))).toContain('模拟账本待核');
  f.fund.flushSignals(()=>{throw Error('不得发布失败的成交');});
  renameSync(join(f.fund.directory,'preserved.json'),file);
  f.restart();
  expect(f.fund.report().trades).toEqual([]);
  expect(f.fund.report().last?.pending).toHaveLength(6);
  expect((await f.run(1,'09:33')).positions).toHaveLength(6);
  expect((await f.run(1,'09:34')).trades).toHaveLength(6);
 }finally{f.cleanup();}
});

it('keeps an existing checkpoint when a second instance has stale state',()=>{
 const f=fixture();
 try{
  const stale=new WaveFund('',f.dir);
  f.fund.change('pause',new Date(dates[0]+'T09:35:00+08:00'));
  expect(()=>stale.change('archive',new Date(dates[0]+'T09:36:00+08:00'))).toThrow(/校验失败/);
  f.restart();
  expect(f.fund.report().status).toBe('paused');
 }finally{f.cleanup();}
});

it('does not clone a fresh account into an existing ledger directory with a missing file',()=>{
 const f=fixture();
 try{
  renameSync(join(f.fund.directory,'account.json'),join(f.fund.directory,'preserved.json'));
  f.restart();
  expect(()=>f.fund.change('clone',new Date())).toThrow(/校验失败/);
 }finally{f.cleanup();}
});
it('does not import a close from before activation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'wave-evening-'));
 try{
  const fund=new WaveFund('',dir),at=new Date(dates[0]+'T16:00:00+08:00');
  fund.change('clone',at);
  await fund.tick(()=>at,dates,async d=>board(d),'',async()=>[],plan);
  expect(fund.report().last).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('creates an independent account and turns a verified strategy signal into a next-open plan', async () => {
 const dir=mkdtempSync(join(tmpdir(),'fund-strategy-'));
 try {
  let fund=new WaveFund('',dir,'turtle_fund','turtle');
  const activation=new Date(dates[0]+'T20:00:00+08:00');
  fund.change('clone',activation);
  await fund.tick(()=>new Date(+activation+60_000),dates,async d=>({
   ...board(d),stocks:board(d).stocks.slice(0,1).map(stock=>({
    ...stock,events:['观察','可买入'],evidence:{anchor:9,target:8,factor:1,atr:.4},
   })),
  }),'',async()=>[],plan);
  expect(fund.report().last?.pending).toMatchObject([{code:code(0),budget:400000}]);
  fund=new WaveFund('',dir,'turtle_fund','turtle');
  const open=new Date(dates[1]+'T09:31:00+08:00');
  const quotes=async()=>[{code:code(0),quote_time:open.toISOString(),price:10,
   prev_close:10,limit_up:11,limit_down:9,volume_shares:3000000,order_book:fixtureBook(10)}];
  await fund.tick(()=>open,dates,async()=>undefined,'',quotes,plan);
  await fund.tick(()=>open,dates,async()=>undefined,'',quotes,plan);
  expect(fund.report().trades).toHaveLength(1);
  expect(fund.report().last?.positions[0]?.entry).toMatchObject({atr:.4});
  expect(new WaveFund('',dir).report().status).toBe('new');
 } finally {
  rmSync(dir,{recursive:true,force:true});
 }
});

it('lets month-end value evidence finish loading before freezing its buy plan',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fund-value-month-end-'));
 const end='2026-12-31',next='2027-01-04';
 try{
  const fund=new WaveFund('',dir,'value_fund','value');
  fund.change('clone',new Date(end+'T11:00:00+08:00'));
  const candidate={...board(dates[0]!).stocks[0]!,events:['观察','可买入']};
  const run=(time:string,status:string)=>fund.tick(()=>new Date(end+'T'+time+':00+08:00'),[end,next],
    async date=>({...board(date),stocks:[candidate],coverage:{valid:status==='complete'?1:0,expected:1,status}}),
    '',async()=>[],plan);
  await run('15:10','missing');
  expect(fund.report().days).toBe(0);
  expect(fund.report().check?.phase).toBe('等待数据');
  await run('18:30','complete');
  expect(fund.report().days).toBe(1);
  expect(fund.report().last?.pending).toMatchObject([{code:candidate.code,side:'买入',signal:end}]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('settles, buys and exits an independent composite account with a pinned strategy version',async()=>{
 const sample=fixture();
 const daily=join(sample.dir,'test.db');
 const id='combined_fund';
 const rule={version:'v2',metrics:{price:{kind:'close' as const}},
   observe:[{left:'price',op:'gt' as const,right:8}],buy:[{left:'price',op:'gt' as const,right:9}],
   sell:[{left:'price',op:'lt' as const,right:9}],rank:{metric:'price',order:'descending' as const}};
 const configuration={cadence:'daily' as const,composite:{version:'v3',
   components:[{id:'fast',label:'快线',weight:60,cadence:'daily' as const,rule},
     {id:'slow',label:'慢线',weight:40,cadence:'weekly' as const,rule}],
   buy:{mode:'weighted' as const,points:70,matches:2},sell:{mode:'any' as const},veto:['fast']}};
 let account=new WaveFund('',sample.dir,id,id,true,configuration);
 account.change('clone',new Date(dates[0]+'T09:00:00+08:00'));
 const billing=new DatabaseSync(':memory:');
 const usage=new FundUsage(billing);
 const context={instanceId:id,revisionId:'v3',taskId:'simulated'};
 const metered:Planner=async(input,runtime)=>{
   const reserved=usage.reserveModel(context,new Date(dates[0]+'T16:00:00+08:00'));
   try{return await plan(input,runtime);}
   finally{usage.finishModel(reserved);}
 };
 const run=async(index:number,time:string,version='combined_fund-v3')=>{
   const stamp=new Date(dates[index]+'T'+time+':00+08:00');
   await account.tick(()=>stamp,dates,async day=>{
     const row=board(day).stocks[0]!;
     return {...board(day),version,stocks:[{...row,
       events:day===dates[0]?['观察','可买入']:day===dates[1]?['策略退出']:[],
       evidence:{score:100,mechanicalMetrics:{composite_buy_points:100}}},
       ...(day===dates[1]?[{...board(day).stocks[1]!,events:['可买入']}]:[])]};
   },daily,async codes=>codes.map(code=>({code,quote_time:stamp.toISOString(),price:10,prev_close:10,
     limit_up:11,limit_down:9,volume_shares:3_000_000,order_book:fixtureBook(10)})),metered);
 };
 try {
   await expect(run(0,'16:00','combined_fund-v2')).rejects.toThrow('版本');
   await run(0,'16:00');
   expect(account.report().last?.pending[0]?.side).toBe('买入');
   await run(1,'09:30');
   expect(account.report().trades.some(order=>order.side==='买入'&&order.shares>0)).toBe(true);
   usage.saveBudget(id,{enabled:false,dailyCalls:null,monthlyCalls:null});
   await run(1,'16:00');
   expect(account.report().last?.pending.map(row=>row.side)).toEqual(['卖出']);
   expect(account.decisionEvidence(dates[1])?.batches[0]?.failure).toContain('预算');
   const active=account.report().id!;
   account=new WaveFund('',sample.dir,id,id,true,configuration,active);
   await run(2,'09:30');
   expect(account.report().trades.some(order=>order.side==='卖出'&&order.shares>0)).toBe(true);
   expect(account.report().last?.positions).toEqual([]);
   expect(sample.fund.report().trades).toEqual([]);
 } finally {billing.close();sample.cleanup();}
});

it.each(['value','earnings'])('requires daily coverage for %s even without a close rebalance',async strategy=>{
 const f=fixture(),id=strategy+'_fund',day=dates[0]!;
 const open=()=>new WaveFund('',f.dir,id,strategy);
 let fund=open();
 const planner=vi.fn<Planner>(async()=>[]);
 const at=(time:string)=>new Date(day+'T'+time+':00+08:00');
 const run=(time:string,valid:number)=>fund.tick(()=>at(time),dates,async date=>({
   ...board(date),version:strategy+'-v1',coverage:{valid,expected:100,status:'complete'},
   stocks:[{...board(date).stocks[0]!,events:['观察']}],
 }),join(f.dir,'test.db'),async()=>[],planner,()=>true,undefined,undefined,
 strategy==='earnings'?async()=>undefined:undefined);
 try{
  fund.change('clone',at('10:00'));
  await run('15:00',0);
  expect(fund.report().days).toBe(0);
  fund=open();
  await run('15:45',94);
  expect(fund.report().check?.phase).toBe('等待数据');
  expect(fund.report().days).toBe(0);
  await run('17:00',95);
  await run('17:01',95);
  expect(fund.report().days).toBe(1);
  expect(fund.report().reviews[0]?.lines).toContain('观察 1 只，可买 0 只。');
  expect(planner).not.toHaveBeenCalled();
 }finally{f.cleanup();}
});
