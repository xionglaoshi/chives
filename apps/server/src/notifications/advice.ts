import type {Store} from '../store/index.js';
import {transaction} from '../store/db.js';
import type {AdviceItem} from '../api/protocol.js';

export function adviceSummary(s:string){
 const plain=s.replace(/!?(?:\[([^\]]*)\])\([^)]*\)/gu,'$1').replace(/(?:^|\n)\s*(?:#{1,6}|>|[-*])\s*/gu,' ').replace(/[*_`|]/gu,'').replace(/\s+/gu,' ').trim();
 const chars=Array.from(plain);return chars.length>50?chars.slice(0,49).join('')+'…':plain;
}
// The legacy view unions condition reports into advice. Keep those in Watch for MMO,
 // including previously delivered rows, without marking them read.
const visible=`(a.botId!='advisor' OR a.kind='inspiration' OR (
 NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=m.task_id AND t.origin='technical')
 AND NOT EXISTS(SELECT 1 FROM messages src WHERE src.task_id=m.task_id AND json_extract(src.meta,'$.source')='cn-watch')
 AND NOT EXISTS(SELECT 1 FROM watch_inbox w WHERE w.botId=a.botId AND (w.messageId=a.messageId OR w.taskId=m.task_id))))`;
export function listAdvice(store:Store,bot:string,limit:number,now=new Date()){
 const start=Math.floor((+now+28800000)/86400000)*86400000-28800000;
 const today=store.db.prepare(`SELECT l.id,l.at,json_extract(l.record,'$.title') title,m.content
 FROM inspiration_log l JOIN messages m ON m.id=l.id WHERE l.bot=? AND l.at>=? AND l.at<? ORDER BY l.at DESC,l.id DESC`)
 .all(bot,new Date(start).toISOString(),new Date(start+86400000).toISOString())
 .map(r=>({messageId:String(r.id),title:String(r.title),summary:adviceSummary(String(r.content)),kind:'inspiration',createdAt:String(r.at)} satisfies AdviceItem));
 const rows=store.db.prepare(`SELECT a.messageId,a.title,CASE WHEN json_extract(m.meta,'$.source')='meeting-minutes' THEN json_extract(m.meta,'$.reportSummary') ELSE a.content END AS content,
 a.kind,a.createdAt FROM advice_items a JOIN messages m ON m.id=a.messageId WHERE a.botId=? AND ${visible}
 AND NOT EXISTS(SELECT 1 FROM advice_reads r WHERE r.message_id=a.messageId) GROUP BY a.messageId ORDER BY a.createdAt DESC,a.messageId DESC LIMIT ?`).all(bot,limit+1);
 return {today,entries:rows.slice(0,limit).map(r=>({messageId:String(r.messageId),title:String(r.title),summary:adviceSummary(String(r.content)),kind:String(r.kind),createdAt:String(r.createdAt)} satisfies AdviceItem)),more:rows.length>limit};
}
export function confirmAdvice(store:Store,bot:string,id:string,at:string){
 if(!store.db.prepare(`SELECT 1 FROM advice_items a JOIN messages m ON m.id=a.messageId WHERE a.botId=? AND a.messageId=? AND ${visible} LIMIT 1`).get(bot,id))return false;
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
   store.tasks.create({id,botId:'advisor',title,origin:'archive-report',startedAt:at});
   store.messages.append({id:msg,botId:'advisor',taskId:id,role:'bot',kind:'text',content:body,createdAt:at});
   store.tasks.finish(id,'done',at);
  }
  return {taskId:id,messageId:msg};
 });
}
