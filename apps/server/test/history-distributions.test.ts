import {expect,it} from 'vitest';
import {historicalDistributions} from '../src/strategies/company-actions.js';

const code='601098.SH';
const a={id:code+'@2024-10-16',code,recordDate:'2024-10-15',exDate:'2024-10-16',paymentDate:'2024-10-17',
  knownAt:'2024-10-09T15:59:59.000Z',cashPerShare:0.1,source:'https://static.cninfo.com.cn/finalpage/2024-10-09/1221341868.PDF',
  revision:'a'.repeat(64),type:'cash-dividend' as const};
const review={code,filingDate:'2024-10-17',knownAt:'2024-10-17T15:59:59.000Z',title:'权益分派更正',
  source:'https://static.cninfo.com.cn/finalpage/2024-10-17/123.PDF'};
const pack={schema:'chives-distributions-v1',missing:[],through:'2024-10-31',actions:[a],reviews:[review]};
const local={assess:()=>({actions:[],issues:[]})};
it('hides future terms and applies a correction only after publication',()=>{
  const read=historicalDistributions(pack,local);
  const assess=(day:string,time='09:35:00')=>read(day,new Date(day+'T'+time+'+08:00'),[code]);
  expect(assess('2024-10-15')).toEqual({actions:[],issues:[]});
  expect(assess('2024-10-16')).toEqual({actions:[a],issues:[]});
  expect(assess('2024-10-17').actions).toEqual([a]);
  expect(assess('2024-10-17','23:59:59')).toMatchObject({actions:[],issues:[{code}]});
  expect(assess('2024-10-18').actions).toEqual([]);
});
it('retains local conflicts and rejects tampered disclosure clocks',()=>{
  const at=new Date('2024-10-16T03:00Z');
  const read=historicalDistributions(pack,{assess:()=>({actions:[{...a,cashPerShare:1}],issues:[]})});
  expect(read(a.exDate,at,[code])).toMatchObject({actions:[],issues:[{code}]});
  expect(()=>historicalDistributions({...pack,actions:[{...a,knownAt:'2024-09-09T15:59:59Z'}]},local)).toThrow();
  expect(()=>historicalDistributions({...pack,reviews:[{...review,verification:{checkedAt:review.knownAt,revision:a.revision}}]},local)).toThrow();
});
it('isolates a missing filing to the affected issuer and ex date, including prior-month notices',()=>{
  const gap={code:'002937.SZ',filingDate:'2024-09-28',exDate:'2024-10-16'};
  const assess=historicalDistributions({...pack,missing:[gap]},local);
  const at=new Date('2024-10-16T01:35Z');
  expect(assess('2024-10-15',new Date('2024-10-15T01:35Z'),[gap.code]).issues).toEqual([]);
  expect(assess(a.exDate,at,[gap.code,code])).toMatchObject({issues:[gap],actions:[a]});
  expect(assess(a.exDate,at,[code]).issues).toEqual([]);
});
it('excludes only the reviewed governance document and keeps actual corrections binding',()=>{
  const item={code:'002320.SZ',filingDate:'2025-09-03',knownAt:'2025-09-03T15:59:59.000Z',
    source:'https://static.cninfo.com.cn/finalpage/2025-09-03/1224635246.PDF',
    title:'《海南海峡航运股份有限公司利润分配管理规则》修订说明'};
  const assess=(reviews:unknown[])=>historicalDistributions({...pack,through:'2026-12-25',reviews},local)(
    '2026-12-21',new Date('2026-12-21T01:35Z'),[item.code]).issues;
  expect(assess([item])).toEqual([]);
  for(const change of [{source:item.source.replace('5246','5247')},{title:'权益分派实施更正公告'},{purpose:'rights-result'}])
    expect(assess([item,{...item,...change}])).toHaveLength(1);
});
