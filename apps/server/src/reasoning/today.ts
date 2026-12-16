import type {DatabaseSync} from 'node:sqlite';
import {meetingSeats,meetingSeatNames} from '../api/meeting.js';
export function todayResearch(db:DatabaseSync,now:Date,roster:readonly {id:string,name:string}[]=meetingSeats.map(id=>({id,name:meetingSeatNames[id] ?? id}))){
 const day=new Date(+now+28800000).toISOString().slice(0,10);
 const start=new Date(day+'T00:00:00+08:00').toISOString(),end=now.toISOString();
 const events=db.prepare(`SELECT c.id,c.owner,c.assignment,c.result,c.message,e.kind,e.data,e.at
 FROM reasoning_events e JOIN reasoning_cases c ON c.id=e.case_id WHERE e.at BETWEEN ? AND ? ORDER BY e.seq`).all(start,end);
 const sent=db.prepare('SELECT id,bot,record,at FROM inspiration_log WHERE at BETWEEN ? AND ? ORDER BY at DESC').all(start,end);
 return {day,roles:roster.map(({id:owner,name})=>{
  const rows=events.filter(r=>r.owner===owner);
  const cases=[...new Set(rows.map(r=>r.id))].reverse().map(id=>{
   const list=rows.filter(r=>r.id===id),last=list.at(-1)!;
   const draft=JSON.parse(String(last.result)),assignment=JSON.parse(String(last.assignment));
   const archived=list.findLast(r=>r.kind==='archived');
   const reason=archived?JSON.parse(String(archived.data)).reason:'';
   const tools=list.filter(r=>r.kind==='tool').map(r=>{const t=JSON.parse(String(r.data));return {...t.query,asOf:t.result.asOf};});
   const submitted=sent.some(s=>s.id===last.message);
   const status=submitted?'已提交':archived?(reason?.includes('已满')||reason?.includes('跨日')?'未投递':'已退回'):last.kind==='waiting'?'待补充':draft?'待审核或提交':'研究中';
   return {id,question:assignment.question,tools,status,reason:reason==='未入选'?'旧记录仅标记未入选，未保存具体原因':reason,title:draft?.title,body:draft?.body,at:last.at};
  });
  const reports=sent.filter(r=>r.bot===owner).map(r=>{const v=JSON.parse(String(r.record));return {id:r.id,title:v.title,body:v.body,at:r.at,legacy:v.origin!=='reasoning'};});
  return {owner,name,cases,reports};
 })};
}
