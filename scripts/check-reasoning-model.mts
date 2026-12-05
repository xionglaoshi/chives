import {join,resolve} from 'node:path';
import {Store} from '../apps/server/src/store/index.ts';
import {Researcher} from '../apps/server/src/reasoning/research.ts';
import {ReasoningJournal} from '../apps/server/src/reasoning/journal.ts';
import {ResearchTools} from '../apps/server/src/reasoning/tools.ts';
import {CodexSubscription} from '../apps/server/src/settings/codex-subscription.ts';
import {meetingSeats} from '../apps/server/src/api/meeting.ts';
const root=process.cwd(),dir=resolve(process.argv[2]!);
if(dir.startsWith(root+'/')||!dir.includes('思考引擎回放-'))throw Error('需要隔离目录');
const store=Store.open(dir),journal=new ReasoningJournal(store.db),tools=new ResearchTools(join(root,'public-data/mechanical-cache'));
const client=new CodexSubscription(dir,join(root,'user-data/dsh'));
const call:Think=async(owner,prompt,input)=>{
 const r=await client.complete('gpt-6.2-sol',prompt,JSON.stringify(input),{reasoningEffort:'low'},owner);
 return JSON.parse(r.text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));
};
import type {Think} from '../apps/server/src/reasoning/research.ts';
import {review} from '../apps/server/src/reasoning/review.ts';
const worker=new Researcher(journal,tools,call,root);
const db=store.db;
import {strict as assert} from 'node:assert';
import {audit} from '../apps/server/src/reasoning/review.ts';
try{
 const now=new Date('2026-12-05T00:00:00Z');
 const results=await Promise.allSettled(meetingSeats.map(async owner=>{
  const rows=await worker.batch(owner,now,[],[],{},4);
  assert(rows.length);
  for(const row of rows){
   const events=db.prepare("SELECT kind,data FROM reasoning_events WHERE case_id=? ORDER BY seq").all(row.id);
   const selection=events.find(e=>e.kind==='model'&&JSON.parse(String(e.data)).step==='select');
   assert(selection);
   const {skill,request}=JSON.parse(String(selection.data));
   assert(skill&&request.tool===row.receipt.query.tool);
   assert(events.some(e=>e.kind==='tool'&&e.data===JSON.stringify(row.receipt)));
   assert(events.some(e=>e.kind==='model'&&JSON.parse(String(e.data)).item?.body===row.body));
   console.log(owner,skill,request.tool,row.title);
  }
  return rows;
 }));
 const rows=results.flatMap(r=>r.status==='fulfilled'?r.value:[]);
 for(const r of results)if(r.status==='rejected')console.error(r.reason);
 assert(meetingSeats.every(o=>rows.some(r=>r.owner===o)));
 const passed=await review(call,rows,[]);
 const veto=await audit(call,passed,[]);
 console.log('双审通过',passed.filter((_,i)=>!veto.some(v=>v.i===i)).map(r=>r.owner));
}finally{tools.close();store.close();}
