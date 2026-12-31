import {expect,it,vi} from 'vitest';
import {WaveFund,type FundDay} from '../src/strategies/fund.js';
import type {FundStrategy} from '../src/strategies/catalog.js';
import type {Projection} from '../src/strategies/selection-signals.js';
import {checkDaily,checkEvents,checkLive,eventKey} from '../src/strategies/workbench-health.js';
import {WorkbenchPreparation} from '../src/strategies/workbench-preparation.js';
import {workbenchRows} from '../src/strategies/market-selection.js';

const date='2026-01-09',today='2026-01-12';
const day={date,cash:490,equity:1000,receivables:[{amount:10}],gaps:[],omissions:[],
  positions:[{code:'A',shares:100,close:5,cost:400}],trades:[],pending:[],corporateActions:[]} as unknown as FundDay;
const pulse={initial:1000,last:{...day,receivable:10},fundNetAssetValue:1,series:[[date,1000]],trades:0} as unknown as ReturnType<WaveFund['workbenchOverview']>;
const projection={holding:[{code:'A',proof:{hits:0}}],plans:[],sell:[],research:[]} as unknown as Projection;
const ctx={days:[day]} as ReturnType<WaveFund['workbenchContext']>;
const report={last:{...day,evidence:[]},trades:[]} as unknown as ReturnType<WaveFund['workbenchSelection']>;
it('verifies valuation including receivables, positions, all buy checks and sell paths',()=>{
  expect(checkLive(day,pulse,1,projection)).toBe('');
  expect(checkLive(day,pulse,0.99,projection)).toContain('净值');
  expect(checkLive({...day,gaps:['A']},pulse,1,projection)).toContain('估值');
  expect(checkLive({...day,receivables:[]},pulse,1,projection)).toContain('分红');
  expect(checkLive({...day,positions:[{...day.positions[0]!,cost:1}]},pulse,1,projection)).toContain('持仓');
  const stale=structuredClone(projection);
  stale.plans=[{proof:{hits:1,total:1,checks:[{stage:'买入',passed:null}]}}] as unknown as Projection['plans'];
  expect(checkLive(day,pulse,1,stale)).toContain('买入');
  stale.plans=[];
  stale.holding[0]!.proof.hits=1;
  expect(checkLive(day,pulse,1,stale)).toContain('卖出');
  stale.sell=stale.holding;
  expect(checkLive(day,pulse,1,stale)).toBe('');
});
it('checks event history only on inventory, order or journal changes, not price ticks',()=>{
  const event=eventKey(day,pulse,report);
  expect(eventKey({...day,positions:[{...day.positions[0]!,close:8}]},pulse,report)).toBe(event);
  expect(eventKey({...day,positions:[]},pulse,report)).not.toBe(event);
  const other={...pulse,last:{...pulse.last!,pending:[{code:'B'}]}} as typeof pulse;
  expect(eventKey(day,other,report)).not.toBe(event);
  expect(checkEvents(ctx,pulse,report,{exits:0,trades:0})).toBe('');
  expect(checkEvents(ctx,other,report,{exits:0,trades:0})).toContain('委托');
  expect(checkEvents(ctx,pulse,report,{exits:1,trades:0})).toContain('已卖出');
  expect(checkEvents(ctx,pulse,report,{exits:0,trades:1})).toContain('调仓');
  expect(checkDaily(ctx,date,[],pulse,true)).toBe('');
  expect(checkDaily(ctx,today,[],pulse,true)).toContain('收盘');
  expect(checkDaily(ctx,date,[],pulse,false)).toContain('资料');
  expect(checkDaily(ctx,date,[{}] as ReturnType<WaveFund['workbenchDistributions']>,pulse,true)).toContain('权益');
});
it('keeps settlement date, counters and the original order basis when opening the trades tab',()=>{
  const order={code:'B',name:'B',signal:date,reason:'test',side:'买入',budget:12};
  const closed={...day,positions:[],snapshot:'verified',pending:[order],evidence:[{code:'B',events:['可买入']}]};
  const live={...day,date:today,trades:[{...order,price:1,shares:12}]};
  const a=Object.assign(Object.create(WaveFund.prototype),{state:{days:[closed],live},checkLedger:()=>{}}) as WaveFund;
  const read=()=>({date,stocks:[]});
  const before=workbenchRows(a.workbenchSelection(),read,new URLSearchParams('group=plans'));
  expect(a.workbenchSelection('summary').trades).toHaveLength(0);
  const full=a.workbenchSelection('trades');
  const after=workbenchRows(full,read,new URLSearchParams('group=trades'));
  expect(after.complete).toBe(true);
  expect(after.date).toBe(date);
  expect(after.counts).toEqual(before.counts);
  expect(after.rows[0]).toMatchObject({strategyBasis:{source:'settlement',snapshot:'verified'}});
  expect(full.last?.positions).toEqual(live.positions);
});
it('backs off partial daily coverage, reuses completed checks and notices new account revisions',async()=>{
  const at=(time:string)=>new Date(today+'T'+time+':00+08:00');
  let now=at('08:00'),revision=1,ready=false;
  const settled={...day,positions:[],cash:1000,receivables:[],evidence:[]};
  const overview=vi.fn(()=>({...pulse,last:{...settled,receivable:0}}));
  const history=vi.fn(()=>[]);
  const a={usageIdentity:()=>({id:'sample',version:'one'}),running:true,workbenchRevision:()=>revision,
    workbenchContext:()=>({days:[settled]}),workbenchSelection:()=>({last:settled,trades:[]}),
    workbenchOverview:overview,performanceSummary:()=>({fundNetAssetValue:1}),
    workbenchDates:()=>({}),workbenchDistributions:history} as unknown as WaveFund;
  const spec={id:'test',reviewFocus:{metrics:{}}} as FundStrategy;
  const prep=new WorkbenchPreparation({now:()=>now,repo:'',data:'',daily:()=>'',changed:vi.fn(),
    reader:()=>()=>ready?{date,stocks:[]}:undefined,settings:{get:()=>undefined,set:()=>{}},
    desk:{dates:[date,today],closedDates:()=>[now>=at('15:00')?today:date]}});
  await prep.prepare(a,spec);
  expect(prep.inspect(a,spec)?.status.dailyIssue).toContain('资料');
  ready=true;
  now=at('08:04');
  await prep.prepare(a,spec);
  expect(overview).toHaveBeenCalledTimes(2);
  now=at('08:05');
  await prep.prepare(a,spec);
  const ok=prep.inspect(a,spec);
  expect(ok?.status).toMatchObject({dailyIssue:'',issue:'',daily:date+' 已核对'});
  const calls=history.mock.calls.length;
  now=at('08:31');
  await prep.prepare(a,spec);
  expect(prep.inspect(a,spec)).toBe(ok);
  expect(overview).toHaveBeenCalledTimes(4);
  revision++;
  expect(prep.inspect(a,spec)).not.toBe(ok);
  expect(history.mock.calls.length).toBe(calls);
  now=at('15:15');
  await prep.prepare(a,spec);
  expect(prep.inspect(a,spec)?.status.daily).toBe('等待收盘资料');
  now=at('15:31');
  expect(prep.inspect(a,spec)?.status.dailyIssue).toContain('尚未更新');
  expect(prep.inspect(a,spec)?.status.events).toBe(ok?.status.events);
});
