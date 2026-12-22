import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import type { WaveDay, WaveStock } from '../src/api/protocol.js';
import { fundRuleVersions, type HistoricalOpeningBoard, type OpeningBoard, type Planner, WaveFund } from '../src/strategies/fund.js';
import { compositeStrategy } from '../src/strategies/composite-strategy.js';
import { fixtureBook } from './fund-fixtures.js';
import { exitReason } from '../src/strategies/operating-rules.js';
import { captureEarningsOpeningEvidence, readEarningsOpeningEvidence } from '../src/strategies/strategy-evidence.js';
import { fundCatalog } from '../src/strategies/catalog.js';
import { fundHistoryCases, replayInstallHistoryCases, verifyFundHistoryCases, type FundHistoryCases } from '../src/strategies/fund-history-cases.js';
import { repoRoot } from './support.js';

const friday='2026-12-04', monday='2026-12-07', tuesday='2026-12-08';
const calendar=[friday,monday,tuesday];
const code='600519.SH';
const decision=(date:string,time:string)=>new Date(date+'T'+time+':00+08:00');
const event=(code:string,publishedAt:string):WaveStock=>({
  code,name:code,round:1,events:['观察','可买入'],price:10,change:0,gap:0,volumeRatio:1,
  evidence:{announcementId:'filing-'+code,publishedAt,firstKnownAt:publishedAt,reportPeriod:'2026-09-30',sue:2.4,announcementRank:.1},
});
const day=(date:string,at:Date,stocks:WaveStock[]=[]):WaveDay=>({
  date,generated:at.toISOString(),version:'earnings-v1',coverage:{valid:4000,expected:4000,status:'complete'},
  stocks,picks:stocks.map(item=>item.code),
});

it('allows a closing exit case to reference a same-day filing entry before the opening',()=>{
  const at=decision(monday,'08:30').toISOString();
  const exit={kind:'exit',date:monday,code,heldFromSignal:monday};
  const parse=(extra:object)=>fundHistoryCases.safeParse({format:1,scenarios:[
    {kind:'entry',date:monday,openingAsOf:at,code},
    {kind:'skip',date:friday,code},
    {...exit,...extra},
    {kind:'missing',date:monday,code:'600036.SH'},
  ]});
  expect(parse({heldFromOpeningAsOf:at}).success).toBe(true);
  expect(parse({}).success).toBe(false);
  expect(parse({heldFromOpeningAsOf:at,openingAsOf:decision(monday,'08:40').toISOString()}).success).toBe(false);
});

it('checks opening-case publication cutoffs and ties a correction to the actual entry report',async()=>{
  const strategy=fundCatalog(repoRoot).find(row=>row.id==='earnings')!;
  const entryAt=decision(monday,'08:30').toISOString(),before=decision(monday,'08:25').toISOString();
  const correctionAt=decision(tuesday,'08:40').toISOString();
  const cases:FundHistoryCases={format:1,scenarios:[
    {kind:'entry',date:monday,openingAsOf:entryAt,code},
    {kind:'skip',date:monday,openingAsOf:before,code},
    {kind:'exit',date:tuesday,openingAsOf:correctionAt,code,heldFromSignal:monday,heldFromOpeningAsOf:entryAt},
    {kind:'missing',date:tuesday,openingAsOf:correctionAt,code:'600036.SH'},
  ]};
  const original=event(code,entryAt);
  const observed=[...new Set(cases.scenarios.map(row=>row.openingAsOf))];
  const calls:string[]=[];
  function loadCase(period:string){return async (session:string,codes:readonly string[],asOf?:string)=>{
    calls.push(asOf!);
    if(session===monday)return day(friday,new Date(asOf!),[asOf===before?{...original,events:[],evidence:{reportPeriod:'2026-09-30'}}:original]);
    expect(codes).toEqual([code,'600036.SH']);
    const changed={...original,events:['策略退出'],evidence:{earningsCorrections:{
      [period]:{id:'correction-id',publishedAt:correctionAt,sue:-.5}}}};
    const missing={...event('600036.SH',correctionAt),events:[],entryChecks:[
      {stage:'买入' as const,label:'EPS 资料待补',passed:null,actual:null,threshold:0}]};
    return day(monday,new Date(asOf!),[changed,missing]);
  };}
  const recreate=(_signal:unknown,stock:WaveStock)=>({age:0,matchedAt:decision(monday,'09:30').toISOString(),
    openingHash:'e'.repeat(64),position:{code:stock.code,name:stock.name,shares:100,cost:1005,close:10,
      factor:1,bought:monday,entry:stock.evidence,entryPrice:10,trend:'新建仓'}});
  const result=await verifyFundHistoryCases(strategy,cases,loadCase('2026-09-30'),recreate);
  expect(calls).toEqual(observed);
  expect(result.map(row=>row.passed)).toEqual([true,true,true,true]);
  expect(result[0]).toMatchObject({referenceDate:friday,generated:entryAt,source:'local-point-in-time-opening-scan'});
  expect(result[2]?.positionExit?.reason).toMatch(/入场财报已更正/);
  await expect(verifyFundHistoryCases(strategy,cases,loadCase('2026-06-30'),recreate)).rejects.toThrow('未触发退出');
  const normal=loadCase('2026-09-30');
  await expect(verifyFundHistoryCases(strategy,cases,async (session,codes,asOf)=>{
    const snapshot=structuredClone(await normal(session,codes,asOf));
    if(asOf===entryAt)snapshot.stocks[0]!.evidence={...snapshot.stocks[0]!.evidence,membershipResearchOnly:true};
    return snapshot;
  },recreate)).rejects.toThrow('研究补采');
  await expect(verifyFundHistoryCases(strategy,cases,async (session,codes,asOf)=>{
    const board=await normal(session,codes,asOf);
    return {...board,coverage:{status:'complete',expected:100,valid:94}};
  },recreate)).rejects.toThrow('入场');
  await expect(verifyFundHistoryCases(strategy,cases,async (session,codes,asOf)=>{
    const board=await normal(session,codes,asOf);
    return asOf===entryAt?{...board,coverage:{...board.coverage,componentIssues:['行业归档待核']}}:board;
  },recreate)).rejects.toThrow('行业归档待核');
  await expect(replayInstallHistoryCases({strategy,cases,repoRoot,daily:'unused',calendar,now:new Date(before),
    closedDates:[friday],loadWave:async()=>undefined})).rejects.toThrow('已经过的有效盘前时点');
});
function fixture(config?:ConstructorParameters<typeof WaveFund>[5],strategy='earnings'){
  const root=mkdtempSync(join(tmpdir(),'chives-earnings-'));
  mkdirSync(join(root,'data'));
  const path=join(root,'daily.sqlite');
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
  for(const date of calendar) for(const symbol of [code,'600036.SH','600000.SH'])
    db.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run(symbol,date);
  db.close();
  const openAccount=()=>new WaveFund('',join(root,'data'),'earnings_fund',strategy,false,config);
  let fund=openAccount();
  fund.change('clone',decision(friday,'09:00'));
  return {get fund(){return fund;},restart(rules=config){config=rules;fund=openAccount();},
    close(){rmSync(root,{recursive:true,force:true});},
    async tick(at:Date,opening:OpeningBoard|undefined,plan:Planner,stocks:WaveStock[]=[],historical?:HistoricalOpeningBoard,
      componentIssues?:string[]){
      const version=fundRuleVersions(strategy,config).boardVersion;
      await fund.tick(()=>at,calendar,async d=>{
        const board=day(d,at,stocks);
        return {...board,version:version??'earnings-v1',coverage:{...board.coverage,...(componentIssues?{componentIssues}:{})}};
      },path,async codes=>codes.map(code=>({
        code,price:10,prev_close:10,quote_time:at.toISOString(),limit_up:11,limit_down:9,volume_shares:3000000,order_book:fixtureBook(10),
      })),plan,()=>true,undefined,undefined,opening,undefined,undefined,historical);
    },
  };
}

it('merges a filing composite with close orders, reserves cash and matches corrections to the entry period',async()=>{
  const composite=compositeStrategy.parse({version:'v2',components:[
    {id:'filing',label:'公告',weight:60,cadence:'financial',source:{executor:'earnings',version:'v1',
      parameters:{minimumSue:2,maximumAnnouncementRank:.1}}},
    {id:'price',label:'价格',weight:40,cadence:'daily',rule:{version:'v1',metrics:{close:{kind:'close'}},
      observe:[{left:'close',op:'gt',right:0}],buy:[{left:'close',op:'gt',right:8}],
      sell:[{left:'close',op:'lt',right:6}],rank:{metric:'close',order:'descending'}}},
  ],buy:{mode:'any'},sell:{mode:'any'},veto:[]});
  const keep=code,cancel='600000.SH',fresh='600036.SH';
  const f=fixture({composite,cadence:'daily'},'combo_fund');
  const calls:{phase:string;cash:number;codes:string[]}[]=[];
  const plan:Planner=async (input,{phase})=>{
    calls.push({phase,cash:input.cash,codes:input.candidates.map(candidate=>candidate.code)});
    return input.candidates.map(candidate=>({code:candidate.code,budget:phase==='close'?200000:150000,reason:'按剩余现金分配'}));
  };
  const open=(at:Date,stocks:WaveStock[]):OpeningBoard=>async ref=>({...day(ref,at,stocks),version:'combo_fund-v2'});
  const componentIssue='公告子规则输入待核';
  const partial=(at:Date,stocks:WaveStock[]):OpeningBoard=>async (...args)=>{
    const board=(await open(at,stocks)(...args))!;
    return {...board,coverage:{...board.coverage,componentIssues:[componentIssue]}};
  };
  const entry=(symbol:string,stamp:string,filing:boolean)=>{
    const stock=event(symbol,stamp);
    return {...stock,evidence:{...stock.evidence,mechanicalMetrics:{composite_filing_buy:Number(filing),composite_exit_without_filing:0}}};
  };
  const exit=(symbol:string,independent:boolean,period='2026-09-30'):WaveStock=>({
    ...entry(symbol,monday+'T08:30:00+08:00',false),events:['策略退出'],evidence:{
      ...(independent?{}:{earningsCorrections:{[period]:{id:'correction',publishedAt:tuesday+'T08:30:00+08:00',sue:-1}}}),
      mechanicalMetrics:{composite_exit_without_filing:Number(independent)},
    },
  });
  try{
    const close=decision(friday,'15:20');
    const closeStocks=[entry(keep,friday+'T10:00:00+08:00',false),entry(cancel,friday+'T10:00:00+08:00',false)];
    await f.tick(close,async()=>undefined,plan,closeStocks);
    expect(f.fund.report().last?.pending.map(o=>o.code)).toEqual([keep,cancel]);
    const preopen=decision(monday,'09:02');
    await f.tick(preopen,open(preopen,[...closeStocks.slice(0,1),exit(cancel,true),entry(fresh,monday+'T08:50:00+08:00',true)]),plan);
    expect(f.fund.report().last?.pending.map(o=>o.code)).toEqual([keep,fresh]);
    expect(calls).toEqual([{phase:'close',cash:1000000,codes:[keep,cancel]},{phase:'opening',cash:800000,codes:[fresh]}]);
    const gapAt=decision(monday,'09:04');
    await f.tick(gapAt,partial(gapAt,[entry(cancel,monday+'T09:03:00+08:00',true)]),plan);
    expect(f.fund.report().last?.pending.map(o=>o.code)).toEqual([keep,fresh]);
    expect(f.fund.report().check).toMatchObject({phase:'子规则资料待核',reason:componentIssue});
    expect(calls).toHaveLength(2);
    f.restart();
    await f.tick(decision(monday,'09:30'),async()=>undefined,plan);
    expect(f.fund.report().trades.map(t=>t.code).sort()).toEqual([keep,fresh].sort());
    await f.tick(decision(monday,'15:30'),async()=>undefined,plan,[entry(cancel,monday+'T09:03:00+08:00',true)],undefined,[componentIssue]);
    expect(f.fund.report().last?.pending).toEqual([]);
    expect(f.fund.report().last?.omissions).toMatchObject([
      {code:cancel,reason:'盘前撤销买入 · 策略退出条件成立'},{code:cancel,reason:componentIssue},
    ]);
    const next=decision(tuesday,'09:02');
    await f.tick(next,open(next,[exit(keep,false),exit(fresh,false,'2026-06-30')]),plan);
    expect(f.fund.report().last?.pending).toEqual([]);
    await f.tick(next,partial(next,[exit(keep,false),exit(fresh,false),entry(cancel,tuesday+'T08:50:00+08:00',true)]),plan);
    expect(f.fund.report().last?.pending).toMatchObject([{code:fresh,side:'卖出'}]);
    const later=decision(tuesday,'09:05');
    await f.tick(later,partial(later,[]),plan);
    expect(f.fund.report().last?.pending).toMatchObject([{code:fresh,side:'卖出'}]);
    expect(calls).toHaveLength(2);
    f.restart();
    await f.tick(decision(tuesday,'09:30'),async()=>undefined,plan);
    expect(f.fund.report().trades.find(t=>t.side==='卖出')).toMatchObject({code:fresh,price:10});
    expect(f.fund.report().last?.positions.map(position=>position.code)).toEqual([keep]);
  }finally{f.close();}
});

it.each([true,false])('honors prior opening orders and corrects old positions across a rule switch and restart (current filing: %s)',async filingStillEnabled=>{
  const listing=fundCatalog(repoRoot).find(row=>row.id==='earnings')!;
  const id='combo_retired_fund';
  const composite=compositeStrategy.parse({version:'v1',components:[
    {id:'filing',label:'公告',weight:60,cadence:'financial',source:{executor:'earnings',version:'v1',
      parameters:{minimumSue:2,maximumAnnouncementRank:.1}}},
    {id:'price',label:'价格',weight:40,cadence:'daily',rule:{version:'v1',metrics:{close:{kind:'close'}},
      observe:[{left:'close',op:'gt',right:0}],buy:[{left:'close',op:'gt',right:8}],
      sell:[{left:'close',op:'lt',right:6}],rank:{metric:'close',order:'descending'}}},
  ],buy:{mode:'any'},sell:{mode:'any'},veto:[]});
  const previous={...listing,id,botId:'earnings_fund',cadence:'daily' as const,composite};
  const next={...previous,composite:compositeStrategy.parse({...composite,version:'v2',components:filingStillEnabled
    ?composite.components:[...composite.components.slice(1),{...composite.components[1],id:'second',label:'另一价格规则',weight:60}]})};
  const f=fixture(previous,id);
  const pending='600000.SH';
  const plan:Planner=async input=>input.candidates.map(row=>({code:row.code,budget:20000,reason:'按信号准备成交'}));
  const opening=(at:Date,period:string,version:string):WaveDay=>({...day(monday,at,[{
    ...event(code,at.toISOString()),events:['策略退出'],evidence:{
      mechanicalMetrics:{composite_exit_without_filing:0},
      earningsCorrections:{[period]:{id:'correction',publishedAt:at.toISOString(),sue:-1}},
    },
  }]),version});
  try{
    await f.tick(decision(friday,'15:10'),undefined,plan);
    const before=decision(monday,'09:01');
    const buy=event(code,before.toISOString());
    buy.evidence={...buy.evidence,mechanicalMetrics:{composite_filing_buy:1}};
    await f.tick(before,async ref=>({...day(ref,before,[buy]),version:id+'-v1'}),plan);
    await f.tick(decision(monday,'09:30'),undefined,plan);
    await f.tick(decision(monday,'15:10'),undefined,plan,[event(pending,before.toISOString())]);
    const original=f.fund.report();
    expect(original.last?.positions.map(row=>row.code)).toEqual([code]);
    expect(original.last?.pending.map(row=>row.code)).toEqual([pending]);
    f.fund.activateRules(previous,next,tuesday,calendar,'d'.repeat(64),decision(tuesday,'08:30'));
    expect(f.fund.report().last).toEqual(original.last);
    f.restart(next);
    const preopen=decision(tuesday,'09:03');
    const current:OpeningBoard|undefined=filingStillEnabled?async()=>({...opening(preopen,'2026-09-30',id+'-v2'),
      stocks:[{...event(pending,preopen.toISOString()),events:['策略退出']}] }):undefined;
    let period='2026-06-30';
    let historicalAvailable=true;
    const historic:HistoricalOpeningBoard=async (config,ref,target)=>{
      expect(config).toEqual(previous);
      expect([ref,target]).toEqual([monday,tuesday]);
      return historicalAvailable?opening(preopen,period,id+'-v1'):undefined;
    };
    await f.tick(preopen,current,plan,[],historic);
    expect(f.fund.report().last?.pending.map(row=>row.code)).toEqual([pending]);
    period='2026-09-30';
    await f.tick(preopen,current,plan,[],historic);
    expect(f.fund.report().last?.pending).toMatchObject([{code:pending,side:'买入'},
      {code,side:'卖出',ruleVersion:original.version,ruleSnapshot:expect.stringMatching(/^[a-f0-9]{64}$/)}]);
    const confirmed=f.fund.report().last?.pending;
    historicalAvailable=false;
    await f.tick(decision(tuesday,'09:05'),current,plan,[],historic);
    expect(f.fund.report().last?.pending).toEqual(confirmed);
    f.restart(next);
    await f.tick(decision(tuesday,'09:30'),undefined,plan);
    await f.tick(decision(tuesday,'09:31'),undefined,plan);
    expect(f.fund.report().trades.filter(row=>row.price===10)).toMatchObject([
      {code:pending,side:'买入'},{code,side:'卖出',ruleVersion:original.version}, {code,side:'买入'},
    ]);
  }finally{f.close();}
});

it('isolates versioned filing snapshots and refuses to archive one variant under another key',()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-earnings-variants-'));
  const ready=decision(monday,'09:10');
  const stock=event(code,'2026-12-07T08:15:22+08:00');
  const original=day(friday,ready,[stock]);
  const variant={...day(friday,ready),version:'earnings_strict_fund-v1'};
  try{
    expect(captureEarningsOpeningEvidence(root,friday,monday,ready,original)).toBe(true);
    expect(captureEarningsOpeningEvidence(root,friday,monday,ready,original,undefined,'earnings_strict_fund')).toBe(false);
    expect(captureEarningsOpeningEvidence(root,friday,monday,ready,variant,undefined,'earnings_strict_fund')).toBe(true);
    expect(readEarningsOpeningEvidence(root,friday,monday,ready)?.board.picks).toEqual([code]);
    expect(readEarningsOpeningEvidence(root,friday,monday,ready,undefined,'earnings_strict_fund')?.board.picks).toEqual([]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('plans a weekend filing for the next exchange session and executes once after restart',async()=>{
  const f=fixture();
  const visited:string[]=[];
  const allocations:string[][]=[];
  const plan:Planner=async input=>{
    allocations.push(input.candidates.map(candidate=>candidate.code));
    return input.candidates.map(candidate=>({code:candidate.code,budget:20000,reason:'经机械验证后安排仓位'}));
  };
  const fridayClose=decision(friday,'15:10');
  const saturdayEvening=decision('2026-12-05','18:10');
  const mondayMorning=decision(monday,'09:03');
  const first=event(code,'2026-12-05T17:23:04+08:00');
  const second=event('600036.SH','2026-12-07T08:15:22+08:00');
  const old=event('600000.SH','2026-12-04T08:00:00+08:00');
  const loader=(at:Date,stocks:WaveStock[]):OpeningBoard=>async(ref,session)=>{
    visited.push(ref+'→'+session);
    return day(ref,at,stocks);
  };
  try{
    await f.tick(fridayClose,loader(fridayClose,[]),plan);
    expect(f.fund.report().last?.pending).toEqual([]);
    const reconstructed=day(friday,saturdayEvening,[first,old]);
    reconstructed.coverage.researchOnly=true;
    await f.tick(saturdayEvening,async()=>reconstructed,plan);
    expect(f.fund.report().last?.pending).toEqual([]);
    expect(allocations).toEqual([]);
    await f.tick(saturdayEvening,loader(saturdayEvening,[first,old]),plan);
    expect(f.fund.report().plannedOpening?.date).toBe(monday);
    expect(f.fund.report().last?.pending.map(order=>order.code)).toEqual([code]);
    f.restart();
    await f.tick(mondayMorning,loader(mondayMorning,[first,second,old]),plan);
    expect(f.fund.report().last?.pending.map(order=>order.code)).toEqual([code,'600036.SH']);
    f.restart();
    await f.tick(decision(monday,'09:20'),loader(mondayMorning,[first,second,old]),plan);
    expect(allocations).toEqual([[code],[code,'600036.SH']]);
    expect(visited.every(pair=>pair===friday+'→'+monday)).toBe(true);
    await f.tick(decision(monday,'09:30'),async()=>{throw Error('开盘后不再调用盘前扫描');},plan);
    expect(f.fund.report().trades).toHaveLength(2);
    expect(f.fund.report().trades.every(item=>item.price===10&&item.signal===friday)).toBe(true);
    expect(f.fund.report().last?.openingEvidence?.date).toBe(monday);
    f.restart();
    await f.tick(decision(monday,'09:31'),async()=>undefined,plan);
    expect(f.fund.report().trades).toHaveLength(2);
    const mondayClose=decision(monday,'15:30');
    const late=event('600000.SH','2026-12-07T09:28:01+08:00');
    await f.tick(mondayClose,async(ref,session,after)=>{
      expect([ref,session,after]).toEqual([monday,tuesday,mondayMorning.toISOString()]);
      return day(ref,mondayClose,[late]);
    },plan);
    expect(f.fund.report().last?.pending.map(order=>order.code)).toEqual(['600000.SH']);
    expect(f.fund.report().plannedOpening?.date).toBe(tuesday);
  }finally{f.close();}
});

it('expires a prepared buy when the device misses its opening',async()=>{
  const f=fixture();
  const plan:Planner=async input=>input.candidates.map(candidate=>({code:candidate.code,budget:20000,reason:'测试开盘窗口'}));
  const evening=decision(friday,'20:00');
  try{
    await f.tick(evening,async ref=>day(ref,evening,[event(code,'2026-12-04T19:00:10+08:00')]),plan);
    expect(f.fund.report().last?.pending).toHaveLength(1);
    await f.tick(decision(monday,'09:35'),async()=>undefined,plan);
    expect(f.fund.report().trades).toMatchObject([{price:null,status:'错过交易窗口'}]);
    expect(f.fund.report().last?.positions).toEqual([]);
    expect(f.fund.report().plannedOpening).toBeUndefined();
  }finally{f.close();}
});

it('links a correction to the entry quarter even after a newer quarter is displayed',()=>{
  const filing=event(code,'2026-12-07T08:25:00+08:00');
  const stock={...filing,events:['策略退出'],evidence:{...filing.evidence,reportPeriod:'2026-12-31',
    earningsCorrections:{'2026-09-30':{id:'correction',sue:-1,publishedAt:'2026-12-07T08:26:00+08:00'}}}};
  const position={code,bought:friday,cost:30000,shares:3000,entry:filing.evidence!};
  expect(exitReason('earnings',stock,position,2)).toBe('入场财报已更正，盈利惊喜转负');
  expect(exitReason('earnings',stock,{...position,entry:{reportPeriod:'2026-06-30'}},2)).toBeUndefined();
  expect(exitReason('earnings',undefined,position,40)).toBe('达到策略持仓期限');
});
