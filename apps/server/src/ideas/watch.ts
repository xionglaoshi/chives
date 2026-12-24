import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {coverage} from './coverage.js';
import {calculate} from './trials.js';
import {AppError} from '../errors.js';

const id=z.uuid();
const command=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('follow'),trial:id}),
 z.strictObject({action:z.literal('watchList')}),
 z.strictObject({action:z.literal('watchEdit'),watch:id,label:z.string().trim().min(1).max(50),enabled:z.boolean()}),
 z.strictObject({action:z.literal('unfollow'),watch:id})
]);
export class IdeaWatch {
 constructor(private db:DatabaseSync,private root:string,private daily:string,private closed:()=>string[]){
   db.exec(`CREATE TABLE IF NOT EXISTS idea_watch(
     watch TEXT PRIMARY KEY,trial TEXT UNIQUE REFERENCES idea_trials(trial) ON DELETE CASCADE,
     label TEXT NOT NULL,enabled INTEGER NOT NULL,cursor TEXT NOT NULL,epoch TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS idea_notes(
     watch TEXT REFERENCES idea_watch(watch) ON DELETE CASCADE,day TEXT,code TEXT,kind TEXT,detail TEXT,
     PRIMARY KEY(watch,day,code,kind))`);
 }
 handle(owner:string,raw:unknown){
   const req=command.safeParse(raw);
   if(!req.success)throw new AppError(400,'idea_watch','请检查任务名称和操作。');
   const p=req.data;
   const today=this.closed().at(-1);
   if(p.action==='follow'){
     if(!today)throw new AppError(409,'idea_day','缺少本机日历。');
     const t=this.db.prepare('SELECT t.settings,d.body FROM idea_trials t JOIN idea_drafts d ON t.id=d.id AND t.revision=d.revision AND t.owner=d.owner WHERE t.owner=? AND t.trial=? AND t.revealed IS NOT NULL').get(owner,p.trial);
     if(!t)throw new AppError(404,'idea_watch','请先揭晓试算。');
     const s=JSON.parse(String(t.settings));
     if(coverage(JSON.parse(String(t.body))).length)throw new AppError(422,'idea_coverage','请单独保存可完整验证的日线条件再跟踪。');
     if(s.vote)throw new AppError(422,'idea_vote','组合研究暂不支持提醒。');
     this.db.prepare('INSERT OR IGNORE INTO idea_watch VALUES(?,?,?,1,?,?)').run(randomUUID(),p.trial,
       '观点观察 · '+s.codes.length+' 只 · '+s.window+' 日回看',today,randomUUID());
   }else if(p.action!=='watchList'){
     const row=this.db.prepare('SELECT w.* FROM idea_watch w JOIN idea_trials t USING(trial) WHERE t.owner=? AND watch=?').get(owner,p.watch);
     if(!row)throw new AppError(404,'idea_watch','观察任务不存在。');
     if(p.action==='unfollow')this.db.prepare('DELETE FROM idea_watch WHERE watch=?').run(p.watch);
     else this.db.prepare('UPDATE idea_watch SET label=?,enabled=?,cursor=?,epoch=? WHERE watch=?')
       .run(p.label,+p.enabled,!row.enabled&&p.enabled&&today?today:row.cursor!,randomUUID(),p.watch);
   }
   const notes=this.db.prepare('SELECT day,code,kind,detail FROM idea_notes WHERE watch=? ORDER BY day DESC,code LIMIT 50');
   return {items:this.db.prepare('SELECT w.*,t.id,t.settings FROM idea_watch w JOIN idea_trials t USING(trial) WHERE t.owner=?').all(owner)
     .map(({epoch,settings,...w})=>({...w,rule:JSON.parse(String(settings)).rule,notes:notes.all(w.watch!)}))};
 }
 async tick(owner:string){
   const days=this.closed();
   const rows=this.db.prepare('SELECT w.*,t.settings FROM idea_watch w JOIN idea_trials t USING(trial) WHERE owner=? AND enabled=1').all(owner);
   const positions=new Map(days.map((day,i)=>[day,i]));
   const triggers=this.db.prepare("SELECT day,code FROM idea_notes WHERE watch=? AND kind='新触发' AND day<=? ORDER BY day");
   const reviewed=this.db.prepare("SELECT 1 FROM idea_notes WHERE watch=? AND day=? AND code=? AND kind='到期回看'");
   for(const w of rows){
     const s=JSON.parse(String(w.settings));
     // A pause skips new observations, but an already-issued signal still
     // deserves its original maturity date. Never slide the quote window.
     let i=days.findIndex(day=>day>String(w.cursor));
     let catchup=false;
     for(const n of triggers.iterate(w.watch!,w.cursor!)){
       const start=positions.get(String(n.day));
       if(start===undefined)continue;
       const due=start+Number(s.window);
       if(due>=days.length||days[due]!>String(w.cursor))break;
       if(!reviewed.get(w.watch!,days[due]!,n.code!)){
         i=due;catchup=true;break;
       }
     }
     if(i<0)continue;
     const day=days[i]!;
     const start=days[Math.max(0,i-s.window-1)]!;
     const entries:string[][]=[];
     try{
       const result=await calculate(this.root,this.daily,{...s,start,end:day},new AbortController().signal);
       // A closing bell may precede the local daily bar import.
       if(i===days.length-1&&!result.audit.some(b=>b.date===day&&b.close!=null))throw Error('pending daily bars');
       const previous=new Map(result.audit.filter(b=>b.date===days[i-1]).map(b=>[b.code,b]));
       const passes=(b:typeof result.audit[number])=>b.base.every(c=>c.passed)&&b.filters.every(c=>c.passed);
       if(!catchup)for(const b of result.audit.filter(b=>b.date===day)){
         const prior=previous.get(b.code);
         if([...b.base,...b.filters].some(c=>c.passed==null))entries.push([b.code,'未能执行','缺少日线或指标']);
         else if(passes(b)&&b.reason==='新信号')entries.push([b.code,'新触发',JSON.stringify([...b.base,...b.filters])]);
         else if(!passes(b)&&prior&&passes(prior))entries.push([b.code,'条件失效','基础条件或筛选条件不再满足']);
       }
       const due=days[i-s.window];
       if(due)for(const n of this.db.prepare("SELECT code FROM idea_notes WHERE watch=? AND day=? AND kind='新触发'").all(w.watch!,due)){
         const bars=result.audit.filter(b=>b.code===n.code);
         const a=bars.find(b=>b.date===days[i-s.window+1]),b=bars.find(b=>b.date===day);
         entries.push([String(n.code),'到期回看',due+' 信号 · '+(a?.open&&a.factor&&b?.close&&b.factor?
           ((b.close*b.factor/(a.open*a.factor)-1)*100).toFixed(2)+'%（未计费）':'缺少窗口报价')]);
       }
     }catch{
       this.db.prepare("INSERT OR IGNORE INTO idea_notes SELECT watch,?,'','未能执行','读取失败，将重试' FROM idea_watch WHERE watch=? AND epoch=?").run(day,w.watch!,w.epoch!);
       continue;
     }
     this.db.exec('BEGIN IMMEDIATE');
     try{
       const moved=this.db.prepare('UPDATE idea_watch SET cursor=? WHERE watch=? AND epoch=? AND cursor=? AND enabled=1')
         .run(catchup?w.cursor!:day,w.watch!,w.epoch!,w.cursor!);
       if(moved.changes)for(const [code,kind,detail] of entries)
         this.db.prepare('INSERT OR IGNORE INTO idea_notes VALUES(?,?,?,?,?)').run(w.watch!,day,code!,kind!,detail!);
       this.db.exec('COMMIT');
     }catch(e){this.db.exec('ROLLBACK');throw e;}
   }
 }
}
