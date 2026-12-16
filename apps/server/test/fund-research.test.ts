import {expect,it} from 'vitest';
import type {FundDay} from '../src/strategies/fund.js';
import {researchJournal} from '../src/strategies/fund-research.js';

function sample(){
  return Array.from({length:6},(_,i)=>({date:'2026-01-0'+(i+1),equity:100+i,benchmark:100,gaps:[],
    pending:[],trades:[],omissions:[],positions:[],closeReview:{version:'a',proposals:[],
      checks:[{label:'数据覆盖',state:'已核对'}]}} as unknown as FundDay));
}
it('waits for five future settlements and keeps cash-only days under observation',()=>{
  const days=sample();
  expect(researchJournal(days.slice(0,5),'a').completed).toBe(0);
  const result=researchJournal(days,'a');
  expect(result).toMatchObject({eligible:6,activity:false,completed:1,leading:1});
  expect(result.entries[0]?.excess).toBeCloseTo(.05);
  expect(researchJournal(days,'a')).toEqual(result);
});
it('blocks incomplete intervals, missing indexes and version mixing',()=>{
  const days=sample();
  delete days[5]!.benchmark;
  expect(researchJournal(days,'a').entries[0]?.status).toBe('基准待核');
  days[2]!.gaps.push('行情缺失');
  expect(researchJournal(days,'a').entries[0]?.status).toBe('区间待核');
  expect(researchJournal(days,'b').entries).toEqual([]);
});
