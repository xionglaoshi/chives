import {ResearchTools,toolkit} from '../apps/server/src/reasoning/tools.ts';
import type {Seat} from '../apps/server/src/api/meeting.ts';
import assert from 'node:assert/strict';
const t=new ResearchTools('public-data/mechanical-cache');
let count=0;
try{
 for(let i=0;i<14;i++){
  const now=new Date(Date.UTC(2026,10,21+i,0));
  const {day,stocks,fact}=t.snapshot(now);
  assert(Date.parse(fact.visible)<=+now);
  const [a,b]=stocks.filter(s=>s.selected);
  for(const owner of Object.keys(toolkit) as Seat[])for(const tool of toolkit[owner]){
   const r=t.run(owner,{tool,code:a!.code,peer:b!.code,sessions:20},now);
   assert.equal(r.result.asOf,day);assert.equal(r.result.close,a!.close);count++;
  }
  console.log(now.toISOString().slice(0,10),day,count);
 }
}finally{t.close()}
