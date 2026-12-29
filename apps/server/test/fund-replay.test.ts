import {grade,makeStudy,inspectBoard} from '../src/bots/studio-results.js';
import {installFundPackage,readInstalledFund} from '../src/bots/fund-install.js';
import {fundPackageSchema} from '../src/bots/fund-package.js';
import {researchBooks} from '../src/strategies/research-books.js';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import type { WaveDay } from '../src/api/protocol.js';
import { replayFund, auditedClose } from '../src/strategies/fund-replay.js';
import { originalOpeningSource } from '../src/strategies/fund-execution.js';
import { compareFundRules,replayBasis } from '../src/strategies/fund-revision-replay.js';
import { fundCatalog,fundRuleTemplate } from '../src/strategies/catalog.js';
import type { CompanyAction } from '../src/strategies/company-actions.js';
import type { Tick } from '../src/strategies/fund.js';
import { fixtureBook } from './fund-fixtures.js';
import {repoRoot} from './support.js';
import { captureEarningsOpeningEvidence, captureStrategyEvidence, fundEvidenceKey, readEarningsOpeningEvidence,
  readStrategyEvidence, readValuationRows } from '../src/strategies/strategy-evidence.js';

const dates=['2026-12-07','2026-12-08','2026-12-09'];
const code='600000.SH';
const stamp=(day:string)=>day+'T09:34:00+08:00';
const priced=(day:string,price:number,prior=10):Tick=>({
  code,price,prev_close:prior,limit_up:Math.round(prior*110)/100,limit_down:Math.round(prior*90)/100,
  quote_time:stamp(day),volume_shares:3000000,order_book:fixtureBook(price),
});
function sample() {
 const dir=mkdtempSync(join(tmpdir(),'replay-fixture-'));
 const daily=join(dir,'daily.sqlite'),db=new DatabaseSync(daily);
 db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
 const bars=[10,11,12];
 for(const [i,day] of dates.entries())
   db.prepare('INSERT INTO bars VALUES(?,?,?,1,3000000)').run(code,day,bars[i]!);
 db.close();
 const load=async (day:string):Promise<WaveDay>=>({
  date:day,generated:day,version:'turtle-v1',coverage:{expected:1,valid:1,status:'complete'},picks:[],
  stocks:[{code,name:'验证样本',price:bars[dates.indexOf(day)]!,round:0,change:null,volumeRatio:null,gap:null,
   events:day===dates[0]?['可买入']:day===dates[1]?['策略退出']:[],evidence:{atr:.5,factor:1,adjusted:11}}],
 });
 return {dir,daily,load,calendar:dates,from:dates[0]!,through:dates[2]!,strategy:'turtle'};
}

it('keeps distinct rule snapshots for the same strategy and closing timestamp',async()=>{
 const {dir,daily,load,from,strategy}=sample();
 try{
  const original=await load(from);
  const updated={...original,picks:[code],stocks:original.stocks.map(row=>({...row,events:['观察']}))};
  const at=new Date(from+'T16:00:00+08:00');
  const archive=join(dir,'archive');
  const revised=fundEvidenceKey(strategy,'rules-revised');
  captureStrategyEvidence(archive,strategy,at,original,daily);
  captureStrategyEvidence(archive,revised,at,updated,daily);
  expect(readStrategyEvidence(archive,strategy,from,daily)?.board).toEqual(original);
  expect(readStrategyEvidence(archive,revised,from,daily)?.board).toEqual(updated);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('uses next-session observations and shared trading rules, resolving matched exit returns',async ()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,opening:day=>({
   at:stamp(day),source:'模拟测试固定输入',
   quotes:[{code,quote_time:stamp(day),price:day===dates[1]?10:11.6,prev_close:day===dates[1]?10:11,
    limit_up:day===dates[1]?11:12.1,limit_down:day===dates[1]?9:9.9,volume_shares:3_000_000,
    order_book:fixtureBook(day===dates[1]?10:11.6)}],
  })});
  expect(report.complete).toBe(true);
  expect(report.trades.map(t=>[t.side,t.signal,t.date])).toEqual([
   ['卖出',dates[1],dates[2]],['买入',dates[0],dates[1]],
  ]);
  expect(report.metrics).toMatchObject({completedSales:1,winRate:1,averageHoldingSessions:1});
  expect(report.metrics.cumulativeReturn).toBeGreaterThan(0);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

it('keeps fixture entry and archived exit provenance separate in a mixed replay',async()=>{
  const {dir,...sampleInput}=sample();
  try{
    const report=await replayFund({...sampleInput,
      opening:day=>({at:stamp(day),source:day===dates[1]?'验收输入':originalOpeningSource,
        quotes:[priced(day,day===dates[1]?10:11,day===dates[1]?10:11)]}),
      openingOrigin:day=>day===dates[1]?'fixture':'archived'});
    expect(report.observations.map(row=>[row.origin,row.unquoted])).toEqual([['fixture',0],['archived',0]]);
    expect(report.observations.map(row=>[row.originalBuys,row.originalSells])).toEqual([[0,0],[0,1]]);
    expect(report.metrics.completedSales).toBe(1);
    expect(report.complete).toBe(false);
    expect(report.metrics.cumulativeReturn).toBeNull();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('excludes non-data-station observations even when a replay selects its archived input',async()=>{
  const {dir,...input}=sample();
  const open=(day:string,source:string)=>({at:stamp(day),source,
    quotes:[priced(day,day===dates[1]?10:11,day===dates[1]?10:11)]});
  try{
    const archived=()=> 'archived' as const;
    const mismatch=await replayFund({...input,openingOrigin:archived,opening:day=>open(day,'测试盘口')});
    expect(mismatch.complete).toBe(false);
    expect(mismatch.observations[0]).toMatchObject({origin:'missing',unquoted:1,originalBuys:0,originalSells:0});
    const original=await replayFund({...input,openingOrigin:archived,opening:day=>[
      open(day,originalOpeningSource),open(day,'测试盘口'),
    ]});
    expect(original.complete).toBe(true);
    expect(original.observations.map(row=>[row.source,row.originalBuys,row.originalSells])).toEqual([
      [originalOpeningSource,1,0],[originalOpeningSource,0,1],
    ]);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('marks reconstructed signals as research and reports the first unavailable strategy input',async()=>{
 const {dir,...input}=sample();
 const captured=(day:string)=>({at:stamp(day),source:'隔离测试盘口',quotes:[priced(day,10)]});
 try{
  const research=await replayFund({...input,opening:captured,
    load:async day=>({board:await input.load(day),origin:'reconstructed'})});
  expect(research.checks.every(row=>row.origin==='reconstructed')).toBe(true);
  expect(research).toMatchObject({sample:'research',complete:false,metrics:{cumulativeReturn:null,winRate:null}});
  expect(research.trades.some(trade=>trade.price!==null)).toBe(true);
  const interrupted=await replayFund({...input,opening:captured,load:async day=>{
    if(day===dates[1])throw Error('日线供应暂不可用');
    return input.load(day);
  }});
  expect(interrupted).toMatchObject({complete:false,settledDays:1,
    settlementStopped:{date:dates[1],reason:'日线供应暂不可用'},unprocessedDays:[dates[2]]});
  expect(interrupted.checks[1]).toMatchObject({origin:'missing',inputError:'日线供应暂不可用'});
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('reconstructs a past industry membership for research without certifying later arrivals',async()=>{
 const {dir,...input}=sample(),root=join(dir,'archive'),strategy='sector';
 const observed='2026-12-09T21:25:38+08:00',sourceUpdate='2026-12-04T12:44:00+08:00';
 const revision='a'.repeat(64),source='https://www.swsresearch.com/swindex/pdf/SwClass2021/StockClassifyUse_stock.xls';
 const boardFor=async (day:string):Promise<WaveDay>=>{
  const original=await input.load(day);
  return {...original,version:'sector-v1',
    coverage:{...original.coverage,researchOnly:true,researchAsOf:'2026-12-10T10:00:00+08:00',
      membershipRevision:revision,membershipObservedAt:observed,membershipSourceUpdateThrough:sourceUpdate},
    stocks:original.stocks.map(stock=>({...stock,events:[],evidence:{...stock.evidence,
      source,knownAt:observed,revision,membershipResearchOnly:true,membershipSourceUpdateThrough:sourceUpdate}}))};
 };
 const setup={...input,strategy,from:dates[0]!,through:dates[1]!,opening:()=>undefined};
 try{
  const report=await replayFund({...setup,load:async day=>({origin:'reconstructed',board:await boardFor(day)})});
  expect(report).toMatchObject({settledDays:2,complete:false,metrics:{cumulativeReturn:null,annualized:null}});
  expect(report.checks.every(check=>check.origin==='reconstructed'&&check.strategyData)).toBe(true);
  expect(report.checks[0]?.research).toMatchObject({membershipRevision:revision,membershipObservedAt:observed,
    membershipSourceUpdateThrough:sourceUpdate});
  const late=await boardFor(dates[0]!);
  captureStrategyEvidence(root,strategy,new Date(dates[0]+'T16:00:00+08:00'),late,input.daily);
  captureStrategyEvidence(root,strategy,new Date(dates[0]+'T16:00:00+08:00'),
    {...late,coverage:{...late.coverage,researchOnly:false}},input.daily);
  expect(readStrategyEvidence(root,strategy,dates[0]!,input.daily)).toBeUndefined();
  await expect(replayFund({...setup,load:boardFor})).rejects.toThrow(/研究补采快照/);
  const disputed=[
    {...late,coverage:{...late.coverage,membershipRevision:'b'.repeat(64)}},
    {...late,coverage:{...late.coverage,researchAsOf:'2026-12-09T20:00:00+08:00'}},
    {...late,coverage:{...late.coverage,membershipSourceUpdateThrough:observed},
      stocks:late.stocks.map(stock=>({...stock,evidence:{...stock.evidence,membershipSourceUpdateThrough:observed}}))},
    {...late,stocks:late.stocks.map(stock=>({...stock,evidence:{...stock.evidence,publishedAt:observed}}))},
  ];
  for(const board of disputed)
    await expect(replayFund({...setup,load:async()=>({origin:'reconstructed',board})})).rejects.toThrow(/尚不可用/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('replays the original close and capture time after revisions, and rejects corrupt original values',async()=>{
 const {dir,...input}=sample(),root=join(dir,'archive');
 const day=dates[1]!;
 try{
  for(const date of dates){
    const board=await input.load(date);
    captureStrategyEvidence(root,input.strategy,new Date(date+'T14:59:00+08:00'),board,input.daily);
    expect(readStrategyEvidence(root,input.strategy,date,input.daily)).toBeUndefined();
    captureStrategyEvidence(root,input.strategy,new Date(date+'T16:00:00+08:00'),board,input.daily);
    captureStrategyEvidence(root,input.strategy,new Date(date+'T16:30:00+08:00'),{...board,picks:[code]},input.daily);
  }
  const captured=new Date(day+'T16:00:00+08:00').toISOString();
  captureStrategyEvidence(root,'other_strategy',new Date(captured),
    {...await input.load(day),version:'other_strategy-v1'},input.daily);
  const valuationDir=join(root,'.valuations',day);
  expect(readdirSync(valuationDir)).toHaveLength(1);
  const observed:string[]=[];
  const search=(date:string)=>readStrategyEvidence(root,input.strategy,date,input.daily);
  const run=()=>replayFund({...input,load:async date=>search(date),opening:date=>({
    at:stamp(date),source:'隔离测试盘口',quotes:[date===dates[1]?priced(date,10):priced(date,11.6,11)],
  }),corporateActions:(date,at)=>{
    if(date===day&&+at>=Date.parse(day+'T15:00:00+08:00'))observed.push(at.toISOString());
    return [];
  }});
  const comparable=(report:Awaited<ReturnType<typeof run>>)=>({...report,
    trades:report.trades.map(({decisionId,...trade})=>trade)});
  expect(search(day)).toMatchObject({origin:'archived',capturedAt:captured,board:{picks:[]},
    valuation:[{code,close:11,adj_factor:1,volume:3_000_000}]});
  const verified=await run();
  expect(verified.complete).toBe(true);
  expect(verified.checks.every(check=>check.origin==='archived')).toBe(true);
  const db=new DatabaseSync(input.daily);
  try{
    db.prepare('UPDATE bars SET close=11.05,adj_factor=2,volume=1000 WHERE date=?').run(day);
    const revised=await run();
    expect(comparable(revised)).toEqual(comparable(verified));
    expect(readValuationRows(input.daily,day)).toMatchObject([{code,close:11.05,adj_factor:2,volume:1000}]);
    expect(observed).toEqual([captured,captured]);
  }finally{db.close();}
  writeFileSync(join(valuationDir,readdirSync(valuationDir)[0]!), 'corrupt original valuations');
  const corrupt=await run();
  expect(corrupt).toMatchObject({complete:false,settlementStopped:{date:day,
    reason:expect.stringContaining('收盘估值档案文件摘要不符')}});
  const name=readdirSync(join(root,input.strategy,day))[0]!;
  writeFileSync(join(root,input.strategy,day,name),'changed');
  expect(()=>search(day)).toThrow('策略快照摘要不符');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('pins both revision valuations and reports conflicts with the original close or concurrent updates',async()=>{
 const {dir,daily,load}=sample(),root=join(dir,'archive');
 const strategy=fundRuleTemplate(fundCatalog(repoRoot).find(row=>row.id==='zhushenglang')!);
 const proposal={...strategy,nativeParameters:{...strategy.nativeParameters,minimumEntryVolumeRatio:20}};
 const [from,through]=dates as [string,string,string];
 const read=(date:string)=>readStrategyEvidence(root,strategy.id,date,daily);
 const db=new DatabaseSync(daily);
 try{
  captureStrategyEvidence(root,strategy.id,new Date(from+'T16:00:00+08:00'),await load(from),daily);
  const compare=(loader=load)=>compareFundRules({calendar:dates,from,through,daily,
    opening:()=>undefined,archivedValuation:read},repoRoot,strategy,proposal,loader);
  const original=await compare();
  expect(original.valuationIssues).toBeUndefined();
  for(const run of [original.baseline,original.proposal])
    expect(run?.checks.map(row=>row.valuationOrigin)).toEqual(['archived','frozen']);
  expect(original.baseline?.checks.map(row=>row.valuationHash)).toEqual(original.proposal?.checks.map(row=>row.valuationHash));
  const change=db.prepare('UPDATE bars SET close=? WHERE date=?');
  change.run(19,from);
  const restated=await compare();
  expect(restated.valuationIssues).toMatchObject([{date:from,reason:'当前策略行情的收盘估值与原始归档不同',
    archivedHash:original.baseline?.checks[0]?.valuationHash,currentHash:restated.baseline?.checks[0]?.valuationHash}]);
  change.run(10,from);
  const concurrent=await compare(async date=>{
    if(date===through)change.run(18,through);
    return load(date);
  });
  expect(concurrent.valuationIssues).toMatchObject([{date:through,reason:'回放期间收盘估值发生变动'}]);
  expect(concurrent.baseline?.checks.map(row=>row.valuationHash)).toEqual(original.baseline?.checks.map(row=>row.valuationHash));
  expect(concurrent.proposal?.checks.map(row=>row.valuationHash)).toEqual(original.proposal?.checks.map(row=>row.valuationHash));
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

it('reads legacy hash-only evidence if its close still matches the source',async()=>{
 const {dir,...input}=sample(),root=join(dir,'archive'),day=dates[0]!;
 const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
 try{
   const valuation=readValuationRows(input.daily,day);
   const stored=gzipSync(JSON.stringify({schema:1,strategy:input.strategy,at:new Date(day+'T16:00:00+08:00').toISOString(),
     closeHash:hash(JSON.stringify(valuation)),board:await input.load(day)}));
   const archive=join(root,input.strategy,day);
   mkdirSync(archive,{recursive:true});
   writeFileSync(join(archive,hash(stored)+'.json.gz'),stored);
   expect(readStrategyEvidence(root,input.strategy,day,input.daily)).toMatchObject({origin:'archived',valuation});
   const db=new DatabaseSync(input.daily);
   db.prepare('UPDATE bars SET close=close+.01 WHERE date=?').run(day);
   db.close();
   expect(()=>readStrategyEvidence(root,input.strategy,day,input.daily)).toThrow('估值依据不一致');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('records when missing price observations prevent a valid return calculation',async ()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,opening:()=>undefined,
    benchmark:day=>day===dates[0]?4000:day===dates[2]?4200:undefined,
    benchmarkSource:'测试基准',
  });
  expect(report.complete).toBe(false);
  expect(report.observations[0]).toMatchObject({planned:1,unquoted:1});
  expect(report.metrics.cumulativeReturn).toBeNull();
  expect(report.metrics.benchmarkReturn).toBeCloseTo(.05);
  expect(report.metrics.excessReturn).toBeNull();
  expect(report.benchmark).toMatchObject({valid:2,expected:3,source:'测试基准'});
  expect(report.trades[0]).toMatchObject({price:null,shares:0});
 } finally {rmSync(dir,{recursive:true,force:true});}
});

it('does not treat archived last prices without an order book as trade evidence',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,opening:day=>({at:stamp(day),source:'历史成交快照',
   quotes:[{code,price:10,prev_close:10,quote_time:stamp(day),limit_up:11,limit_down:9,volume_shares:3_000_000}],
  })});
  expect(report.complete).toBe(false);
  expect(report.metrics.cumulativeReturn).toBeNull();
  expect(report.observations[0]).toMatchObject({planned:1,unquoted:1});
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('carries the ledger cost through a stock distribution and prorates two separate sales',async()=>{
 const {dir,...sampleInput}=sample();
 const exDate=dates[2]!,next='2026-12-10', action:CompanyAction={
   id:code+'@'+exDate,code,type:'stock-distribution',recordDate:dates[1]!,exDate,listingDate:exDate,paymentDate:exDate,
   cashPerShare:.2,stockPerShare:.4,knownAt:dates[0]+'T21:00:00+08:00',source:'https://example.com/distribution.pdf',revision:'c'.repeat(64),
 };
 try{
  const db=new DatabaseSync(sampleInput.daily);
  db.prepare('UPDATE bars SET close=8.10,adj_factor=1.4 WHERE date=?').run(exDate);
  db.prepare('INSERT INTO bars VALUES(?,?,8.20,1.4,3000000)').run(code,next);
  db.close();
  const report=await replayFund({...sampleInput,calendar:[...dates,next],through:next,
    load:async date=>{
      const board=await sampleInput.load(date===next?exDate:date);
      return {...board,date,generated:date};
    },
    plan:async input=>input.candidates.map(stock=>({code:stock.code,budget:1006,reason:'测试单手持仓'})),
    opening:date=>{
      const quote=date===dates[1]?priced(date,10):date===exDate?priced(date,8,7.71):priced(date,8.2,8.1);
      if(date===exDate)quote.order_book={bids:[{price:8,shares:100}],asks:[{price:8,shares:100}]};
      return {at:stamp(date),source:'固定测试盘口',quotes:[quote]};
    },
    corporateActions:date=>date>=exDate?[action]:[],
  });
  expect(report.complete).toBe(true);
  const [second,first,buy]=report.trades;
  expect(buy).toMatchObject({shares:100,price:10,cost:5.01});
  expect(first).toMatchObject({shares:100,status:'部分成交',soldCost:717.86,openedOn:dates[1],realizedPnl:76.73});
  expect(second).toMatchObject({shares:40,status:'已成交',soldCost:287.15,openedOn:dates[1],realizedPnl:35.69});
  expect(report.corporateActions.map(event=>[event.stage,event.shares,event.amount])).toEqual([
    ['paid',100,20],['shares-credited',40,0],['confirmed',100,20],
  ]);
  expect(report.metrics).toMatchObject({completedSales:2,winRate:1,averageHoldingSessions:1.5});
  expect(report.metrics.expectation).toBeCloseTo((76.73/717.86+35.69/287.15)/2);
  expect(report.curve.at(-1)?.equity).toBe(1000132.42);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('does not revive an exchange timestamp with contradictory quotes in a later archive frame',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  for(const variant of ['conflict','price-limit'] as const){
   const report=await replayFund({...sampleInput,opening:date=>{
     const quote=priced(date,10);
     if(variant==='price-limit')quote.prev_close=0;
     const at=stamp(date);
     const frames=[{at,source:'第一条记录',quotes:[quote]}];
     if(variant==='conflict')frames.push({at,source:'同一时刻不同报价',quotes:[priced(date,10.1)]});
     frames.push({at:date+'T09:34:30+08:00',source:'重复刊载同一行情时间',quotes:[priced(date,10)]});
     return frames;
   }});
   expect(report.complete).toBe(false);
   expect(report.observations[0]).toMatchObject({coverage:'missing',unquoted:1,gaps:[{code,reason:expect.any(String)}]});
   expect(report.metrics).toMatchObject({cumulativeReturn:null,expectation:null,winRate:null,emptyRatio:null,turnover:null});
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('accepts a fresh independent quote within the opening window after earlier bad data',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,opening:date=>{
   const early=stamp(date),later=date+'T09:34:40+08:00';
   return [{at:early,source:'早期损坏报价',quotes:[{...priced(date,10),prev_close:0}]},
     {at:later,source:'较晚的独立有效报价',quotes:[{...priced(date,10),quote_time:later}]}];
  }});
  expect(report.observations[0]).toMatchObject({coverage:'verified',planned:1,unquoted:0});
  expect(report.trades.find(trade=>trade.side==='买入')).toMatchObject({price:10,at:'2026-12-08T01:34:40.000Z'});
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('joins independently archived securities at the same matching timestamp',async()=>{
 const {dir,...sampleInput}=sample(), second='600001.SH';
 try{
  const db=new DatabaseSync(sampleInput.daily);
  db.prepare('INSERT INTO bars SELECT ?,date,close,adj_factor,volume FROM bars WHERE code=?').run(second,code);
  db.close();
  const report=await replayFund({...sampleInput,load:async date=>{
    const board=await sampleInput.load(date);
    return {...board,stocks:[...board.stocks,{...board.stocks[0]!,code:second}]};
  },opening:date=>{
    const quote=date===dates[1]?priced(date,10):priced(date,11.6,11);
    return [{at:stamp(date),source:'第一只证券',quotes:[quote]},
      {at:stamp(date),source:'第二只证券',quotes:[{...quote,code:second}]}];
  }});
  expect(report.complete).toBe(true);
  expect(report.observations.map(item=>[item.planned,item.unquoted,item.coverage])).toEqual([[2,0,'verified'],[2,0,'verified']]);
  expect(report.metrics.completedSales).toBe(2);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('rejects a future source before it can affect the replay plan',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  await expect(replayFund({...sampleInput,opening:()=>undefined,load:async date=>{
    const board=await sampleInput.load(date);
    return {...board,stocks:board.stocks.map(stock=>({...stock,evidence:{knownAt:'2026-12-08T10:00:00+08:00'}}))};
  }})).rejects.toThrow(/尚不可用的策略数据/);
  await expect(replayFund({...sampleInput,opening:()=>undefined,load:async date=>({
    ...await sampleInput.load(date),generated:'2026-12-08T15:00:00+08:00',
  })})).rejects.toThrow(/收盘范围/);
  await expect(replayFund({...sampleInput,opening:()=>undefined,load:async date=>({
    ...await sampleInput.load(date),version:'different-v1',
  })})).rejects.toThrow(/版本与回放策略不相符/);
  await expect(replayFund({...sampleInput,opening:()=>undefined,load:async date=>{
    const board=await sampleInput.load(date);
    return {...board,stocks:board.stocks.map(stock=>({...stock,evidence:{knownAt:date}}))};
  }})).rejects.toThrow(/尚不可用/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('rejects financial inputs captured after the archived strategy snapshot',async()=>{
 const {dir,...sampleInput}=sample(),root=join(dir,'archive'),day=dates[0]!;
 const fields=['profitKnownAt','operatingCashFlowKnownAt','dividendsKnownAt','balanceKnownAt','financingKnownAt',
   'peKnownAt','valuationKnownAt','previousMonthKnownAt'] as const;
 try{
  for(const field of fields){
    const board=await sampleInput.load(day);
    const controlled={...board,stocks:board.stocks.map(stock=>({...stock,evidence:{...stock.evidence,
      [field]:day+'T18:00:00+08:00'}}))};
    const original=join(root,field);
    captureStrategyEvidence(original,sampleInput.strategy,new Date(day+'T16:00:00+08:00'),controlled,sampleInput.daily);
    await expect(replayFund({...sampleInput,opening:()=>undefined,
      load:async date=>readStrategyEvidence(original,sampleInput.strategy,date,sampleInput.daily)}))
      .rejects.toThrow(/尚不可用的策略数据/);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('preserves a priced book for review when a missing valuation snapshot disqualifies performance',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,strategy:'value',opening:()=>undefined,load:async()=>undefined});
  expect(report.complete).toBe(false);
  expect(report.checks).toHaveLength(3);
  expect(report.checks[0]).toMatchObject({priced:true,strategyData:false});
  expect(report.metrics.cumulativeReturn).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps verified days when a later settlement lacks data and stops before later signals',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,opening:()=>undefined,
    load:async day=>day===dates[1]?undefined:sampleInput.load(day),
  });
  expect(report).toMatchObject({complete:false,requestedDays:3,settledDays:1,
    settlementStopped:{date:dates[1]},unprocessedDays:[dates[2]],
  });
  expect(report.curve.map(day=>day.date)).toEqual([dates[0]]);
  expect(report.metrics.annualized).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('does not score missing decision output as a complete return',async()=>{
 const {dir,...sampleInput}=sample();
 try{
  const report=await replayFund({...sampleInput,opening:()=>undefined,plan:async()=>[]});
  expect(report.checks[0]).toMatchObject({decisionComplete:false,strategyData:true});
  expect(report.complete).toBe(false);
  expect(report.trades).toEqual([]);
  expect(report.metrics.cumulativeReturn).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('replays earnings from the pre-open announcement set and applies the real execution clock',async()=>{
 const {dir,...sampleInput}=sample();
 const close=async (date:string):Promise<WaveDay>=>({...await sampleInput.load(date),version:'earnings-v1'});
 let future=false;
 try{
  const run=()=>replayFund({...sampleInput,strategy:'earnings',load:close,
    opening:date=>({at:stamp(date),source:'隔离测试盘口',quotes:[priced(date,10)]}),
    earningsOpening:async(reference,session,asOf)=>{
      const board=await close(reference);
      return {...board,generated:asOf.toISOString(),stocks:session===dates[1]?[{
        ...board.stocks[0]!,events:['可买入'],evidence:{
          announcementId:'sample-1',quarterEps:1.42,reportPeriod:'2026-09-30',sue:2.5,announcementRank:.08,
          publishedAt:session+'T08:10:00+08:00',
          firstKnownAt:session+(future?'T09:31:00+08:00':'T08:35:00+08:00'),
        },
      }]:[]};
    },
  });
  const result=await run();
  expect(result.complete).toBe(true);
  expect(result.earningsChecks?.map(check=>[check.date,check.status,check.orders])).toEqual([
    [dates[1],'verified',1],[dates[2],'verified',0],
  ]);
  expect(result.trades).toHaveLength(1);
  expect(result.trades[0]).toMatchObject({code,signal:dates[0],date:dates[1],side:'买入',price:10});

  future=true;
  const incomplete=await run();
  expect(incomplete.complete).toBe(false);
  expect(incomplete.earningsChecks?.[0]).toMatchObject({status:'missing',orders:0,
    reason:expect.stringContaining('尚不可用')});
  expect(incomplete.trades).toEqual([]);
  expect(incomplete.metrics.cumulativeReturn).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('ties earnings replay to the actual captured board and its announcement checkpoint',async()=>{
 const {dir,...sampleInput}=sample();
 const [reference,session]=dates as [string,string,string];
 const snapshot:WaveDay={...await sampleInput.load(reference),version:'earnings-v1',generated:session+'T08:30:00+08:00',
  stocks:[],picks:[]};
 const cutoff=new Date(session+'T09:29:54+08:00');
 const received=new Date(session+'T08:31:00+08:00');
 const before=reference+'T09:28:50+08:00';
 try{
  expect(captureEarningsOpeningEvidence(dir,reference,session,new Date(session+'T09:30:01+08:00'),snapshot)).toBe(false);
  expect(captureEarningsOpeningEvidence(dir,reference,session,new Date(session+'T08:29:00+08:00'),snapshot)).toBe(false);
  expect(captureEarningsOpeningEvidence(dir,reference,session,received,snapshot,before)).toBe(true);
  expect(readEarningsOpeningEvidence(dir,reference,session,cutoff)).toBeUndefined();
  expect(readEarningsOpeningEvidence(dir,reference,session,new Date(session+'T08:30:55+08:00'),before)).toBeUndefined();
  const selected=readEarningsOpeningEvidence(dir,reference,session,cutoff,before)!;
  expect(selected).toMatchObject({origin:'archived',capturedAt:received.toISOString(),
    boardHash:createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')});
  expect(captureEarningsOpeningEvidence(dir,reference,session,received,snapshot)).toBe(true);
  const run=(earningsOpening:Parameters<typeof replayFund>[0]['earningsOpening'])=>replayFund({...sampleInput,
    strategy:'earnings',through:session,opening:()=>undefined,
    load:async date=>({...await sampleInput.load(date),version:'earnings-v1'}),...(earningsOpening?{earningsOpening}:{})});
  const report=await run(async(ref,day,asOf,after)=>readEarningsOpeningEvidence(dir,ref,day,asOf,after));
  expect(report.earningsChecks?.[0]).toMatchObject({source:'archived',status:'verified',hash:expect.any(String),
    boardHash:selected.boardHash});
  expect(report.complete).toBe(true);
  const research=await run(async()=>({board:snapshot,origin:'reconstructed'}));
  expect(research.earningsChecks?.[0]).toMatchObject({source:'reconstructed',status:'partial'});
  expect(research.metrics.cumulativeReturn).toBeNull();
  const partial=await run(async()=>({...snapshot,coverage:{...snapshot.coverage,componentIssues:['公告覆盖待核']}}));
  expect(partial.earningsChecks?.[0]).toMatchObject({status:'partial',decisionComplete:false,reason:'公告覆盖待核'});
  expect(partial.complete).toBe(false);
  const missing=await run(undefined);
  expect(missing.earningsChecks?.[0]).toMatchObject({source:'missing',status:'missing'});
  expect(missing.complete).toBe(false);
  const folder=join(dir,'earnings_opening',session);
  writeFileSync(join(folder,readdirSync(folder)[0]!),Buffer.from('修改了归档'));
  expect(()=>readEarningsOpeningEvidence(dir,reference,session,cutoff)).toThrow('摘要不符');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('pins the entire original universe on a unit basis and refuses any price, volume or missing-code conflict',()=>{
  const row={code:'000001.SZ',close:10,volume:100,adj_factor:1};
  const later={...row,adj_factor:.98};
  expect(replayBasis([row],[later])).toEqual({pinned:[later],changed:1});
  for(const patch of [{close:11},{volume:90},{code:'missing'},{adj_factor:0}])
    expect(replayBasis([row],[{...later,...patch}])).toBeUndefined();
  expect(replayBasis([later],[row])).toBeUndefined();
});

import {verifyFixedClose} from '../src/strategies/fund-decisions.js';
import type {FundDay} from '../src/strategies/fund.js';

it('audits fixed close orders across batches and rejects missing or modified budgets',async()=>{
 const {dir,...input}=sample();
 try{
   const execution={fixedAllocationPct:2,maxSinglePct:10,maxTotalPct:75,maxPositions:30};
   const board=await input.load(input.from);
   board.stocks=Array.from({length:26},(_,i)=>({...board.stocks[0]!,code:String(600000+i)+'.SH'}));
   board.coverage.expected=board.coverage.valid=26;
   let closed:FundDay|undefined;
   await replayFund({...input,through:input.from,strictCreation:true,configuration:{execution},
     opening:()=>undefined,load:async()=>board,record:day=>{closed=day;},
     plan:async()=>{throw Error('unexpected model call');}});
   const day=closed!,decision=day.decision!;
   expect(decision.batches).toHaveLength(2);
   const valid=()=>verifyFixedClose(decision,day,board.stocks,execution);
   expect(valid()).toBe(true);
   const second=decision.batches[1]!;
   second.accepted[0]!.budget++;
   expect(valid()).toBe(false);
   second.accepted[0]!.budget--;
   expect(valid()).toBe(true);
   day.pending.pop();
   expect(valid()).toBe(false);
   decision.batches.pop();
   expect(valid()).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('still requires a genuine request and receipt for discretionary and veto decisions',async()=>{
 const {dir,...input}=sample();
 try{
  for(const configuration of [{},{execution:{fixedAllocationPct:8,maxSinglePct:10,maxTotalPct:50,maxPositions:5},
    assessment:{mode:'veto-v1' as const,thesis:'经营改善',entry:'回款改善',invalidation:'应收恶化'}}]){
    await expect(replayFund({...input,configuration,through:input.from,strictCreation:true,
      opening:()=>undefined,plan:async()=>[{code,budget:1,reason:'缺少回执'}]})).rejects.toThrow('逐日模型决策证据不完整');
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('runs fixed exposure in the shared ledger without calling the discretionary planner',async()=>{
 const {dir,...input}=sample();
 try{
   let calls=0;
   const report=await replayFund({...input,strictCreation:true,
     configuration:{cadence:'daily',execution:{fixedAllocationPct:8,maxSinglePct:10,maxTotalPct:50,maxPositions:5}},
     plan:async()=>{calls++;return [];},
     opening:day=>({at:stamp(day),source:'模拟测试固定输入',
       quotes:[priced(day,day===dates[1]?10:11.6,day===dates[1]?10:11)]})});
   expect(calls).toBe(0);
   expect(report.allocationPolicy).toBe('fixed_nav_v1');
   expect(report.complete).toBe(true);
   const buy=report.trades.find(t=>t.side==='买入')!;
   expect(buy.shares).toBe(7900);
   expect(report.metrics.completedSales).toBe(1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

import {saveSelectionHistory} from '../src/strategies/selection-history.js';
import {historyWindow,simulateCreation,verifiedCarry,verifiedCreation} from '../src/strategies/creation-history.js';
import {WaveFund} from '../src/strategies/fund.js';
it('binds history to the reviewed draft and continues the position on the next opening after restart',async()=>{
 const {dir,...input}=sample();
 try{
  expect(historyWindow(['2023-12-08',...dates],'2026-12-09',dates[2]!)).toEqual({from:dates[0],through:dates[2]});
  expect(()=>historyWindow(dates,'2026-12-09',dates[2]!,6)).toThrow();
  const summary=await simulateCreation(dir,'draft',3,{...input,through:dates[1]!,
    plan:async d=>d.candidates.map(c=>({code:c.code,budget:50000,reason:'试买'})),
    opening:day=>({at:stamp(day),source:'回归行情',quotes:[priced(day,10)]})});
  expect(summary.allowed,summary.reason).toBe(true);
  expect(()=>verifiedCarry(dir,'changed',summary,dates[1]!)).toThrow();
  expect(()=>verifiedCarry(dir,'draft',summary,dates[2]!)).toThrow();
  const balance=verifiedCarry(dir,'draft',summary,dates[1]!);
  expect(balance.at(-1)!.positions).toHaveLength(1);
  const open=()=>new WaveFund('',dir,'created','turtle');
  open().change('clone',new Date(dates[1]+'T18:00:00+08:00'),balance);
  const user=open();
  const verified=verifiedCreation(dir,'draft',summary,dates[1]!);
  saveSelectionHistory(user.directory,user.report().id!,balance,verified.selections!);
  const history=open().strategySelectionHistory()!;
  expect(history.dates).toEqual([dates[1],dates[0]]);
  expect(history.read(dates[0]!)?.stocks[0]).toMatchObject({code,events:['可买入']});
  expect(history.read(dates[1]!)?.stocks[0]).toMatchObject({code,events:['策略退出']});
  expect(user.report().last?.cash).toEqual(balance.at(-1)!.cash);
  expect(user.report().last?.positions).toEqual(balance.at(-1)!.positions);
  await user.tick(()=>new Date(stamp(dates[2]!)),dates,async()=>undefined,input.daily,async()=>[priced(dates[2]!,11.6,11)],async()=>[]);
  expect(user.report().curve).toHaveLength(2);
  expect(open().report().last?.trades[0]?.side).toBe('卖出');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('persists all sessions of a three-year calendar, not just the ending balance',async()=>{
 const {dir,daily}=sample();
 try{
  const calendar=JSON.parse((await import('node:fs')).readFileSync(join(repoRoot,'config/trade_calendar.json'),'utf8')) as string[];
  const through='2026-12-24';
  const range=historyWindow(calendar,through,through);
  const days=calendar.filter(x=>x>=range.from&&x<=through);
  const db=new DatabaseSync(daily);
  db.exec('BEGIN');
  const put=db.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)');
  for(const day of days)if(!dates.includes(day))put.run(code,day);
  db.exec('COMMIT');db.close();
  const sample=fundCatalog(repoRoot).find(s=>s.id==='turtle')!;
  const id='study_test_fund',name='测试研究员';
  const pkg=fundPackageSchema.parse({id,name,format:2,portrait:'man-01',introduction:'隔离测试策略',release:'1.0.0',
    persona:'仅供试验',duties:'核对策略',review:'核对账本',guide:'历史回放'.repeat(300),
    strategy:{...sample,id,botId:id,name,executor:'turtle',execution:{maxSinglePct:10,maxTotalPct:50,maxPositions:5}},
    cards:{profileTab:'identity',performancePeriod:'历史以来',boardStage:'qualified',layout:[
      {id:'qualified',label:'入围'},{id:'holding',label:'持仓'},{id:'exited',label:'退出'}]}});
  const result=await simulateCreation(dir,'three-year-fixture',3,{...range,calendar,daily,strategy:id,configuration:pkg.strategy,phase:'delivery',
    plan:async (d,runtime)=>{
      const prompt='fixture';
      runtime.onRequest('fixture',prompt,createHash('sha256').update(prompt).digest('hex'));
      runtime.onReceipt({id:'fixture',model:'fixture'} as any);
      return d.candidates.map(c=>({code:c.code,budget:50000,reason:'试买'}));
    },
    opening:day=>({at:stamp(day),source:'回归行情',quotes:[priced(day,10)]}),
    load:async day=>({origin:'archived',capturedAt:day+'T16:00:00+08:00',hash:'a'.repeat(64),valuationHash:'b'.repeat(64),
     valuation:[{code,close:10,adj_factor:1,volume:3000000}],
     board:{date:day,generated:day,version:'turtle-v1',coverage:{expected:1,valid:1,status:'complete'},picks:[],
     stocks:[{code,name:'样本',price:10,round:0,change:null,volumeRatio:null,gap:null,events:day===days[0]?['可买入']:day===days[1]?['策略退出']:[],evidence:{atr:.5,factor:1,adjusted:10}}]}})});
  expect(result.days).toBe(days.length);
  const ledger=verifiedCarry(dir,'three-year-fixture',result,through);
  const carry=verifiedCreation(dir,'three-year-fixture',result,through,'delivery');
  const {requireReplay}=await import('../src/strategies/creation-history.js');
  expect(()=>requireReplay(ledger,carry.selections,pkg.strategy,result.policy!)).toThrow('禁止导入');
  expect(()=>requireReplay(carry.historicalClose,carry.selections,{...pkg.strategy,rules:'changed'},result.policy!)).toThrow('禁止导入');
  const value={requestId:crypto.randomUUID(),package:pkg};
  const v={value,key:'P1',trial:result,round:1,label:'测试',group:1,
    ...grade(result,{years:3,ratio:60,returnPct:0,drawdown:15,ranking:'balanced',specified:false,blocked:''},100)};
  expect(inspectBoard(carry,pkg).at(-1)?.count).toBe(1);
  const research=makeStudy(v,[],()=>carry,new Map());
  expect(research.trials[0]!.fills.length).toBe(2);
  const identity=installFundPackage({...value,package:{...pkg,research}},{installationRoot:dir,ownerId:'tester',
    reservedIds:[],reservedNames:[],now:new Date(through+'T18:00:00+08:00'),catalogWorkshop:true,...carry});
  const loaded=readInstalledFund(dir,identity.id);
  const trialAccount=new WaveFund(repoRoot,dir,id,id,true,loaded.strategy,identity.accountId,loaded.paths.fund);
  expect(trialAccount.running).toBe(true);
  expect(trialAccount.report().last?.equity).toBe(result.equity);
  expect(trialAccount.strategySelectionHistory()?.dates.length).toBe(days.length);

  const account=()=>new WaveFund('',dir,'long_fund','turtle');
  account().change('clone',new Date(through+'T17:00:00+08:00'),ledger);
  const r=account().report();
  expect(r.curve.map(v=>v.date)).toEqual(days);
  expect(r.trades).toHaveLength(2);
  expect(r.replayThrough).toBe(through);
  expect(readdirSync(join(dir,result.id)).filter(x=>x.endsWith('.gz'))).toHaveLength(days.length);
 }finally{rmSync(dir,{recursive:true,force:true});}
},120000);

it('isolates a bad security without using later bars or removing a valid peer',async()=>{
 const {dir,...input}=sample();
 try{
  const other='600001.SH',bad='600002.SH';
  const db=new DatabaseSync(input.daily);
  for(const d of dates)db.prepare('INSERT INTO bars VALUES(?,?,10,1,100000)').run(other,d);
  db.close();
  const seen:string[][]=[];
  const report=await replayFund({...input,isolateUnavailable:true,load:async day=>{
    const b=await input.load(day),first=b.stocks[0]!;
    return {...b,stocks:[first,{...first,code:other,price:10},{...first,code:bad}]};
  },plan:async d=>{
    seen.push(d.candidates.map(c=>c.code));
    return d.candidates.map(c=>({code:c.code,budget:50000,reason:'选入'}));
  },opening:day=>({at:stamp(day),source:'回归行情',quotes:[priced(day,day===dates[1]?10:11.6,day===dates[1]?10:11)]})});
  expect(seen[0]).toEqual([code,other]);
  expect(report.exclusions.some(x=>x.code===bad&&x.phase==='close')).toBe(true);
  expect(report.exclusions.some(x=>x.code===other&&x.phase==='open')).toBe(true);
  expect(report.trades.filter(t=>t.shares>0).map(t=>t.code)).toEqual([code,code]);
  expect(report.complete).toBe(true);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps an acquired holding through a missing close and rechecks it after recovery',async()=>{
 const {dir,...input}=sample();
 try{
  const db=new DatabaseSync(input.daily);
  db.prepare('DELETE FROM bars WHERE date=?').run(dates[1]!);
  db.close();
  const report=await replayFund({...input,isolateUnavailable:true,
    opening:day=>({at:stamp(day),source:'回归行情',quotes:[priced(day,10)]})});
  expect(report.settledDays).toBe(3);
  expect(report.trades.filter(t=>t.shares>0).map(t=>t.side)).toEqual(['买入']);
  expect(report.exclusions.some(x=>x.date===dates[1]&&x.code===code)).toBe(true);
  expect(report.curve[1]?.equity).toBeGreaterThan(0);
  expect(report.curve[2]?.equity).toBeGreaterThan(report.curve[1]!.equity!);
  expect(report.complete).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('settles opening windows at 09:35 and keeps their source separate from original depth',async()=>{
 const {dir,...input}=sample();
 try{
  const report=await replayFund({...input,opening:()=>{throw Error('unexpected book request');},
    window:async(day,codes)=>{
      expect(codes).toContain(code);
      const price=day===dates[1]?10:11.6;
      return {policy:{scenario:'standard',slipBps:5,capacityBps:100},bars:[{
        code,price,prev_close:day===dates[1]?10:11,limit_up:day===dates[1]?11:12.1,limit_down:day===dates[1]?9:9.9,
        quote_time:day+'T09:35:00+08:00',low:price-.1,high:price+.1,volume_shares:30000000,amount:30000000*price,source:'test'}]};
    }});
  expect(report.executionPolicy).toBe('opening-vwap-v1');
  expect(report.trades.map(t=>t.price)).toEqual([11.59,10.01]);
  expect(report.observations.every(o=>o.origin==='window'&&!o.originalBuys&&!o.originalSells)).toBe(true);
  expect(report.metrics.completedSales).toBe(1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('requires the same risk panel, the actual denominator and a same-day close for a reconstructed screen',()=>{
 const day='2026-12-07',panel='f'.repeat(64);
 const coverage={researchOnly:true,status:'complete' as const,valid:99,expected:99,originalCoverage:{valid:99,expected:100},
   unavailable:{'600000.SH':'停牌'},riskPanelSha256:panel,researchAsOf:day+'T15:59:59Z'};
 expect(auditedClose(day,coverage,panel)).toBe(true);
 const remote='a'.repeat(64);
 const both={...coverage,openingRiskSha256:remote};
 const {riskPanelSha256:_,...onlyRemote}=both;
 expect(auditedClose(day,onlyRemote,'',remote)).toBe(true);
 expect(auditedClose(day,onlyRemote,'',panel)).toBe(false);
 expect(auditedClose(day,onlyRemote,remote)).toBe(false);
 expect(auditedClose(day,both,panel,remote)).toBe(true);
 expect(auditedClose(day,both,'',remote)).toBe(false);
 expect(auditedClose(day,both,panel)).toBe(false);
 expect(auditedClose(day,{...onlyRemote,valid:93,expected:93},'',remote)).toBe(false);
 expect(auditedClose(day,coverage,'e'.repeat(64))).toBe(false);
 for(const changes of [{researchAsOf:'2026-12-07T16:00:00Z'},{researchAsOf:day+'T06:59:59Z'},{unavailable:{}},
   {researchOnly:false},{originalCoverage:{valid:99,expected:99}},{componentIssues:['历史数据缺失']}]){
   expect(auditedClose(day,{...coverage,...changes},panel)).toBe(false);
 }
});

it.each([false,true])('marks the last holding to market and carries only a real exit signal (exit=%s)',async exit=>{
 const {dir,...input}=sample();
 const {WaveFund}=await import('../src/strategies/fund.js');
 const {simulateCreation,verifiedCarry}=await import('../src/strategies/creation-history.js');
 try{
  const through=dates[1]!,next=dates[2]!;
  const summary=await simulateCreation(dir,'mark-at-end',1,{...input,through,
   load:async d=>{
    const board=await input.load(d);
    if(!exit&&d===through)board.stocks[0]!.events=[];
    return board;
   },
   opening:d=>({at:stamp(d),source:'回归行情',quotes:[priced(d,10)]}),
   plan:async d=>d.candidates.map(c=>({code:c.code,budget:50000,reason:'试买'}))});
  const history=verifiedCarry(dir,'mark-at-end',summary,through);
  const close=history.at(-1)!;
  expect(close.positions).toHaveLength(1);
  const holding=close.positions[0]!;
  expect(close.equity).toBeCloseTo(close.cash+holding.shares*11,2);
  expect(close.pending.map(o=>o.side)).toEqual(exit?['卖出']:[]);
  const acc=()=>new WaveFund('',dir,'carry_fund','turtle');
  acc().change('clone',new Date(next+'T08:00:00+08:00'),history);
  const carried=acc().report();
  expect(carried.last?.positions).toMatchObject([{code,shares:holding.shares,cost:holding.cost,bought:through}]);
  expect(carried.last?.cash).toBe(close.cash);
  expect(carried.trades.map(t=>t.side)).toEqual(['买入']);
  await acc().tick(()=>new Date(stamp(next)),dates,async()=>undefined,input.daily,
    async()=>[priced(next,11.6,11)],async()=>[]);
  const after=acc().report();
  expect(after.last?.positions).toHaveLength(exit?0:1);
  expect(after.trades.map(t=>t.side)).toEqual(exit?['卖出','买入']:['买入']);
  if(exit)expect(after.trades[0]?.date).toBe(next);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('carries the final buy into live trading only for an uninterrupted pre-open creation',async()=>{
 const {dir,...input}=sample();
 const {WaveFund}=await import('../src/strategies/fund.js');
 const {simulateCreation,verifiedCarry}=await import('../src/strategies/creation-history.js');
 try{
  const day=dates[0]!,next=dates[1]!;
  const result=await simulateCreation(dir,'last-order',1,{...input,through:day,opening:()=>undefined,
   plan:async d=>d.candidates.map(c=>({code:c.code,budget:50000,reason:'试买'}))});
  const ledger=verifiedCarry(dir,'last-order',result,day);
  expect(ledger[0]!.pending[0]?.side).toBe('买入');
  for(const paused of [false,true]){
   const acc=()=>new WaveFund('',dir,paused?'paused_fund':'new_fund','turtle');
   acc().change('clone',new Date(next+'T08:00:00+08:00'),ledger);
   if(paused){
    acc().change('pause',new Date(next+'T08:10:00+08:00'));
    acc().change('resume',new Date(next+'T08:30:00+08:00'));
   }
   await acc().tick(()=>new Date(stamp(next)),dates,async()=>undefined,input.daily,
    async()=>[priced(next,10)],async()=>[]);
   const r=acc().report();
   expect(r.last?.positions.length).toBe(paused?0:1);
   expect(r.curve).toHaveLength(1);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('does not count a previous signal targeting today as a new close decision',async()=>{
 const {dir,...input}=sample();
 const signals:(string|undefined)[]=[];
 try{
  await replayFund({...input,opening:day=>({at:stamp(day),source:'隔离测试盘口',quotes:[priced(day,10)]}),
   record:(_day,evidence)=>signals.push((evidence as {decision?:{signalDate:string}}).decision?.signalDate)});
  expect(signals).toEqual([dates[0],undefined,undefined]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('binds reconstructed selections to the verified opening risk source of the same day',async()=>{
 const {dir,...input}=sample();
 try{
  const hash='b'.repeat(64);
  for(const trusted of [undefined,'a'.repeat(64),hash]){
   const result=await simulateCreation(dir,'public-risk',3,{...input,through:input.from,plan:async()=>[],
    opening:()=>undefined,verifiedOpeningRisk:day=>day===input.from?trusted:undefined,
    load:async day=>{
     const base=await input.load(day);
     const coverage={...base.coverage,originalCoverage:{valid:1,expected:1},unavailable:{},
       researchOnly:true,researchAsOf:day+'T15:59:59Z',openingRiskSha256:hash};
     return {origin:'reconstructed',board:{...base,coverage,stocks:[]}};
    }});
   expect(result.allowed,result.reason).toBe(trusted===hash);
   if(trusted!==hash)expect(result.reason).toContain(input.from);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('clears only the interrupted draft on an explicit cancellation during settlement',async()=>{
 const {dir,...input}=sample();
 const controller=new AbortController();
 try{
  const root=join(dir,'history');
  mkdirSync(join(root,'prior'),{recursive:true});
  let days=0;
  await expect(simulateCreation(root,'cancel',3,{...input,signal:controller.signal,through:dates[1]!,
   checkpoint:async()=>{if(++days===2)controller.abort();},
   opening:day=>({at:stamp(day),source:'回归行情',quotes:[priced(day,10)]}),plan:async()=>[],
  })).rejects.toMatchObject({name:'AbortError'});
  expect(days).toBe(2);
  expect(readdirSync(root)).toEqual(['prior']);
  await expect(simulateCreation(root,'failure',3,{...input,through:dates[1]!,plan:async()=>[],
   checkpoint:async()=>{throw Error('offline');},
  })).rejects.toThrow('offline');
  const failed=readdirSync(root).find(id=>id!=='prior')!;
  expect(readdirSync(join(root,failed))).toContain('interrupted.json');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('stops an HTTP creation trial on disconnect and rejects late completion',async()=>{
 const {connectedTrial}=await import('../src/strategies/creation-history.js');
 const {createServer,get}=await import('node:http');
 const {once}=await import('node:events');
 const started=Promise.withResolvers<void>(),finished=Promise.withResolvers<unknown>();
 const server=createServer((_req,res)=>{
  void connectedTrial(res,async signal=>{
   started.resolve();
   await once(signal,'abort');
   return 'late';
  }).then(finished.resolve,finished.reject);
 });
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address() as import('node:net').AddressInfo;
  const req=get('http://127.0.0.1:'+addr.port+'/');
  req.on('error',()=>{});
  await started.promise;
  const check=expect(finished.promise).rejects.toMatchObject({name:'AbortError'});
  req.destroy();
  await check;
 }finally{server.closeAllConnections();server.close();}
});

it('uses verified research depth only for frozen orders when original observations are absent',async()=>{
  const {researchBooks}=await import('../src/strategies/research-books.js');
  const {dir,...input}=sample();
  try{
    const index:Record<string,{rows:number;sha256:string}>={};
    for(const day of dates.slice(1)){
      const p=day===dates[1]?10:11;
      const levels=(step:number)=>Array.from({length:5},(_,i)=>[Math.round((p+step*(i+1))*100)/100,500000]).flat();
      const bytes=gzipSync(JSON.stringify([[code,93002000,p,p,3000000,p*1.1,p*0.9,...levels(-0.01),...levels(0.01)]]));
      writeFileSync(join(dir,day+'.json.gz'),bytes);
      index[day]={rows:1,sha256:createHash('sha256').update(bytes).digest('hex')};
    }
    writeFileSync(join(dir,'index.json'),JSON.stringify(index));
    const read=researchBooks(dir);
    expect(read(dates[1]!,new Set(['000001.SZ']))).toEqual([]);
    const report=await replayFund({...input,opening:()=>undefined,openingOrigin:()=>'archived',researchBooks:read});
    expect(report.observations[0]).toMatchObject({origin:'supplied',originalBuys:0,unquoted:0});
    expect(report.observations[0]?.source).toContain('HF China');
    expect(report.trades.some(t=>t.side==='买入')).toBe(true);
    writeFileSync(join(dir,dates[1]+'.json.gz'),'corrupt');
    expect(()=>read(dates[1]!,new Set([code]))).toThrow('校验失败');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('synchronizes private quotes at ten-second cutoffs without exposing the next print',async()=>{
  const {researchBooks}=await import('../src/strategies/research-books.js');
  const dir=mkdtempSync(join(tmpdir(),'hf-asof-'));
  const day='2024-01-10';
  try{
    const row=(code:string,time:number)=>[code,time,10,10,5000,11,9,9.99,100,...Array(8).fill(0),10.01,200,...Array(8).fill(0)];
    const bytes=gzipSync(JSON.stringify([row('600002.SH',93010000),row('600001.SH',93009999),
      row('000001.SZ',93000000),row('000002.SZ',93459999)]));
    writeFileSync(join(dir,day+'.json.gz'),bytes);
    writeFileSync(join(dir,'index.json'),JSON.stringify({[day]:{rows:4,sha256:createHash('sha256').update(bytes).digest('hex')}}));
    const frames=researchBooks(dir)(day,new Set(['600001.SH','600002.SH','000001.SZ','000002.SZ']));
    expect(frames.map(f=>f.quotes.map(q=>q.code))).toEqual([['000001.SZ'],['600002.SH','600001.SH']]);
    for(const f of frames){
      expect(Date.parse(f.at)).toBeLessThan(Date.parse(day+'T09:35:00+08:00'));
      expect(f.quotes.every(q=>Date.parse(q.quote_time)+3000<=Date.parse(f.at)&&Date.parse(f.at)-Date.parse(q.quote_time)<13000)).toBe(true);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('pins the selected opening book version per replay and retains recovered times',async()=>{
  const {researchBooks}=await import('../src/strategies/research-books.js');
  const dir=mkdtempSync(join(tmpdir(),'hf-refined-'));
  const day='2024-01-10',wanted=new Set(['000592.SZ']);
  try{
    const publish=(folder:string,rows:unknown[])=>{
      const bytes=gzipSync(JSON.stringify(rows));
      writeFileSync(join(folder,day+'.json.gz'),bytes);
      writeFileSync(join(folder,'index.json'),JSON.stringify({[day]:{rows:rows.length,original:0,added:rows.length,
        sha256:createHash('sha256').update(bytes).digest('hex')}}));
    };
    publish(dir,[]);
    const initial=researchBooks(dir);
    expect(initial(day,wanted)).toEqual([]);
    const secondary=join(dir,'refined');
    mkdirSync(secondary);
    publish(secondary,[['000592.SZ',93003000,2.57,2.59,1823200,2.85,2.33,2.56,100,...Array(8).fill(0),2.57,200,...Array(8).fill(0)]]);
    expect(initial(day,wanted)).toEqual([]);
    const refreshed=researchBooks(dir);
    expect(refreshed(day,wanted)[0]?.quotes[0]?.quote_time).toBe(day+'T09:30:03.000+08:00');
    writeFileSync(join(secondary,day+'.json.gz'),'bad');
    expect(()=>refreshed(day,wanted)).toThrow('校验失败');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps earlier research fills independent of later or unrelated archived quotes',async()=>{
  const {dir,...input}=sample();
  const get=(day:string,source:string,time:string,symbol=code)=>{
    const at=day+'T'+time+'+08:00';
    return {source,at,quotes:[{...priced(day,day===dates[1]?10:11,day===dates[1]?10:11),quote_time:at,code:symbol}]};
  };
  try{
    const run=(time:string,symbol=code)=>replayFund({...input,openingOrigin:()=>'archived',
      opening:day=>[get(day,originalOpeningSource,time,symbol)],
      researchBooks:day=>[get(day,'HF research','09:30:09.999')]});
    for(const report of [await run('09:30:15'),await run('09:30:01','000001.SZ')]){
      expect(report.observations[0]).toMatchObject({origin:'supplied',unquoted:0,originalBuys:0});
      expect(report.trades.find(t=>t.side==='买入')?.at).toBe(dates[1]+'T01:30:09.999Z');
    }
    const same=await run('09:30:09.999');
    expect(same.observations[0]).toMatchObject({origin:'archived',originalBuys:1,unquoted:0});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('reads a separate hash-checked day only with official limits and no conflicting base',async()=>{
  const {researchBooks}=await import('../src/strategies/research-books.js');
  const dir=mkdtempSync(join(tmpdir(),'hf-new-day-'));
  const day='2026-11-03',wanted=new Set(['000592.SZ']);
  const secondary=join(dir,'additional');
  try{
    mkdirSync(secondary);
    const data=gzipSync(JSON.stringify([['000592.SZ',93003000,2.57,2.59,500,2.85,2.33,2.56,100,...Array(8).fill(0),2.57,200,...Array(8).fill(0)]]));
    writeFileSync(join(dir,'index.json'),'{}');
    writeFileSync(join(secondary,day+'.json.gz'),data);
    const manifest=(limitBasis:string)=>JSON.stringify({[day]:{limitBasis,rows:1,sha256:createHash('sha256').update(data).digest('hex')}});
    writeFileSync(join(secondary,'index.json'),manifest('computed'));
    expect(()=>researchBooks(dir)(day,wanted)).toThrow('限价未核');
    writeFileSync(join(secondary,'index.json'),manifest('official'));
    expect(researchBooks(dir)(day,wanted)[0]?.quotes[0]?.price).toBe(2.57);
    writeFileSync(join(dir,'index.json'),manifest('official'));
    expect(()=>researchBooks(dir)(day,wanted)).toThrow('冲突');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps only prior valuation prices for 60 seconds and invalidates conflicting prints',async()=>{
  const {openingSnapshots}=await import('../src/strategies/opening-evidence.js');
  const day=dates[1]!,start=Date.parse(day+'T09:30:00+08:00');
  const frame=(ms:number,quotes:Tick[])=>({at:new Date(start+ms).toISOString(),quotes,source:'sample'});
  const tick={...priced(day,10),quote_time:frame(0,[]).at};
  const frames=openingSnapshots(day,[frame(60001,[]),frame(60000,[]),frame(0,[tick])],new Set([code]));
  expect(frames[0]?.marks).toEqual([]);
  expect(frames[1]?.quotes).toEqual([]);
  expect(frames[1]?.marks[0]?.price).toBe(10);
  expect(frames[1]?.marks[0]?.order_book).toBeUndefined();
  expect(frames[2]?.marks).toEqual([]);
  const conflict=openingSnapshots(day,[frame(0,[tick]),frame(1,[{...tick,price:11}]),frame(2,[])],new Set([code]));
  expect(conflict.every(f=>!f.marks.length)).toBe(true);
});

it('carries a position and pending exit across the verified 2025 code change without rewriting the entry',async()=>{
  const {dir,daily,load}=sample();
  const calendar=['2025-02-13','2025-02-14','2025-02-17'];
  const symbols=['300114.SZ','300114.SZ','302132.SZ'];
  try{
    const db=new DatabaseSync(daily);
    dates.forEach((d,i)=>db.prepare('UPDATE bars SET date=?,code=? WHERE date=?').run(calendar[i]!,symbols[i]!,d));
    db.close();
    const report=await replayFund({daily,calendar,from:calendar[0]!,through:calendar[2]!,strategy:'turtle',
      load:async day=>{
        const i=calendar.indexOf(day),board=await load(dates[i]!);
        return {...board,date:day,generated:day,stocks:board.stocks.map(s=>({...s,code:symbols[i]!,name:i===2?'中航成飞':'中航电测'}))};
      },
      opening:()=>undefined,researchBooks:(day,wanted)=>{
        const i=calendar.indexOf(day);
        if(i===2)expect([...wanted]).toEqual(['302132.SZ']);
        return [{at:stamp(day),source:'模拟输入',quotes:[{...priced(day,i===2?11.6:10,i===2?11:10),code:symbols[i]!}]}];
      }});
    const [sell,buy]=report.trades;
    expect(buy).toMatchObject({code:'300114.SZ',date:'2025-02-14',side:'买入'});
    expect(sell).toMatchObject({code:'302132.SZ',name:'中航成飞',side:'卖出',openedOn:'2025-02-14',
      signal:'2025-02-14',date:'2025-02-17',shares:buy!.shares});
    expect(sell!.soldCost).toBeCloseTo(buy!.matching!.gross+buy!.cost,2);
    expect(report.metrics).toMatchObject({completedSales:1,averageHoldingSessions:1});
    expect(report.observations.every(o=>o.unquoted===0)).toBe(true);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps a code transition idempotent and refuses to merge two accounts for a symbol',async()=>{
  const {carrySecurity}=await import('../src/strategies/security-transition.js');
  const original={code:'300114.SZ',name:'中航电测',shares:800,cost:48100,bought:'2025-02-13'};
  const prior=carrySecurity([original],'2025-02-13','2025-02-14');
  const next=carrySecurity(prior,'2025-02-14','2025-02-17');
  expect(next).toEqual([{...original,name:'中航成飞',code:'302132.SZ'}]);
  expect(prior[0]!.code).toBe('300114.SZ');
  expect(carrySecurity(next,'2025-02-17','2025-02-18')).toEqual(next);
  expect(()=>carrySecurity([...prior,...next],'2025-02-14','2025-02-17')).toThrow('同时存在');
});

it('checks the symbol supplement and never replaces a primary quote',async()=>{
  const {researchBooks}=await import('../src/strategies/research-books.js');
  const dir=mkdtempSync(join(tmpdir(),'symbol-overlay-'));
  const day='2025-02-17',symbol='302132.SZ',wanted=new Set([symbol]);
  try{
    const put=(path:string,code:string,price:number)=>{
      mkdirSync(path,{recursive:true});
      const data=gzipSync(JSON.stringify([[code,93003000,price,10,1000,12,8,9.99,100,...Array(8).fill(0),10.01,100,...Array(8).fill(0)]]));
      writeFileSync(join(path,day+'.json.gz'),data);
      writeFileSync(join(path,'index.json'),JSON.stringify({[day]:{rows:1,limitBasis:'official',sha256:createHash('sha256').update(data).digest('hex')}}));
    };
    const extra=join(dir,'symbol-302');
    put(dir,'000001.SZ',10);put(extra,symbol,10);
    expect(researchBooks(dir)(day,wanted)[0]?.quotes[0]?.code).toBe(symbol);
    put(extra,'000001.SZ',10);
    expect(()=>researchBooks(dir)(day,wanted)).toThrow('证券不符');
    put(dir,symbol,10);
    expect(researchBooks(dir)(day,wanted)[0]?.quotes[0]?.price).toBe(10);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('looks up old volume bars and carries a sell cooldown through the transition',async()=>{
  const {signalBarCode}=await import('../src/strategies/security-transition.js');
  const {controls}=await import('../src/strategies/fund-limits.js');
  expect(signalBarCode('302132.SZ','2025-02-14')).toBe('300114.SZ');
  expect(signalBarCode('302132.SZ','2025-02-17')).toBe('302132.SZ');
  const policy={cooldownSessions:1} as Parameters<typeof controls>[0];
  const history=[{date:'2025-02-14',trades:[{code:'300114.SZ',side:'卖出',shares:100}]}] as unknown as Parameters<typeof controls>[3];
  expect(controls(policy,['2025-02-14','2025-02-17'],'2025-02-17',history)?.blocked).toEqual(['302132.SZ']);
});

it('keeps the server sample separate and never exposes depth before receipt',()=>{
 const dir=mkdtempSync(join(tmpdir(),'received-')),day='2026-12-25',code='605507.SH';
 const folder=join(dir,'server-capture');
 const q={price:15.70,prev_close:15.71,limit_up:17.28,limit_down:14.14,volume_lots:69,
  order_book:{bids:[{price:15.68,shares:5800}],asks:[{price:15.7,shares:600}]},
  quote_time:day+'T09:30:03+08:00',received_at:day+'T09:30:04.769131+08:00'};
 const wanted=new Set([code]);
 mkdirSync(folder);
 const write=(patch:object={})=>{
  const b=gzipSync(JSON.stringify({slot:day+'T09:30:00+08:00',source:'qt.gtimg.cn',quality:{valid:1},quotes:{[code]:{...q,...patch}}}));
  writeFileSync(join(folder,day+'.json.gz'),b);
  writeFileSync(join(folder,'index.json'),JSON.stringify({[day]:{rows:1,sha256:createHash('sha256').update(b).digest('hex')}}));
 };
 try{
  write();
  const read=researchBooks(dir);
  const frames=read(day,wanted);
  expect(frames).toHaveLength(1);
  expect(frames[0]?.at).toBe('2026-12-25T01:30:04.770Z');
  expect(frames[0]?.source).not.toBe(originalOpeningSource);
  expect(frames[0]?.quotes[0]).toMatchObject({code,volume_shares:6900,quote_time:q.quote_time});
  expect(read(day,new Set(['000001.SZ']))).toEqual([]);
  expect(read('2026-12-24',wanted)).toEqual([]);
  for(const patch of [{received_at:day+'T09:30:02.999999+08:00'},{received_at:day+'T09:31:00+08:00'},
    {volume_lots:0},{limit_up:null},{limit_down:15.69},{order_book:null},
    {quote_time:day+'T09:30:04.769132+08:00'}]){
   write(patch);
   expect(researchBooks(dir)(day,wanted)).toEqual([]);
  }
  expect(()=>read(day,wanted)).toThrow('摘要不符');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('blocks future data before exclusion, rejects missing dates and binds every artifact to the delivery purpose',async()=>{
 const {dir,...input}=sample();
 const hash='b'.repeat(64);
 const options={...input,plan:async()=>[],opening:()=>undefined,verifiedOpeningRisk:()=>hash,
   load:async(day:string)=>{
     const base=await input.load(day);
     const coverage={...base.coverage,originalCoverage:{valid:1,expected:1},unavailable:{},
       researchOnly:true,researchAsOf:day+'T15:59:59Z',openingRiskSha256:hash};
     return {origin:'reconstructed' as const,board:{...base,coverage,stocks:[]}};
   }};
 try{
   const research=await simulateCreation(dir,'x',3,{...options,phase:'research'});
   expect(research.allowed,research.reason).toBe(true);
   expect(()=>verifiedCreation(dir,'x',research,input.through,'delivery')).toThrow('用途');
   const candidate=await simulateCreation(dir,'x',3,{...options,phase:'candidate'});
   expect(()=>verifiedCreation(dir,'x',candidate,input.through,'delivery')).toThrow('用途');
   const trial=await simulateCreation(dir,'x',3,{...options,phase:'delivery'});
   expect(verifiedCreation(dir,'x',trial,input.through,'delivery').historicalClose.length).toBe(dates.length);
   expect(()=>verifiedCreation(dir,'x',{...trial,equity:2e6},input.through,'delivery')).toThrow('汇总');
   const root=join(dir,trial.id);
   writeFileSync(join(root,dates[1]+'.json.gz'),'rewritten');
   expect(()=>verifiedCreation(dir,'x',trial,input.through,'delivery')).toThrow('证据已改变');
   rmSync(join(root,dates[1]+'.json.gz'));
   expect(()=>verifiedCreation(dir,'x',trial,input.through,'delivery')).toThrow();
   writeFileSync(join(root,'report.json'),'{}');
   expect(()=>verifiedCreation(dir,'x',trial,input.through,'delivery')).toThrow('report.json');
   await expect(simulateCreation(dir,'lookahead',3,{...options,phase:'delivery',load:async day=>{
     const {board,origin}=await options.load(day);
     const stock=(await input.load(day)).stocks[0]!;
     return {board:{...board,stocks:[{...stock,price:0,evidence:{knownAt:'2027-01-01T17:00:00+08:00'}}]},origin};
   }})).rejects.toThrow('尚不可用');
   await expect(simulateCreation(dir,'after-cutoff',3,{...options,phase:'delivery',load:async day=>{
     const {board,origin}=await options.load(day);
     const stock=(await input.load(day)).stocks[0]!;
     return {board:{...board,coverage:{...board.coverage,researchAsOf:day+'T16:00:00+08:00'},
       stocks:[{...stock,evidence:{knownAt:day+'T16:00:01+08:00'}}]},origin};
   }})).rejects.toThrow('尚不可用');
   const interrupted=await simulateCreation(dir,'gap',3,{...options,phase:'delivery',
     load:day=>day===dates[1]?Promise.resolve(undefined):options.load(day)});
   expect(interrupted.allowed).toBe(false);
   expect(()=>verifiedCreation(dir,'gap',interrupted,input.through,'delivery')).toThrow();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
