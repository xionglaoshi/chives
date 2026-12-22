import {holdingVote} from '../src/strategies/operating-rules.js';
import type {CompositeStrategy} from '../src/strategies/composite-strategy.js';
import {withIndustries} from '../src/strategies/fund-limits.js';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {expect,it,vi} from 'vitest';
import {executionPolicy,type ExecutionPolicy} from '../src/api/execution.js';
import {execute,type Position,type FundDay,type Tick} from '../src/strategies/fund.js';
import {controls,room,signalIssue,policyExit} from '../src/strategies/fund-limits.js';
import {allocateFund} from '../src/strategies/fund-decisions.js';
import {fixtureBook} from './fund-fixtures.js';

const single='600000.SH',next='600001.SH',date='2026-12-08',prior='2026-12-07';
const now=new Date(date+'T09:30:05+08:00');
const p={maxSinglePct:10,maxTotalPct:20,maxPositions:3};
const guard=(params:Partial<ExecutionPolicy>={})=>({policy:{...p,...params},blocked:[]});
const stock=(code=single)=>({code,name:code,price:10,events:['启动'],round:1,change:.03,volumeRatio:2,gap:null,evidence:{sector:'工业'}});
const hold=(changes:Partial<Position>={}):Position=>({code:single,name:single,shares:1000,cost:10000,close:10,
 factor:1,bought:prior,trend:'',entry:{sector:'工业'},...changes});
const q=(code:string,price=10):Tick=>({code,quote_time:now.toISOString(),price,prev_close:10,
  limit_up:11,limit_down:9,volume_shares:3000000,order_book:fixtureBook(price)});
function match(positions:Position[],quotes:Tick[],params:Partial<ExecutionPolicy>={},codes=[next],cash=90000){
 const day:Parameters<typeof execute>[0]={date,cash,positions,pending:codes.map(code=>({code,name:code,side:'买入',signal:prior,
   reason:'deliberately oversized',budget:999999,evidence:{sector:'工业'}})),gaps:[],trades:[]};
 execute(day,prior,quotes,now,true,[],guard(params));
 return day;
}
it('blocks a fresh buy when a holding passively exceeds its limit, without selling it, or if marks are stale',()=>{
 const previous=hold();
 for(const marks of [[q(single,10.8)],[],[{...q(single),quote_time:prior+'T09:30:00+08:00'}]]){
  const day=match([previous],[...marks,q(next)]);
  expect(day.trades).toMatchObject([{side:'买入',shares:0,status:expect.stringContaining('交易限制')}]);
  expect(day.positions).toEqual([previous]);expect(day.pending).toEqual([]);
  expect(day.cash).toBe(90000);
 }
});
it('rechecks limits when matching even if the planned budget is unbounded, accounting for fees and multiple orders',()=>{
 const day=match([],[q(single),q(next)],{maxTotalPct:12},[single,next],100000);
 expect(day.positions.map(x=>x.shares)).toEqual([900,200]);
 const initial=match([hold()],[q(single),q(next)]);
 expect(initial.trades[0]?.shares).toBe(0); // fees would push an existing holding over 10%
 const sector=match([],[q(single),q(next)],{maxSectorPct:10},[single,next],100000);
 expect(sector.positions).toHaveLength(1);
 expect(match([],[q(next,10.5)],{maxOpenGapPct:3}).positions).toEqual([]);
 expect(match([],[q(next)],{minPrice:11}).positions).toEqual([]);
 expect(match([],[q(next)],{maxDailyBuyPct:5}).positions[0]?.shares).toBe(400);
 expect(match([],[q(single),q(next)],{maxDailyBuys:1},[single,next]).positions).toHaveLength(1);
});
it('counts sector, daily, cash, position and total limits across batches and existing reservations',async()=>{
 const pool=Array.from({length:25},(_,i)=>stock('60'+String(i).padStart(4,'0')+'.SH'));
 const input={date:prior,phase:'close' as const,targetDay:date,positions:[],cash:900000,pool,version:'test',
   snapshot:'abc',milliseconds:5000,now:()=>now,reserved:[{code:'000001.SZ',budget:100000,reason:'previous',sector:'服务'}]};
 const {picks,decision}=await allocateFund(async ({candidates})=>candidates.map(({code})=>({code,reason:'all',budget:10000})).reverse(),
  {...input,controls:guard({maxPositions:30,maxTotalPct:34.5,maxSectorPct:27,maxDailyBuyPct:35})});
 expect(decision.batches).toHaveLength(2);
 expect(picks[24]).toMatchObject({budget:5000,reason:expect.stringContaining('总仓位上限')});
 expect(decision.plannedCash).toBe(245000);
 expect(room(guard({maxSectorPct:12}),90000,[hold()],[],next,'工业').budget).toBe(2000);
 expect(room(guard({maxDailyBuys:1}),100000,[],input.reserved,next).budget).toBe(0);
 expect(room(guard({maxSectorPct:12}),90000,[hold({entry:{}})],[],next,'工业').budget).toBe(0);
});
it('filters eligibility and missing evidence before the planner sees the security',async()=>{
 const model=vi.fn(async()=>[]);
 const {picks}=await allocateFund(model,{date:prior,phase:'close',positions:[],cash:100000,pool:[stock()],version:'x',
  snapshot:'x',milliseconds:1000,now:()=>now,controls:guard({allowCodes:[next]})});
 expect(model).not.toHaveBeenCalled();expect(picks[0]?.budget).toBe(0);
 for(const rule of [{allowSectors:['银行']},{excludeSectors:['工业']},{minPrice:11},{maxPrice:9},{maxRank:1},
  {maxChangePct:2},{minVolumeRatio:3},{excludeCodes:[single]},{allowBoards:['科创板'] as ['科创板']}])
   expect(signalIssue({...p,...rule},stock(),2)).toBeTruthy();
 expect(signalIssue({...p,minVolumeRatio:1},{...stock(),volumeRatio:null},1)).toBeTruthy();
 expect(signalIssue({...p,maxChangePct:3,minVolumeRatio:2},stock(),1)).toBeUndefined();
});
it('uses trading sessions for cooling off and the close high for drawdown',()=>{
 const sessions=['2026-12-04',prior,date,'2026-12-09'];
 const days=[{date:sessions[0],trades:[{code:single,side:'卖出',shares:100,realizedPnl:-1},
   {code:next,side:'卖出',shares:100,realizedPnl:1}]}] as FundDay[];
 const policy={...p,cooldownSessions:1,lossCooldownSessions:2,trailingStopPct:5};
 expect(controls(policy,sessions,prior,days)?.blocked).toEqual([single,next]);
 expect(controls(policy,sessions,date,days)?.blocked).toEqual([single]);
 expect(controls(policy,sessions,sessions[3],days)?.blocked).toEqual([]);
 const pos=hold({close:12});
 expect(policyExit(policy,pos,1,true)).toBeUndefined();
 pos.close=11.4;
 expect(policyExit(policy,pos,2,false)).toBeUndefined();
 expect(policyExit(policy,pos,2,true)).toContain('回撤');
});
it('rejects impossible, incomplete or unsupported policies',()=>{
 for(const opt of [{},{...p,maxSinglePct:0},{...p,maxSinglePct:21},{...p,maxPositions:1.5},
   {...p,maxTotalPct:100.1},{...p,maxSinglePct:0.0001},{...p,unimplemented:true},{...p,minPrice:11,maxPrice:9}])
  expect(executionPolicy.safeParse(opt).success).toBe(false);
});

it('combines support stops with scanner votes, applies vetoes, and keeps separate deadlines',()=>{
 const rule:CompositeStrategy={version:'v1',buy:{mode:'any'},sell:{mode:'weighted',matches:2,points:100},veto:[],components:[
   {id:'first',label:'放量',weight:60,cadence:'daily',source:{executor:'volume',version:'v1',parameters:{volumeRatio:2}}},
   {id:'second',label:'窄幅',weight:40,cadence:'daily',source:{executor:'nr7',version:'v1',parameters:{volumeRatio:1.3}}}]};
 const pos=hold({entryPrice:10,entry:{factor:1,mechanicalMetrics:{first_anchor:9,second_anchor:8}}});
 const row={...stock(),events:[],evidence:{adjusted:8.8,factor:1,mechanicalMetrics:{__exit_0:1,__exit_1:0}}};
 expect(holdingVote(rule,row,pos,2,date)).toBeUndefined();
 expect(holdingVote({...rule,veto:['first']},row,pos,2,date)).toContain('否决');
 expect(holdingVote(rule,row,pos,5,date)).toContain('持仓期限');
 row.evidence.mechanicalMetrics={__exit_0:0,__exit_1:1};
 expect(holdingVote(rule,row,pos,2,date)).toContain('信号支撑');
 row.evidence.adjusted=10;
 expect(holdingVote({...rule,sell:{mode:'confirmation',primary:'first',matches:1}},row,pos,2,date)).toBeUndefined();
 expect(holdingVote({...rule,sell:{mode:'all'}},row,pos,2,date)).toBeUndefined();
 expect(holdingVote({...rule,sell:{mode:'any'}},row,pos,2,date)).toContain('市场信号');
});
it('uses only industry membership already observed at decision time, leaving shared boards unchanged',()=>{
 const root=mkdtempSync(join(tmpdir(),'fund-sector-'));
 try{
   const dir=join(root,'public-data','mechanical-cache','fundamentals','industry');
   mkdirSync(dir,{recursive:true});
   const row={symbol:'600000',effectiveDate:prior,updatedAt:prior+'T12:00:00+08:00',industry:'451100'};
   const board={date,stocks:[{...stock(),evidence:{}}]};
   const policy={...p,maxSectorPct:10};
   const put=(history:object[])=>writeFileSync(join(dir,'sw2021-'+date+'_090000.json'),JSON.stringify({
     version:1,taxonomy:'SW2021',sha256:'ok',observedAt:date+'T09:00:00+08:00',history}));
   put([row,{...row,industry:'470100',updatedAt:date+'T10:00:00+08:00'}]);
   expect(withIndustries(root,board,policy,now).stocks[0]?.evidence).toMatchObject({sector:'45'});
   expect(board.stocks[0]!.evidence).toEqual({});
   expect(withIndustries(root,board,policy,new Date(prior))).toEqual(board);
   put([row,{...row,industry:'480000'}]);
   expect(withIndustries(root,board,policy,now)).toEqual(board);
 }finally{rmSync(root,{recursive:true,force:true});}
});
