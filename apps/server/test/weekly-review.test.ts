import {expect,it} from 'vitest';
import {weeklyWindow} from '../src/strategies/weekly-review.js';
import {evolutionVerdict} from '../src/strategies/fund-evolution.js';

const dates=Array.from({length:100},(_,i)=>new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10));
it('screens once without using subsequent sessions, then waits for independent evidence',()=>{
  const through=dates[39]!;
  expect(weeklyWindow(dates,through,false,40)).toEqual({screen:true,days:dates.slice(0,40)});
  expect(weeklyWindow(dates.slice(0,79),through,true,40)).toBeUndefined();
  expect(weeklyWindow(dates.slice(0,80),through,true,40)).toEqual({screen:false,days:dates.slice(40,80)});
  expect(weeklyWindow(dates,through,true,60)?.days).toEqual(dates.slice(40));
});
it('requires improved drawdown-adjusted performance and matching settlement dates',()=>{
  const run=(gain:number)=>({curve:dates.map((date,i)=>({date,equity:1000+i*gain})),metrics:{completedSales:5}});
  const baseline=run(1),proposal=run(2);
  expect(evolutionVerdict({baseline,proposal}).issue).toBeNull();
  proposal.curve[3]!.equity=500;
  expect(evolutionVerdict({baseline,proposal}).issue).toContain('回撤');
  expect(evolutionVerdict({baseline,proposal:{...proposal,checks:[{date:dates[1]}]}}).issue).toContain('日期');
});
