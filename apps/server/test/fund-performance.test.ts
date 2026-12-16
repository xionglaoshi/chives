import {expect,it} from 'vitest';
import {fundPerformanceEvidence} from '../src/strategies/fund-performance.js';
import type {FundDay} from '../src/strategies/fund.js';

function settlement(date:string,version:string|null,equity:number|null,gaps:string[]=[]):FundDay {
  return {date,generated:date+'T08:00:00Z',cash:100,equity,benchmark:20,gaps,pending:[],
    positions:[],trades:[],omissions:[],snapshot:'original-snapshot',previous:'',evidence:[],review:[],
    ...(version?{closeReview:{strategy:'sample',version,date,snapshot:'original-snapshot',checks:[],proposals:[]}}:{})};
}
it('keeps the recorded version, segments a revision, and leaves missing or unidentified returns unreported',()=>{
  const historical=[settlement('2026-12-09','v1',1_010_000),settlement('2026-12-10','v1',1_020_000)];
  const build=(days:FundDay[])=>fundPerformanceEvidence({scope:{kind:'personal'},accountId:'sample',initial:1_000_000,days});
  const before=build(historical);
  const after=build([...historical,settlement('2026-12-11','v2',1_050_000),settlement('2026-12-14','v2',null,['估值缺失']),
    settlement('2026-12-15',null,1_060_000)]);
  expect(after.days.slice(0,2)).toEqual(before.days);
  expect(after.segments[0]).toEqual(before.segments[0]);
  expect(after.segments[0]?.returnPct).toBeCloseTo(2);
  expect(after.segments[1]).toMatchObject({version:'v2',openingEquity:1_020_000,days:2,missing:1,returnPct:null});
  expect(after.segments[2]).toMatchObject({version:null,openingEquity:null,returnPct:null});
});
