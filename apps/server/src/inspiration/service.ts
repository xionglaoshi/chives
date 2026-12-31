import {recordRun} from '../settings/task-logs.js';
import {randomUUID} from "node:crypto";
import type {Store} from '../store/index.js';
import {transaction} from '../store/db.js';
import type {EventBus} from '../events/index.js';
import {toMessageDto,toTaskDto} from '../api/dto.js';
import type {NotificationService} from '../notifications/service.js';

import {advisorFocus,advisorHour,advisorSchedule,advisorTopics} from './advisor-topics.js';
import {meetingSeats} from '../api/meeting.js';
export const roles=meetingSeats;
export type Role=typeof roles[number];
export type Fact={id:string; at:string; text:string; url?:string; story?:string};
export type Brief={facts:Fact[]; context:unknown};
export type ModelCall=(role:Role|'editor',instructions:string,input:unknown)=>Promise<unknown>;
export type History={origin?:string;id:string;bot:string;title:string;body:string;subject:string;angle:string;claim?:string;facts:Fact[];at:string;slot?:number;schedule?:string};
type Options={daily?:string;roster?:()=>{id:string,name:string,role:string}[];allowed?:(role:string,group:string,id:string)=>boolean;store:Store;repo:string;now:()=>Date;active:(role:Role)=>boolean;
  brief:(bot:Role,at:Date)=>Promise<Brief>; call:ModelCall;persona:(bot:Role)=>string;
  notifications:NotificationService;bus:EventBus; dailyLimit?:number; advisorHourly?:boolean;tradingDay?:(day:string)=>boolean};
export const beijingDay=(at:Date)=>new Date(at.getTime()+8*3600000).toISOString().slice(0,10);
import {ReasoningJournal} from '../reasoning/journal.js';
import {ResearchTools} from '../reasoning/tools.js';
import {Researcher} from '../reasoning/research.js';
import {review,audit,type Draft as Candidate} from '../reasoning/review.js';
type Approved=Candidate&{scores:number[]};
export class ThinkingEngine{
 readonly journal:ReasoningJournal;
 private busy=false;
 private error='';
 constructor(private opt:Options&{cache:string}){
  this.journal=new ReasoningJournal(opt.store.db);
  opt.store.db.exec(`CREATE TABLE IF NOT EXISTS reasoning_outbox(id TEXT PRIMARY KEY REFERENCES reasoning_cases(id),day TEXT,owner TEXT,data TEXT);
   CREATE TABLE IF NOT EXISTS reasoning_reviews(id TEXT PRIMARY KEY,attempts INTEGER,at INTEGER);
   CREATE TABLE IF NOT EXISTS reasoning_budget(day TEXT,owner TEXT,attempts INTEGER,at INTEGER,PRIMARY KEY(day,owner))`);
 }
 status(){
  const db=this.opt.store.db,day=beijingDay(this.opt.now());
  const start=new Date(day+'T00:00:00+08:00').toISOString();
  const n=(sql:string,...params:string[])=>Number(db.prepare('SELECT count(*) n FROM '+sql).get(...params)?.n);
  const sentFilter=this.opt.advisorHourly?" AND json_extract(record,'$.schedule')=?":"";
  return {researching:n("reasoning_cases WHERE phase='researching' AND expires>?",this.opt.now().toISOString()),queued:n('reasoning_outbox WHERE day=?',day),
   sent:n("inspiration_log WHERE at>=? AND json_extract(record,'$.origin')='reasoning'"+sentFilter,start,...(this.opt.advisorHourly?[advisorSchedule]:[])),
   tools:n("reasoning_events WHERE kind='tool' AND at>=?",start),error:this.error};
 }
 enqueue(p:Approved,now:Date){
  this.opt.store.db.prepare('INSERT OR IGNORE INTO reasoning_outbox VALUES(?,?,?,?)').run(p.id,beijingDay(now),p.owner,JSON.stringify(p));
 }
 async tick(){
  if(this.busy)return;
  this.busy=true;
  try{await this.run();this.error='';}
  catch(e){this.error='研究暂未完成，请检查行情快照、模型连接和审核记录。';if(this.opt.advisorHourly)recordRun(this.opt.store,'advisor-service','suggestions',
    {at:this.opt.now().toISOString(),title:'整点研究未完成',detail:this.error});
   throw e;}
  finally{this.busy=false;}
 }
 private async run(){
  const o=this.opt,now=o.now(),day=beijingDay(now),db=o.store.db;
  const hour=new Date(+now+28800000).getUTCHours(),due=[8,11,15].filter(h=>hour>=h).length;
  const hourly=o.advisorHourly===true;
  if(hourly ? advisorHour(now,this.opt.tradingDay)===undefined : !due)return;
  const start=new Date(day+'T00:00:00+08:00').toISOString();
  transaction(db,()=>{
   for(const row of db.prepare("SELECT id FROM reasoning_cases WHERE phase='ready' AND updated<?").all(start))
    this.journal.move(String(row.id),'ready','archived',now,{reason:'跨日未发送，需新证据'});
   db.prepare('DELETE FROM reasoning_outbox WHERE day<?').run(day);
  });
  const history=db.prepare('SELECT record FROM inspiration_log ORDER BY at DESC LIMIT 500').all().map(r=>JSON.parse(String(r.record)) as History);
  const prior=history.map(h=>h.bot+' '+h.title+' '+(h.claim||h.body));
  if(hourly) {
    const recent=o.store.db.prepare('SELECT summary FROM technical_events WHERE created_at>=? AND delivered=1 ORDER BY created_at DESC LIMIT 20').all(start);
    prior.push(...recent.map(row=>String(row.summary)));
  }
  for(const r of db.prepare('SELECT data FROM reasoning_outbox WHERE day=?').all(day)){
   const item=JSON.parse(String(r.data)) as Approved;
   prior.push(item.owner+' '+item.title+' '+item.decision);
  }
  const batch:Candidate[]=[];
  const failures:unknown[]=[];
  for(const owner of (o.roster?.().map(b=>b.id)??roles) as Role[]){
   if(!o.active(owner))continue;
   const sent=history.filter(h=>h.bot===owner&&h.at>=start&&(!hourly||h.schedule===advisorSchedule));
   const slot=hourly ? (sent.some(h=>h.slot===hour) ? 0 : hour)
     : sent.length<due?sent.length+1:([18,21].includes(hour)&&!sent.some(h=>h.slot===hour)&&sent.length<5?hour:0);
   if(!slot)continue;
   const queued=db.prepare('SELECT data FROM reasoning_outbox WHERE day=? AND owner=? ORDER BY rowid').all(day,owner).map(r=>JSON.parse(String(r.data)) as Approved);
   if(slot<=3&&queued.length){this.deliver(queued[0]!,now,slot);continue;}
   const resumable=db.prepare(`SELECT result FROM reasoning_cases WHERE owner=? AND phase='ready' AND updated BETWEEN ? AND ?
     AND id NOT IN (SELECT id FROM reasoning_outbox)
     AND id NOT IN (SELECT id FROM reasoning_reviews WHERE attempts>=3 OR at>?) ORDER BY updated LIMIT 5`).all(owner,start,now.toISOString(),+now-300000);
   if(resumable.length){batch.push(...resumable.map(r=>JSON.parse(String(r.result)) as Candidate));continue;}
   try{
   const budget=db.prepare('SELECT attempts,at FROM reasoning_budget WHERE day=? AND owner=?').get(day,owner);
   if(budget&&(Number(budget.at)>+now-600000||Number(budget.attempts)>=(hourly?20:8)))continue;
   const brief=await o.brief(owner,now);
   const facts=brief.facts.filter(f=>Date.parse(f.at)<=+now).map(f=>({source:f.url||f.id,subject:f.story||f.id,occurred:f.at,visible:now.toISOString(),text:f.text}));
   const fresh=facts.filter(f=>Date.parse(f.occurred)>Date.parse(sent[0]?.at??start)&&!db.prepare('SELECT 1 FROM reasoning_facts WHERE json_extract(data,\'$.text\')=?').get(f.text));
   if(!hourly&&slot>3&&!fresh.length)continue;
   db.prepare('INSERT INTO reasoning_budget VALUES(?,?,1,?) ON CONFLICT(day,owner) DO UPDATE SET attempts=attempts+1,at=excluded.at').run(day,owner,+now);
   const tools=new ResearchTools(o.cache,(group,id)=>(o.allowed?.(owner,group,id)??true)&&!(o.store.settings.get<string[]>('capabilities/disabled-v1')??[]).includes(group+'/'+id),o.daily);
   try{
    const feedback=db.prepare(`SELECT c.assignment,e.data FROM reasoning_events e JOIN reasoning_cases c ON c.id=e.case_id
     WHERE c.owner=? AND e.kind='archived' AND e.at>=? ORDER BY e.seq DESC LIMIT 8`).all(owner,start);
    const worker=new Researcher(this.journal,tools,o.call,o.repo,o.roster?()=>o.roster!().filter(b=>b.id===owner||o.allowed?.(owner,'tools','delegate')!==false):undefined,o.persona);
    batch.push(...await worker.batch(owner,now,prior,!hourly&&slot>3?fresh:facts,{
      context:brief.context,feedback,preferences:o.store.settings.get('inspiration/preferences/'+owner),slot,
      ...(hourly?{focus:advisorFocus[hour-9],topics:advisorTopics}:{}),
    },hourly?2:slot>3?1:5,()=>o.active(owner)&&beijingDay(o.now())===day&&(!hourly||advisorHour(o.now(),o.tradingDay)===hour)));
   }finally{tools.close();}
   }catch(error){failures.push(error);}
  }
  if(!batch.length||!o.active('advisor')){
   if(failures.length)throw new AggregateError(failures,'部分岗位研究未完成');
   return;
  }
  transaction(db,()=>{
   for(const item of batch)db.prepare('INSERT INTO reasoning_reviews VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET attempts=attempts+1,at=excluded.at').run(item.id,+now);
  });
  const reasons=new Map<string,string>();
  const selected=await review(o.call,batch,prior,reasons);
  if(!o.active('advisor'))return;
  const rejected=await audit(o.call,selected,prior);
  const score=(id:string)=>selected.find(p=>p.id===id)?.scores.reduce((a,b)=>a+b,0)??0;
  for(const row of batch.sort((a,b)=>score(b.id)-score(a.id))){
   const p=selected.find(x=>x.id===row.id);
   const veto=rejected.find(v=>selected[v.i]?.id===row.id);
   if(!o.active(row.owner))continue;
   if(!p||veto||beijingDay(o.now())!==day){this.journal.move(row.id,'ready','archived',o.now(),{reason:veto?.reason??reasons.get(row.id)??'已跨日'});continue;}
   if(hourly){
    if(advisorHour(o.now(),o.tradingDay)!==hour || !this.deliver(p,o.now(),hour)) {
     this.journal.move(p.id,'ready','archived',o.now(),{reason:'此时段已结束或已有建议'});
    }
    continue;
   }
   const count=history.filter(h=>h.bot===row.owner&&h.at>=start).length;
   if(count<due){
    const queued=Number(db.prepare('SELECT count(*) n FROM reasoning_outbox WHERE owner=? AND day=?').get(p.owner,day)?.n);
    if(count+queued<3)this.enqueue(p,now);
    else this.journal.move(p.id,'ready','archived',o.now(),{reason:'常规时段已满，晚间须有新增依据'});
   }
   else if(!p.evidence||Date.parse(p.evidence.occurred)<=Date.parse(history.find(h=>h.bot===p.owner)?.at??start)||p.scores[5]!<9||!this.deliver(p,o.now(),hour))this.journal.move(p.id,'ready','archived',o.now(),{reason:!p.evidence?'晚间追加缺少可核实的新增依据':p.scores[5]!<9?'晚间时效评分不足 9 分':'依据未晚于上次提交或该时段已提交'});
  }
  if(failures.length)throw new AggregateError(failures,'部分岗位研究未完成');
 }
 deliver(p:Approved,now:Date,slot:number){
  const at=now.toISOString(),origin='reasoning';
  const d={bot:p.owner,title:p.title,body:p.body,claim:p.decision,subject:p.receipt.query.code,angle:p.receipt.query.tool,
   facts:p.receipt.source.map((source):Fact=>({id:p.id,at,text:source}))};
    if(p.evidence)d.facts.push({id:p.id,at:p.evidence.occurred,text:p.evidence.text,...(/^https?:\/\//.test(p.evidence.source)?{url:p.evidence.source}:{})});
    const {store,bus,notifications}=this.opt;
    const refs=d.facts.filter(f=>f.url&&/^https?:\/\//i.test(f.url)).map((f,i)=>'[来源'+(i+1)+']('+encodeURI(f.url!).replaceAll(')','%29')+')');
    const content=[d.body,...(refs.length?[refs.join(' · ')]:[])].join('\n\n');
    const result=transaction(store.db,()=>{
      if(slot!==undefined){
        const start=Date.parse(beijingDay(new Date(at))+'T00:00:00+08:00');
        const receipts=store.db.prepare("SELECT json_extract(record,'$.slot') slot,json_extract(record,'$.schedule') schedule FROM inspiration_log WHERE bot=? AND at>=? AND at<?")
          .all(d.bot,new Date(start).toISOString(),new Date(start+86400000).toISOString());
        if(this.opt.advisorHourly) {
          if(d.bot!=='advisor'||advisorHour(now,this.opt.tradingDay)!==slot||receipts.some(r=>r.slot===slot&&r.schedule===advisorSchedule))return;
        } else if(receipts.length>=5||receipts.some(r=>r.slot===slot)||slot<=3&&receipts.length>=slot)return;
      }
      const task=store.tasks.create({botId:d.bot,startedAt:at,origin:'inspiration',title:d.title,brief:d.claim});
      const message=store.messages.append({id:randomUUID(),taskId:task.id,botId:d.bot,role:'bot',kind:'text',content,
        meta:{source:'inspiration',adviceOrigin:origin,angle:d.angle,evidence:d.facts},createdAt:at});
      const finished=store.tasks.finish(task.id,'done',at);
      const record={origin,...(this.opt.advisorHourly?{schedule:advisorSchedule}:{}),...(slot!==undefined?{slot}:{}),id:message.id,bot:d.bot,angle:d.angle,subject:d.subject,claim:d.claim,title:d.title,body:d.body,facts:d.facts,at};
      store.db.prepare('INSERT INTO inspiration_log(id,at,bot,task_id,record) VALUES(?,?,?,?,?)')
        .run(message.id,at,d.bot,task.id,JSON.stringify(record));
      const notice=store.notifications.add({id:'inspiration:'+message.id,taskId:task.id,messageId:message.id,botId:d.bot,
        title:d.title,body:d.body,level:'info',inboxKind:'inspiration',createdAt:at});
      if(!this.journal.move(p.id,"ready","submitted",new Date(at),message.id))throw Error("研究事项已提交或过期");
      store.db.prepare("DELETE FROM reasoning_outbox WHERE id=?").run(p.id);
      return {record,message,finished,notice};
    });
    if(!result)return;
    bus.publish({type:'task.updated',botId:d.bot,taskId:result.finished.id,task:toTaskDto(result.finished)});
    bus.publish({type:'message.created',botId:d.bot,taskId:result.finished.id,message:toMessageDto(result.message)});
    if(result.notice)notifications.publishCreated(result.notice);
    return result.record;
  }
}
