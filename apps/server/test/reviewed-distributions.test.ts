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
