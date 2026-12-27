import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {historicalDistributions,exclusionReference} from '../src/strategies/company-actions.js';

const checked=readFileSync(new URL('../../../config/reviewed-distributions.json',import.meta.url));
const code='603237.SH',exDate='2026-06-09',filingDate='2026-06-03';
const gap={code,exDate,filingDate};
const empty={assess:()=>({actions:[],issues:[]})};
const pack={schema:'chives-distributions-v1',through:exDate,actions:[],missing:[gap],reviews:[]};
const now=new Date(exDate+'T09:30:00+08:00');
it('uses the checked implementation only on the matching ex-date and never mutates the public input',()=>{
 const read=historicalDistributions(pack,empty,checked);
 expect(read('2026-06-08',now,[code]).actions).toHaveLength(0);
 expect(read(exDate,new Date('2026-06-03T12:00:00Z'),[code]).actions).toHaveLength(0);
 const result=read(exDate,now,[code]);
 expect(result.issues).toHaveLength(0);
 expect(result.actions[0]).toMatchObject({cashPerShare:0.5,cashForReference:0.495});
 expect(exclusionReference(15.63,result.actions,code,exDate)).toBe(15.14);
 expect(pack.missing).toHaveLength(1);
 expect(pack.actions).toHaveLength(0);
});
it('separates paid and reference stock ratios',()=>{
 const ex='2024-07-08';
 const read=historicalDistributions({...pack,missing:[{code,exDate:ex,filingDate:'2024-07-02'}]},empty,checked);
 const result=read(ex,now,[code]);
 expect(result.actions[0]).toMatchObject({cashPerShare:1,stockPerShare:0.4,stockForReference:0.39,cashForReference:0.97});
 expect(exclusionReference(23.89,result.actions,code,ex)).toBe(16.49);
});
it('does not clear duplicate, conflicting or unrelated gaps',()=>{
 for(const missing of [[gap,gap],[{...gap,filingDate:'2026-06-04'}]]){
  const result=historicalDistributions({...pack,missing},empty,checked)(exDate,now,[code]);
  expect(result.actions).toHaveLength(0);
  expect(result.issues.length).toBeGreaterThan(0);
 }
 expect(historicalDistributions({...pack,missing:[]},empty,checked)(exDate,now,[code]).actions).toHaveLength(0);
 expect(()=>historicalDistributions(pack,empty,Buffer.from('[]'))).toThrow('摘要');
});

it('requires both exact Yixintang corrections and preserves other review alerts',()=>{
 const reviews=[
  {
    "code": "002727.SZ",
    "filingDate": "2026-09-19",
    "knownAt": "2026-09-19T15:59:59.000Z",
    "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572158.PDF",
    "title": "2026年中期权益分派实施公告（更正后）"
  },
  {
    "code": "002727.SZ",
    "filingDate": "2026-09-19",
    "knownAt": "2026-09-19T15:59:59.000Z",
    "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572157.PDF",
    "title": "2026年中期权益分派实施的更正公告"
  }
];
 const code='002727.SZ',exDate='2026-09-24',filingDate='2026-09-17';
 const data={...pack,through:exDate,missing:[{code,exDate,filingDate}],reviews};
 const read=historicalDistributions(data,empty,checked);
 expect(read(exDate,new Date('2026-09-18T12:00:00Z'),[code]).actions).toHaveLength(0);
 const at=new Date('2026-09-24T01:30:00Z');
 const result=read(exDate,at,[code]);
 expect(result.actions[0]).toMatchObject({paymentDate:exDate,cashPerShare:0.2,cashForReference:0.1960806,knownAt:'2026-09-19T15:59:59.000Z'});
 expect(result.issues).toHaveLength(0);
 for(const subset of [reviews.slice(1),[...reviews,reviews[0]],reviews.map(x=>({...x,title:x.title+'变动'}))]){
  const r=historicalDistributions({...data,reviews:subset},empty,checked)(exDate,at,[code]);
  expect(r.actions).toHaveLength(0);
  expect(r.issues.length).toBeGreaterThan(0);
 }
 expect(historicalDistributions({...data,reviews:[...reviews,{...reviews[0],title:'其他更正'}]},empty,checked)(exDate,at,[code]).issues).toHaveLength(1);
});
