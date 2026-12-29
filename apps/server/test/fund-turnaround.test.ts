import {it,expect} from 'vitest';
import {exitTurnaround,marketDefense,openingTrim} from '../src/strategies/turnaround.js';
import type {FundDay} from '../src/strategies/fund.js';
const rule={priorMax:5,pbPct:25,discountPct:15,momentumPct:0,armPct:60,pullPct:30,protectedPct:28,
  multiple:2.2,weakDays:150,lossPct:10,lagPct:5,warningPct:9,retainPct:85,indexPct:12};
const init=()=>({entry:10,reference:20,armed:false,tight:false,fraction:1,priorIndex:100});
it('checks valuation independently and remembers a triggered trailing stop',()=>{
  const s=init();
  expect(exitTurnaround(rule,s,44,44,25,1,102)).toContain('估值兑现');
  expect(exitTurnaround(rule,s,14.4,20,10,2,103)).toContain('高位回落');
  expect(exitTurnaround(rule,init(),12,20,10,2,103)).toBeUndefined();
});
it('requires age, absolute and relative loss, and trend for the slow exit',()=>{
  expect(exitTurnaround(rule,init(),8,10,9,150,95)).toContain('长期落后');
  for(const args of [[149,95],[150,78]])expect(exitTurnaround(rule,init(),8,10,9,args[0]!,args[1])).toBeUndefined();
});
it('does not suppress defense until recovery or treat missing index as recovery',()=>{
  const prev=Array(59).fill(100);
  expect(marketDefense(rule,0,[...prev,97],.10)).toBe(1);
  expect(marketDefense(rule,1,[...prev,87],.10)).toBe(2);
  expect(marketDefense(rule,2,[...prev,93],0)).toBe(2);
  expect(marketDefense(rule,2,prev,0)).toBe(2);
  expect(marketDefense(rule,2,[...prev,101],0)).toBe(0);
});
it('trims one concentrated position once and never overrides a full sell',()=>{
  const day={positions:[{code:'600001.SH',shares:3000}],pending:[],cash:70000} as unknown as FundDay;
  const tick=[{code:'600001.SH',price:10}] as Parameters<typeof openingTrim>[2];
  openingTrim(day,'2026-01-01',tick);openingTrim(day,'2026-01-01',tick);
  expect(day.pending).toHaveLength(1);expect(day.pending[0]?.reduce).toBe(600);
  delete day.pending[0]!.reduce;
  openingTrim(day,'2026-01-01',tick);expect(day.pending[0]?.reduce).toBeUndefined();
});

import {execute} from '../src/strategies/fund.js';
import {fixtureBook} from './fund-fixtures.js';
import {fundOptimizationChanges} from '../src/strategies/fund-optimization.js';
import type {FundPackage} from '../src/bots/fund-package.js';

it('reduces and restores the existing lot without resetting the entry basis',()=>{
  const code='600519.SH',signal='2026-12-09',date='2026-12-10',at=new Date(date+'T09:31:00+08:00');
  const quote={code,price:10,prev_close:10,limit_up:11,limit_down:9,volume_shares:1500000,quote_time:at.toISOString(),order_book:fixtureBook(10)};
  const guard={policy:{maxSinglePct:35,maxTotalPct:100,maxPositions:10,fixedAllocationPct:10},blocked:[]};
  const base={code,name:'样例',reason:'测试',signal};
  const day:FundDay={date,cash:90000,positions:[{code,name:'样例',shares:1000,cost:10000,close:10,bought:signal,
    factor:1,entryPrice:10,trend:'持有',protection:init()}],generated:'',equity:100000,
    pending:[{...base,side:'卖出',reduce:500,fraction:.5}],trades:[],omissions:[],gaps:[],snapshot:'',previous:'',evidence:[],review:[]};
  execute(day,signal,[quote],at,true,[],guard);
  expect(day.positions[0]).toMatchObject({shares:500,cost:5000,protection:{fraction:.5}});
  expect(day.pending).toHaveLength(0);
  day.pending.push({...base,side:'买入',budget:5200,restore:true,fraction:1});
  execute(day,signal,[quote],at,true,[],guard);
  expect(day.positions).toHaveLength(1);
  expect(day.positions[0]).toMatchObject({shares:1000,bought:signal,entryPrice:10,protection:{fraction:1}});
  expect(day.cash).toBeLessThan(90000);
});
it('does not let a weekly review add a new executor or a foreign parameter',()=>{
  const noRule={strategy:{}} as FundPackage;
  expect(()=>fundOptimizationChanges(noRule,{turnaround:{lossPct:12}})).toThrow();
  expect(()=>fundOptimizationChanges({strategy:{turnaround:rule}} as FundPackage,{turnaround:{bogus:1}})).toThrow();
});
