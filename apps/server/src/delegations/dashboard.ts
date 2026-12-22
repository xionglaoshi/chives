import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import type {Store} from '../store/index.js';
import {meetingSeatNames,meetingSeats} from '../api/meeting.js';
export function collaborationDashboard(store:Store,data:string,now:Date,roster:readonly {id:string,name:string}[]=meetingSeats.map(id=>({id,name:meetingSeatNames[id] ?? id}))){
 const day=new Date(+now+28800000).toISOString().slice(0,10);
 const since=new Date(day+'T00:00:00+08:00').toISOString();
 const rows=store.db.prepare(`SELECT c.id,c.bot_id helper,p.bot_id owner,p.id parent,p.title,c.brief,c.status,c.started_at started,c.ended_at ended,
 c.harness_session_id session,c.error_code error,r.read_at readAt,r.decision,r.decided_at decidedAt,r.reason,r.quote,r.revision
 FROM tasks c JOIN tasks p ON p.id=c.parent_task_id LEFT JOIN collaboration_receipts r ON r.child=c.id
 WHERE c.delegated=1 AND (c.started_at>=? OR c.status='running' OR c.ended_at>=? OR r.decided_at>=?) ORDER BY c.started_at DESC`).all(since,since,since);
 let ledger:DatabaseSync|undefined;
 try{ledger=new DatabaseSync(join(data,'billing','receipts.sqlite'),{readOnly:true});}catch{/* no ledger yet */}
 try{
 const items=rows.map(({session,...row})=>{
  const id=String(row.id);
  const tools=store.toolEvents.listByTask(id).map(t=>({name:t.title,status:t.status}));
  const reply=store.messages.listByTask(id).reverse().find(m=>m.role==='bot'&&m.kind==='text')?.content;
  const bill=session&&ledger?ledger.prepare(`SELECT sum(tokens) tokens,count(*) calls,count(*)-count(tokens) missing FROM calls c WHERE session=? AND
   (src!='journal' OR NOT EXISTS(SELECT 1 FROM monitored m WHERE m.session=c.session AND c.at>=m.since))`).get(session):null;
  return {...row,started:row.started,owner:row.owner,helper:row.helper,tools,reply,tokens:bill?.tokens??null,calls:bill?.calls??null,missing:bill?.missing??null};
 });
 const today=items.filter(i=>String(i['started'])>=since);
 return {day,items,roles:roster.map(({id,name})=>({id,name,sent:today.filter(i=>i['owner']===id).length,received:today.filter(i=>i['helper']===id).length}))};
 }finally{ledger?.close();}
}
