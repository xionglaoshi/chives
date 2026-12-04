import type {Store} from '../store/index.js';
import {transaction} from '../store/db.js';
import type {AdviceItem} from '../api/protocol.js';

export function adviceSummary(s:string){
 const plain=s.replace(/!?(?:\[([^\]]*)\])\([^)]*\)/gu,'$1').replace(/(?:^|\n)\s*(?:#{1,6}|>|[-*])\s*/gu,' ').replace(/[*_`|]/gu,'').replace(/\s+/gu,' ').trim();
 const chars=Array.from(plain);return chars.length>50?chars.slice(0,49).join('')+'…':plain;
}
export function listAdvice(store:Store,bot:string,limit:number){
 const rows=store.db.prepare(`SELECT a.messageId,a.title,CASE WHEN json_extract(m.meta,'$.source')='meeting-minutes' THEN json_extract(m.meta,'$.reportSummary') ELSE a.content END AS content,
 a.kind,a.createdAt FROM advice_items a JOIN messages m ON m.id=a.messageId WHERE a.botId=?
 AND NOT EXISTS(SELECT 1 FROM advice_reads r WHERE r.message_id=a.messageId) GROUP BY a.messageId ORDER BY a.createdAt DESC,a.messageId DESC LIMIT ?`).all(bot,limit+1);
 return {entries:rows.slice(0,limit).map(r=>({messageId:String(r.messageId),title:String(r.title),summary:adviceSummary(String(r.content)),kind:String(r.kind),createdAt:String(r.createdAt)} satisfies AdviceItem)),more:rows.length>limit};
}
export function confirmAdvice(store:Store,bot:string,id:string,at:string){
 if(!store.db.prepare('SELECT 1 FROM advice_items WHERE botId=? AND messageId=? LIMIT 1').get(bot,id))return false;
 return transaction(store.db,()=>{
  store.db.prepare('INSERT OR IGNORE INTO advice_reads(message_id,read_at) VALUES(?,?)').run(id,at);
  store.db.prepare("UPDATE notifications SET read_at=? WHERE bot_id=? AND message_id=? AND read_at IS NULL AND inbox_kind IN ('completion','inspiration')").run(at,bot,id);
  store.db.prepare("INSERT OR IGNORE INTO watch_inbox_reads(id,read_at) SELECT id,? FROM watch_inbox WHERE kind='condition' AND botId=? AND messageId=?").run(at,bot,id);
  return true;
 });
}
// Old daily archive receipts pointed to a settings tab and had no conversation body.
export function archiveReport(store:Store,title:string,body:string,day:string,at:string){
 const id='archive-report:'+day,msg=id+':message';
 return transaction(store.db,()=>{
  if(!store.messages.get(msg)){
   store.tasks.create({id,botId:'ceo',title,origin:'archive-report',startedAt:at});
   store.messages.append({id:msg,botId:'ceo',taskId:id,role:'bot',kind:'text',content:body,createdAt:at});
   store.tasks.finish(id,'done',at);
  }
  return {taskId:id,messageId:msg};
 });
}
