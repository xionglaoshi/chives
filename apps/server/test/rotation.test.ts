import {expect,it} from 'vitest';
import {rotationClose,rotationBoard,rotationWeights,verifyRotation,rotationDecision,type RotationFrame,type RotationState} from '../src/strategies/rotation.js';
import {rotationDraft} from '../src/bots/rotation-workshop.js';
import {compileWorkshop,type Draft} from '../src/bots/workshop.js';
import {needsDepth} from '../src/strategies/window-library.js';
import {room} from '../src/strategies/fund-limits.js';
import type {FundDay,Position} from '../src/strategies/fund.js';

const p={maxTotalPct:100,maxSinglePct:10.5,maxSectorPct:30,maxPositions:186};
const codes=['600001.SH','600002.SH','600003.SH'];
function frame(price=100,alert='冷门放量'):RotationFrame{
  return {day:'2025-01-06',market:100,market5:1,complete:true,count:100,missing:[],
    riskHash:'a',factorDay:'2025-01-06',financingDay:'2025-01-03',
    sectors:Object.fromEntries(Array.from({length:31},(_,i)=>['s'+i,{name:'板块'+i,alert:i?'':alert,
      price,above:true,weak:false,fading:false,rising:true,excess:3,share:4,ratio:1.5,picks:i?[]:[...codes]}])),
    stocks:Object.fromEntries(codes.map(code=>[code,{name:code,sector:'s0',price:10,change:1,safe:true,lead:1,
      quality:.8,disclosure:20240918,flow:.1,percentile:.8,change5:2,flowExit:false}]))};
}
const holdings=codes.map(code=>({code,sector:'s0',shares:3000,cost:30000,close:10,name:code,bought:'2025-01-02'})) as Position[];
function ledger(positions:Position[]=[]){
  return {date:'2025-01-06',cash:1000000-positions.reduce((v,x)=>v+x.shares*x.close,0),positions,trades:[],pending:[]} as unknown as FundDay;
}
const initial=()=>rotationClose(undefined,ledger(),rotationBoard('2025-01-06',frame()),p,true);
function next(prior:RotationState,n:number,price:number,missing=false,fading=false){
  const f=frame(price,'');
  f.day='2025-01-'+String(n).padStart(2,'0');
  f.sectors.s0!.fading=fading;
  if(missing){f.complete=false;f.sectors.s0!.picks=[];}
  return rotationClose(prior,{...ledger(holdings),date:f.day},rotationBoard(f.day,f),p,true);
}
it('locks the compiled rule, allows the total cap to change and rejects other risk limits',()=>{
  const d={profile:{id:'rotation_demo_fund',name:'行业跟踪',portrait:'man-01',introduction:'模拟跟踪。'},mode:'new'} as Draft;
  rotationDraft(d,p);
  expect(d.ready?.package.strategy.executor).toBe('rotation');
  expect(d.ready?.package.strategy.execution).toEqual(p);
  expect(needsDepth(d.ready!.package.strategy)).toBe(false);
  expect(needsDepth({...d.ready!.package.strategy,rules:'费用和可卖数量逐笔核对，按逐笔成交行情筛选'})).toBe(true);
  d.answers.exit='到期一律清仓';
  expect(()=>compileWorkshop(d,[])).toThrow(/不一致/);
  expect(()=>rotationDraft(d,{...p,maxSinglePct:11})).toThrow();
});
it('requires as-of industry, financing, opening risk and prior disclosure evidence',()=>{
  const f=frame();
  expect(()=>rotationBoard(f.day,{...f,financingDay:f.day})).toThrow();
  expect(()=>rotationBoard(f.day,f,new Date())).toThrow();
  f.stocks[codes[2]!]!.disclosure=20250106;
  expect(()=>rotationBoard(f.day,f)).toThrow();
  for(const k of ['safe','flow','percentile'] as const){
    const bad=frame();
    Object.assign(bad.stocks[codes[1]!]!,{[k]:k==='safe'?false:0});
    expect(()=>rotationBoard(bad.day,bad)).toThrow();
  }
});
it('starts with two leaders and one quality slot, does not force full exposure and adds only after confirmation',()=>{
  const first=initial();
  // A constrained budget is always floored to whole cents, never rounded above the limit.
  const below=(values:number[],limits:number[])=>values.forEach((v,i)=>{
    expect(v).toBeLessThanOrEqual(limits[i]!);
    expect(v).toBeGreaterThanOrEqual(limits[i]!-.01);
  });
  below(first.buys.map(b=>b.budget),[33750,33750,32500]);
  expect(first.stocks.every(r=>r.entryChecks?.every(c=>c.passed))).toBe(true);
  const day2=next(first.state,7,100);
  expect(day2.buys).toHaveLength(0);
  expect(day2.stocks[0]!.entryChecks!.at(-1)?.passed).toBe(false);
  const day3=next(day2.state,8,106);
  expect(day3.state.episodes.s0?.confirmed).toBe(true);
  below(day3.buys.map(b=>b.budget),[71250,71250,67500]);
  expect(day2.state.episodes.s0?.confirmed).toBe(false);
  expect(room({policy:p,blocked:[]},910000,holdings,[],codes[0]!,'s0').budget).toBe(0);
});
it('does not count a missing sector session as confirmation or weakness, then exits on three weak closes',()=>{
  let plan=next(initial().state,7,100);
  for(const day of [8,9,10,13,14])plan=next(plan.state,day,98,day===10);
  expect(plan.sells).toHaveLength(0);
  expect(next(plan.state,15,98).sells.map(s=>s.reason)).toEqual(Array(3).fill('试仓连续三日双弱'));
});
it('keeps a confirmed winner irrespective of age, then sells on loss of momentum',()=>{
  const base=next(initial().state,7,100);
  const strong=next(base.state,8,115);
  strong.state.episodes.s0!.age=230;
  const kept=next(strong.state,9,118);
  expect(kept.sells).toEqual([]);
  const faded=next(kept.state,10,107,false,true);
  expect(faded.sells.map(s=>s.reason)).toEqual(Array(3).fill('行业上涨动力消失'));
});
it('cuts new risk after a drawdown or consecutive losses, without increasing the unguarded budget',()=>{
  for(const [high,losses] of [[1100000,0],[1000000,2]] as const){
    const state={episodes:{},high,losses,observed:true};
    const plan=rotationClose(state,ledger(),rotationBoard('2025-01-06',frame()),p,true);
    const spent=plan.buys.reduce((v,b)=>v+Math.round(b.budget*100),0);
    expect(spent).toBeLessThanOrEqual(2500000);
    expect(spent).toBeGreaterThanOrEqual(2499997);
  }
});
it('allocates by strength only under pressure and never borrows',()=>{
  const needs=[.5,1,1.5,1.5].map((score,i)=>({key:String(i),demand:.3,score}));
  const w=rotationWeights(needs,1);
  expect(Object.values(w).reduce((a,b)=>a+b,0)).toBeCloseTo(1);
  expect(w['0']).toBeLessThan(w['1']!);
  expect(w['1']).toBeLessThan(w['2']!);
  expect(rotationWeights(needs.slice(0,2),1)).toEqual({'0':.3,'1':.3});
});
it('reconstructs the exact budget and rejects a one-cent change',()=>{
  const day=ledger(),board=rotationBoard(day.date,frame());
  const plan=rotationClose(undefined,day,board,p,true);
  board.stocks=plan.stocks;
  day.rotation=plan.state;
  day.snapshot='snapshot';
  const decision=rotationDecision(plan,day,day.snapshot,'v1',board.generated,p,'2025-01-07');
  day.decision=decision;
  day.pending=plan.buys.map(b=>({...b,side:'买入',decisionId:decision.id,name:b.code,signal:day.date}));
  expect(verifyRotation(undefined,day,board,p)).toBe(true);
  day.pending[0]!.budget!+=.01;
  expect(verifyRotation(undefined,day,board,p)).toBe(false);
});
