import { mkdtempSync, rmSync,writeFileSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { CompanyActionStore, accountEquity, applyCashActions, blockUnverifiedActions, exclusionReference, type CashAction, type CompanyAction, type ActionReviewHold } from '../src/strategies/company-actions.js';
import { WaveFund, auditFundOpenings, auditFundSession, execute, type FundDay, type Tick } from '../src/strategies/fund.js';
import { fixtureBook } from './fund-fixtures.js';
import type { WaveDay } from '../src/api/protocol.js';

const code='600519.SH';
const [planDate,recordDate,exDate,paymentDate]=['2026-06-24','2026-06-25','2026-06-26','2026-06-29'] as const;
const days=[planDate,recordDate,exDate,paymentDate];
const fixture:CashAction={
 id:code+'@'+exDate,code,type:'cash-dividend',recordDate,exDate,paymentDate,cashPerShare:28.02423,
 knownAt:'2026-06-22T23:59:59+08:00',source:'https://static.cninfo.com.cn/finalpage/2026-06-22/1225379934.PDF',
 revision:'a'.repeat(64),
};
const correction:ActionReviewHold={code,exDate,filingDate:exDate,knownAt:exDate+'T08:45:00+08:00',
  revision:'b'.repeat(64),reason:'更正、补充或撤销公告待复核'};

it('passes dated correction and term conflicts to the matching inputs without leaking future evidence',()=>{
 const dir=mkdtempSync(join(tmpdir(),'action-review-hold-'));
 try{
  const store=new CompanyActionStore(dir);
  const put=(date:string,value:object)=>writeFileSync(join(dir,date+'.json'),JSON.stringify({version:1,actions:[],...value}));
  put('2026-06-22',{actions:[fixture]});
  put(exDate,{reviewHolds:[correction,{
    ...correction,code:'600000.SH',exDate:paymentDate,revision:'c'.repeat(64),
  }]});
  expect(store.assess(exDate,new Date(exDate+'T08:44:59+08:00'),[code])).toEqual({actions:[fixture],issues:[]});
  expect(store.assess(exDate,new Date(exDate+'T09:31:00+08:00'),[code,'600000.SH'])).toMatchObject({actions:[],
    issues:[{code,exDate,knownAt:correction.knownAt,revisions:[correction.revision]}]});
  const reissued={...fixture,source:'https://static.cninfo.com.cn/finalpage/2026-06-27/1229999999.PDF',
    knownAt:'2026-06-27T18:00:00+08:00',revision:'d'.repeat(64)};
  put('2026-06-27',{actions:[reissued]});
  expect(store.assess(paymentDate,new Date(paymentDate+'T09:31:00+08:00'),[code])).toEqual({actions:[reissued],issues:[]});
  const competing={...reissued,cashPerShare:29,revision:'e'.repeat(64),knownAt:paymentDate+'T09:00:00+08:00'};
  put(paymentDate,{actions:[competing]});
  const review=store.assess(paymentDate,new Date(paymentDate+'T09:31:00+08:00'),[code]);
  expect(review.actions).toEqual([]);
  expect(review.issues).toEqual(expect.arrayContaining([expect.objectContaining({code,exDate,
    reason:'实施公告条款冲突',revisions:[fixture.revision,reissued.revision,competing.revision]})]));
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each([false,true])('preserves a blocked exit and independently matches the unrelated one (blocked quote present: %s)',async blockedQuote=>{
 const dir=mkdtempSync(join(tmpdir(),'action-opening-hold-'));
 const other='600000.SH';
 try{
  const daily=join(dir,'bars.sqlite'),db=new DatabaseSync(daily);
  db.exec('CREATE TABLE bars(code TEXT, date TEXT, close REAL, adj_factor REAL, volume INTEGER)');
  for(const date of days){
    db.prepare('INSERT INTO bars VALUES(?,?,?,?,?)').run(code,date,1500,1,100_000);
    db.prepare('INSERT INTO bars VALUES(?,?,?,?,?)').run(other,date,10,1,100_000);
  }
  db.close();
  writeFileSync(join(dir,'2026-06-22.json'),JSON.stringify({version:1,actions:[fixture]}));
  writeFileSync(join(dir,exDate+'.json'),JSON.stringify({version:1,actions:[],reviewHolds:[correction]}));
  const store=new CompanyActionStore(dir);
  let fund=new WaveFund('',dir,'test_fund','turtle',true);
  fund.change('clone',new Date(planDate+'T09:00:00+08:00'));
  const load=async (date:string):Promise<WaveDay>=>({date,version:'turtle-v1',generated:date,
    coverage:{expected:2,valid:2,status:'complete'},picks:[],stocks:[code,other].map(code=>({code,name:code,round:1,
      price:code===other?10:1500,change:null,gap:null,volumeRatio:null,
      events:date===planDate?['可买入']:date===recordDate?['策略退出']:[]}))});
  async function run(date:string,time:string){
    const at=new Date(date+'T'+time+':00+08:00');
    await fund.tick(()=>at,days,load,daily,async codes=>codes.filter(x=>x!==code||date===recordDate||blockedQuote).map(code=>{
      const price=code===other?10:1500;
      return {code,price,prev_close:price,limit_up:price*1.1,limit_down:price*.9,volume_shares:300_000,
        quote_time:at.toISOString(),order_book:fixtureBook(price)};
    }),async({candidates})=>candidates.map(row=>({code:row.code,budget:160000,reason:'验证公告隔离'})),undefined,undefined,
      (day,seen,codes)=>store.assess(day,seen,codes));
  }
  await run(planDate,'16:00');await run(recordDate,'09:31');await run(recordDate,'16:00');
  expect(fund.report().last?.pending).toHaveLength(2);
  await run(exDate,'09:31');
  const opened=fund.report().last!;
  expect(opened).toMatchObject({gaps:[code+' 公司行动公告待核'],equity:null,pending:[{code,side:'卖出'}],
    trades:[{code,status:'公司行动公告待核',evidenceGap:true},{code:other,status:expect.stringMatching(/^(部分|已)成交$/)}]});
  expect(opened.companyActionIssues).toMatchObject([{code,knownAt:correction.knownAt,revisions:[correction.revision]}]);
  expect(opened.receivables).toBeUndefined();
  const file=join(fund.directory,'account.json');
  fund=new WaveFund('',dir,'test_fund','turtle',true);
  const persisted=JSON.parse(readFileSync(file,'utf8')).state.live.openingMatch.input;
  expect(persisted.companyActionIssues).toEqual(opened.companyActionIssues);
  expect(auditFundOpenings(file,exDate)).toMatchObject({complete:true,receipts:[{orders:2,fills:1}]});
  await run(exDate,'16:00');
  expect(fund.report().last?.equity).toBeNull();
  expect(fund.report().last?.pending.some(order=>order.code===code)).toBe(true);
  expect(fund.report().reviews[0]?.lines).toContain(code+' · '+correction.reason+' · 公告日 '+exDate);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('values a distinct receivable, uses the ex-reference for exits, and credits the owner exactly once',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'cash-actions-fixture-'));
 try{
   const daily=join(dir,'bars.sqlite'),db=new DatabaseSync(daily);
   db.exec('CREATE TABLE bars(code TEXT, date TEXT, close REAL, adj_factor REAL, volume INTEGER)');
   for(const d of days) db.prepare('INSERT INTO bars VALUES(?,?,?,?,?)').run(code,d,d>=exDate?1472:1500,d>=exDate?1.02:1,100_000);
   db.close();
   const store=new CompanyActionStore(dir);
   const save=(date:string,actions:CashAction[])=>writeFileSync(join(dir,date+'.json'),JSON.stringify({version:1,actions}));
   save('2026-06-22',[fixture]);
   expect(store.forDate(exDate,new Date('2026-06-22T10:00:00+08:00'),[code])).toEqual([]);
   let fund = new WaveFund('',dir,'test_fund','turtle');
   fund.change('clone',new Date(planDate+'T08:49:00+08:00'));
   const load=async(date:string):Promise<WaveDay>=>({
     date,version:'turtle-v1',generated:date,coverage:{expected:1,valid:1,status:'complete'},picks:[],
     stocks:[{code,name:'测试标的',round:1,price:1500,change:null,gap:null,volumeRatio:null,
       events:date===planDate?['可买入']:date===recordDate?['策略退出']:[]}],
   });
   async function tick(date:string,time:string,price?:number,prior?:number){
     const at=new Date(date+'T'+time+':00+08:00');
     const quotes:Tick[]=price&&prior?[{code,price,prev_close:prior,limit_up:prior*1.1,limit_down:prior*.9,
       quote_time:at.toISOString(),volume_shares:300_000,order_book:fixtureBook(price)}]:[];
     await fund.tick(()=>at,days,load,daily,async()=>quotes,
       async ({candidates})=>candidates.map(row=>({code:row.code,budget:160000,reason:'验证分红流程'})),undefined,
       undefined,(date,time,codes)=>store.forDate(date,time,codes));
   }
   await tick(planDate,'16:00');
   await tick(recordDate,'09:31',1500,1500);
   await tick(recordDate,'16:00');
   await tick(exDate,'09:31',1472,1471.98);
   expect(fund.report().last?.trades[0]).toMatchObject({side:'卖出',price:1472,shares:100});
   await tick(exDate,'16:00');
   expect(fund.report().last?.positions).toEqual([]);
   expect(fund.report().last?.receivables?.[0]).toMatchObject({shares:100,amount:2802.42});
   expect(fund.report().last!.equity!-fund.report().last!.cash).toBeCloseTo(2802.42,2);
   fund=new WaveFund('',dir,'test_fund','turtle');
   await tick(paymentDate,'09:31');
   expect(fund.report().corporateActions.some(event=>event.stage==='paid')).toBe(false);
   await tick(paymentDate,'16:00');
   expect(fund.report().last?.receivables).toEqual([]);
   await tick(paymentDate,'17:00');
   expect(fund.report().corporateActions.filter(event=>event.stage==='paid')).toHaveLength(1);
   expect(fund.report().last?.equity).toBe(fund.report().last?.cash);
   const file=join(fund.directory,'account.json');
   expect(auditFundSession(file,paymentDate,()=>null)).toMatchObject({
     complete:true,accounting:{previousMatches:true,cash:{dividends:2802.42,netTrades:0,matched:true},
       holdings:{matched:true,discrepancies:[]}},
   });
 }finally {rmSync(dir,{recursive:true,force:true});}
});

const allocation:CompanyAction={
  id:'001309.SZ@2026-10-13',code:'001309.SZ',type:'stock-distribution',recordDate:'2026-10-12',
  exDate:'2026-10-13',listingDate:'2026-10-13',paymentDate:'2026-10-13',
  stockPerShare:.4,cashPerShare:1.5,knownAt:'2026-09-29T23:59:59+08:00',
  source:'https://static.cninfo.com.cn/finalpage/2026-09-29/1225585295.PDF',
  revision:'d830099d394f2615a67e5366d119ec030bd829ee4821b8454b982162aff3d87d',
};
const allocationDay=(date:string,shares:number):FundDay=>({
  date,generated:'',cash:10_000,equity:null,pending:[],positions:[{
    code:'001309.SZ',name:'德明利',shares,cost:33_253,close:321.43,factor:.70871634,bought:'2026-10-12',trend:'',
  }],trades:[],omissions:[],gaps:[],evidence:[],review:[],snapshot:'',previous:'',
});
it('holds a confirmed entitlement for reconciliation when verified terms subsequently change',()=>{
 const registered=allocationDay(allocation.recordDate,100);
 const ex=allocationDay(allocation.exDate,100);
 applyCashActions(ex,[registered],[allocation],false);
 expect(ex.receivables).toMatchObject([{amount:150}]);
 const payment:FundDay={...allocationDay(allocation.paymentDate,140),positions:structuredClone(ex.positions),
   receivables:structuredClone(ex.receivables!)};
 const changed={...allocation,cashPerShare:2,revision:'f'.repeat(64)};
 const allowed=blockUnverifiedActions(payment,[registered,ex],{actions:[changed],issues:[]});
 expect(allowed).toEqual([]);
 applyCashActions(payment,[registered,ex],allowed,true);
 expect(payment).toMatchObject({cash:10_000,receivables:[{amount:150}],gaps:[allocation.code+' 公司行动公告待核'],
   companyActionIssues:[{revisions:[allocation.revision,changed.revision]}]});
 expect(ex.positions[0]?.shares).toBe(140);
 expect(ex.corporateActions?.map(row=>row.stage)).toEqual(['confirmed','shares-credited']);
});
it('credits verified whole stock and cash entitlements independently on their effective date',()=>{
  const history=[allocationDay(allocation.recordDate,100)];
  const day=allocationDay(allocation.exDate,100);
  expect(exclusionReference(321.43,[allocation],allocation.code,allocation.exDate)).toBe(228.52);
  applyCashActions(day,history,[allocation],false);
  expect(day.positions[0]).toMatchObject({shares:140,cost:33_253});
  expect(day.receivables?.[0]).toMatchObject({shares:100,amount:150});
  expect(day.cash).toBe(10_000);
  day.positions[0]!.close=233.78;
  const equity=accountEquity(day);
  applyCashActions(day,history,[allocation],true);
  applyCashActions(day,history,[allocation],true);
  expect(day.positions[0]!.shares).toBe(140);
  expect(day.cash).toBe(10_150);
  expect(day.receivables).toEqual([]);
  expect(accountEquity(day)).toBe(equity);
  expect(day.corporateActions?.map(event=>event.stage)).toEqual(['confirmed','shares-credited','paid']);
});

it('matches a diluted ex-price while crediting the full holder entitlements',()=>{
  const action={...allocation,cashPerShare:.2,stockPerShare:.3,cashForReference:.1965,stockForReference:.2948};
  const history=[allocationDay(action.recordDate,100)];
  const day=allocationDay(action.exDate,100);
  expect(exclusionReference(30.33,[action],action.code,action.exDate)).toBe(23.27);
  applyCashActions(day,history,[action],true);
  expect(day.positions[0]).toMatchObject({shares:130,cost:33_253});
  expect(day.cash).toBe(10_020);
  expect(day.corporateActions?.map(event=>event.stage)).toEqual(['confirmed','shares-credited','paid']);
  const conflicting={...action,stockForReference:.293,revision:'f'.repeat(64)};
  expect(blockUnverifiedActions(day,history,{actions:[conflicting],issues:[]})).toEqual([]);
  expect(day.companyActionIssues?.[0]?.revisions).toEqual([action.revision,conflicting.revision]);
});

it('reconciles the exchange rights reference without booking an exercise or changing the old shares',()=>{
  const code='600958.SH',recordDate='2022-04-20',exDate='2022-04-29';
  const reference:CompanyAction={type:'rights-reference',id:code+'@'+exDate,code,recordDate,exDate,
    knownAt:'2022-04-29T08:30:00+08:00',revision:'f'.repeat(64),subscriptionPrice:8.46,offeredRatio:.28,
    source:'https://static.cninfo.com.cn/finalpage/2022-04-29/1213214263.PDF'};
  const history=allocationDay(recordDate,200);
  Object.assign(history.positions[0]!,{code,close:9.22,cost:1844,bought:recordDate});
  const day:FundDay={...allocationDay(exDate,200),positions:structuredClone(history.positions)};
  expect(exclusionReference(9.22,[reference],code,exDate)).toBe(9.05);
  expect(exclusionReference(9.22,[reference],code,'2022-05-05')).toBe(9.22);
  applyCashActions(day,[history],[reference],false);
  expect(day.positions[0]).toMatchObject({shares:200,cost:1844});
  expect(day.cash).toBe(10_000);
  expect(day.receivables).toBeUndefined();
  const order={code,name:'东方证券',side:'卖出' as const,signal:recordDate,reason:'隔离退出'};
  day.pending=[order];
  const quote:Tick={code,price:8.86,prev_close:9.05,limit_up:9.96,limit_down:8.15,volume_shares:10000,
    quote_time:exDate+'T09:31:00+08:00',order_book:fixtureBook(8.86)};
  const unmatched=structuredClone(day), at=new Date(quote.quote_time);
  execute(unmatched,recordDate,[{...quote,prev_close:9.07}],at,true,[reference]);
  expect(unmatched.trades[0]).toMatchObject({status:'除权或前收盘价待核'});
  execute(day,recordDate,[quote],at,true,[reference]);
  expect(day.trades[0]).toMatchObject({status:'已成交',shares:200,soldCost:1844});
  expect(day.positions).toEqual([]);
});

it('keeps a fractional entitlement pending while its cash distribution settles',()=>{
  const history=[allocationDay(allocation.recordDate,101)];
  const day=allocationDay(allocation.exDate,101);
  applyCashActions(day,history,[allocation],true);
  expect(day.positions[0]?.shares).toBe(101);
  expect(day.gaps).toEqual(['001309.SZ 送转股份或零碎股待核']);
  expect(day.cash).toBe(10_151.5);
  expect(day.corporateActions?.some(event=>event.stage==='shares-credited')).toBe(false);
});

it('includes unlisted stock in valuation, sells only available shares and releases the balance once',()=>{
 const listingDate='2026-10-14';
 const action:CompanyAction={...allocation,listingDate};
 const registered=allocationDay(action.recordDate,100);
 const ex=allocationDay(action.exDate,100);
 ex.pending.push({code:action.code,name:'德明利',side:'卖出',signal:action.recordDate,reason:'策略退出'});
 applyCashActions(ex,[registered],[action],false);
 expect(ex.positions[0]).toMatchObject({shares:140,lockedDistributions:[{shares:40}]});
 expect(ex.corporateActions?.map(event=>event.stage)).toEqual(['confirmed','shares-pending']);
 const quote=(date:string,price:number,prev_close:number):Tick=>({
  code:action.code,price,prev_close,limit_up:250,limit_down:210,volume_shares:10000,
  quote_time:date+'T09:34:00+08:00',order_book:fixtureBook(price),
 });
 const finish=()=>execute(ex,action.recordDate,[quote(action.exDate,230,228.52)],new Date(action.exDate+'T09:34:00+08:00'),true,[action]);
 finish();
 expect(ex.trades).toMatchObject([{status:'部分成交',shares:100,remainder:'剩余持仓待退出'}]);
 expect(ex.pending).toHaveLength(1);
 const position=ex.positions[0]!;
 expect(position.shares).toBe(40);
 position.close=232;
 expect(accountEquity(ex)-ex.cash).toBe(40*232+150);
 const next:FundDay={...allocationDay(listingDate,40),pending:structuredClone(ex.pending),positions:[structuredClone(position)]};
 applyCashActions(next,[registered,ex],[],false);
 expect(next.gaps).toEqual(['001309.SZ 送转股份上市日期待核']);
 expect(next.positions[0]?.lockedDistributions).toHaveLength(1);
 applyCashActions(next,[registered,ex],[action],false);
 applyCashActions(next,[registered,ex],[action],false);
 expect(next.gaps).toEqual([]);
 expect(next.positions[0]?.lockedDistributions).toBeUndefined();
 expect(next.corporateActions?.map(event=>event.stage)).toEqual(['shares-credited']);
 execute(next,action.exDate,[quote(listingDate,231,232)],new Date(listingDate+'T09:34:00+08:00'),true,[action]);
 expect(next.trades).toMatchObject([{status:'已成交',shares:40}]);
 expect(next.trades[0]!.soldCost!+ex.trades[0]!.soldCost!).toBe(33_253);
 expect(next.positions).toEqual([]);
});
