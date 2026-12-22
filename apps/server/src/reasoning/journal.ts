import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Seat} from '../api/meeting.js';
import {transaction} from '../store/db.js';

export type Evidence={source:string;subject:string;occurred:string;visible:string;text:string;url?:string};
export type Assignment={owner:Seat;question:string;hypothesis:string;collaborators:Seat[];resume:string};
export type Lease={id:string;token:string;assignment:Assignment;facts:Evidence[]};
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const states={
 pending:['researching','archived'],researching:['ready','waiting','pending','archived'],
 waiting:['pending','archived'],ready:['submitted','waiting','archived'],
 submitted:['approved','declined','deferred','followup','archived'],
 approved:['executing','deferred'],executing:['review','deferred'],review:['archived','followup'],
 deferred:['approved','declined','followup'],followup:['pending','declined'],declined:[],archived:[]
} as const;
export type Phase=keyof typeof states;
export class ReasoningJournal{
 constructor(readonly db:DatabaseSync){
  db.exec(`
   CREATE TABLE IF NOT EXISTS reasoning_facts(id TEXT PRIMARY KEY,visible TEXT NOT NULL,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS reasoning_cases(id TEXT PRIMARY KEY,owner TEXT NOT NULL,assignment TEXT NOT NULL,
     facts TEXT NOT NULL,phase TEXT NOT NULL,updated TEXT NOT NULL,token TEXT,expires TEXT,result TEXT,message TEXT UNIQUE);
   CREATE INDEX IF NOT EXISTS reasoning_queue ON reasoning_cases(owner,phase,updated);
   CREATE TABLE IF NOT EXISTS reasoning_events(seq INTEGER PRIMARY KEY,case_id TEXT NOT NULL REFERENCES reasoning_cases(id),
     at TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS reasoning_trail ON reasoning_events(case_id,seq);
  `);
 }
 private event(id:string,at:string,kind:string,data:unknown){
  this.db.prepare('INSERT INTO reasoning_events(case_id,at,kind,data) VALUES(?,?,?,?)').run(id,at,kind,JSON.stringify(data));
 }
 discover(a:Assignment,facts:Evidence[],now:Date){
  if(!a.question.trim()||!a.hypothesis.trim()||!facts.length)throw Error('缺少研究问题或依据');
  return transaction(this.db,()=>{
   const ids=facts.map(f=>{
    if(!f.source.trim()||!f.text.trim()||!(Date.parse(f.occurred)<=Date.parse(f.visible)&&Date.parse(f.visible)<=+now))throw Error('依据时间或来源无效');
    const id=digest([f.source,f.subject,f.occurred,f.text.trim()]);
    this.db.prepare('INSERT OR IGNORE INTO reasoning_facts VALUES(?,?,?)').run(id,new Date(f.visible).toISOString(),JSON.stringify(f));
    return id;
   });
   const unique=[...new Set(ids)].sort();
   const id=digest([a.owner,a.question.trim(),unique]);
   const at=now.toISOString();
   const inserted=this.db.prepare("INSERT OR IGNORE INTO reasoning_cases(id,owner,assignment,facts,phase,updated) VALUES(?,?,?,?,'pending',?)")
    .run(id,a.owner,JSON.stringify(a),JSON.stringify(unique),at);
   if(inserted.changes)this.event(id,at,'pending',a);
   return id;
  });
 }
 claim(owner:Seat,now:Date,ttl=900000,caseId?:string):Lease|undefined{
  const at=now.toISOString(),token=randomUUID();
  return transaction(this.db,()=>{
   const row=this.db.prepare(`UPDATE reasoning_cases SET phase='researching',updated=?,token=?,expires=?
    WHERE id=(SELECT id FROM reasoning_cases WHERE owner=? AND updated<=? AND (? IS NULL OR id=?) AND
     (phase='pending' OR (phase='researching' AND expires<=?)) ORDER BY updated,id LIMIT 1)
    RETURNING id,assignment,facts`).get(at,token,new Date(+now+ttl).toISOString(),owner,at,caseId??null,caseId??null,at);
   if(!row)return;
   const id=String(row.id);
   const facts=this.db.prepare('SELECT data FROM reasoning_facts WHERE id IN (SELECT value FROM json_each(?)) AND visible<=?').all(String(row.facts),at).map(r=>JSON.parse(String(r.data)) as Evidence);
   if(facts.length!==JSON.parse(String(row.facts)).length)throw Error('研究依据不可见');
   this.event(id,at,'researching',{token});
   return {id,token,assignment:JSON.parse(String(row.assignment)) as Assignment,facts};
  });
 }
 receipt(job:Lease,now:Date,kind:'model'|'tool',data:unknown){
  const at=now.toISOString();
  if(!this.db.prepare("SELECT 1 FROM reasoning_cases WHERE id=? AND token=? AND phase='researching' AND expires>?").get(job.id,job.token,at))throw Error('研究租约失效');
  this.event(job.id,at,kind,data);
 }
 move(id:string,from:Phase,to:Phase,now:Date,data:unknown,token?:string){
  if(!(states[from] as readonly string[]).includes(to))throw Error('无效的研究状态转换');
  const at=now.toISOString();
  return transaction(this.db,()=>{
   const change=this.db.prepare(`UPDATE reasoning_cases SET phase=?,updated=?,token=NULL,expires=NULL,
    result=CASE WHEN ?='ready' THEN ? ELSE result END,message=CASE WHEN ?='submitted' THEN ? ELSE message END
    WHERE id=? AND phase=? AND updated<=? AND (phase!='researching' OR (token=? AND expires>?))`)
    .run(to,at,to,JSON.stringify(data),to,typeof data==='string'?data:null,id,from,at,token??null,at);
   if(!change.changes)return false;
   this.event(id,at,to,data);return true;
  });
 }
}

// Only an unambiguous reply to the actual advice can change its disposition.
export function recordDecision(db:DatabaseSync,message:string,task:string,text:string,now:Date){
 const decision=/^(同意|批准|按建议执行|可以执行)[。！! ]*$/.test(text.trim())?'approved':
 /^(拒绝|不同意|不批准|不用了|不采纳)[。！! ]*$/.test(text.trim())?'declined':
 /^(暂缓|暂停|以后再说|先放一放)[。！! ]*$/.test(text.trim())?'deferred':null;
 if(!decision)return;
 const journal=new ReasoningJournal(db);
 transaction(db,()=>{
  const row=db.prepare("SELECT id,phase FROM reasoning_cases WHERE message=? AND phase IN ('submitted','deferred')").get(message);
  if(!row||row.phase===decision)return;
  const id=String(row.id);
  if(journal.move(id,row.phase as Phase,decision,now,{task,text})&&decision==='approved')
   journal.move(id,'approved','executing',now,{task});
 });
}
export function recordResult(db:DatabaseSync,task:string,status:string,now:Date){
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='reasoning_cases'").get())return;
 const row=db.prepare(`SELECT c.id FROM reasoning_cases c JOIN reasoning_events e ON c.id=e.case_id
 WHERE c.phase='executing' AND e.kind='executing' AND json_extract(e.data,'$.task')=? ORDER BY e.seq DESC LIMIT 1`).get(task);
 if(row)new ReasoningJournal(db).move(String(row.id),'executing',status==='done'?'review':'deferred',now,{task,status});
}
