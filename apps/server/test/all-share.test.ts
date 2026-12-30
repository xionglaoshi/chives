import {expect,it} from 'vitest';
import {comparison,compareStudy} from '../src/strategies/all-share.js';
import type {FundDay} from '../src/strategies/fund.js';
import type {FundStudy} from '../src/bots/fund-study.js';

it('never reuses trading points or hundredths as all-share closes, never mutates the ledger',()=>{
  const prices=new Map([['2026-12-29',100],['2026-12-30',110]]);
  const original=Object.freeze({date:'2026-12-30',benchmark:9000}) as FundDay;
  expect(comparison(prices,original).benchmark).toBe(110);
  expect(comparison(new Map(),original).benchmark).toBeUndefined();
  expect(original.benchmark).toBe(9000);
  const study={dates:[...prices.keys(),'2026-12-31'],benchmark:[1000000,900000,800000]} as FundStudy;
  expect(compareStudy(study,prices)).toMatchObject({benchmarkCode:'H00985',benchmark:[1000000,1100000,0]});
  expect(study.benchmark).toEqual([1000000,900000,800000]);
});
