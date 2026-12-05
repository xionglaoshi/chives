import {createHash,randomUUID} from 'node:crypto';
import type {Store} from '../store/index.js';
import type {SessionIdentity} from './tokens.js';
import {transaction} from '../store/db.js';
export class CollaborationReceipts{
 constructor(readonly store:Store){
  store.db.exec(`CREATE TABLE IF NOT EXISTS collaboration_receipts(
   child TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
   version TEXT NOT NULL,nonce TEXT NOT NULL,read_at TEXT NOT NULL,decision TEXT,reason TEXT,quote TEXT,decided_at TEXT,
   revision TEXT,PRIMARY KEY(child,version));
   CREATE INDEX IF NOT EXISTS collaboration_parent ON collaboration_receipts(parent);`);
 }
 process(identity:SessionIdentity,input:Record<string,unknown>,now:Date){
  const {store}=this;
  const parent=store.tasks.get(identity.taskId),child=store.tasks.get(String(input.id));
  if(!parent||parent.status!=='running'||parent.botId!==identity.botId||parent.depth!==identity.depth||
   !child?.delegated||child.parentTaskId!==parent.id)throw Error('仅当前主任务可以读取直接协作成果');
  if(child.status!=='done')throw Error('协作成果尚不可验收');
  const message=store.messages.listByTask(child.id).reverse().find(m=>m.role==='bot'&&m.kind==='text'&&m.content.trim());
  if(!message)throw Error('协作方未交付正文');
  const version=createHash('sha256').update(message.id+'\n'+message.content).digest('hex');
  const at=now.toISOString();
  return transaction(store.db,()=>{
   const get=()=>store.db.prepare('SELECT * FROM collaboration_receipts WHERE child=? AND version=?').get(child.id,version);
   if(input.action==='read'){
    store.db.prepare('INSERT OR IGNORE INTO collaboration_receipts(child,parent,version,nonce,read_at) VALUES(?,?,?,?,?)').run(child.id,parent.id,version,randomUUID(),at);
    return {id:child.id,bot:child.botId,version,nonce:String(get()!.nonce),reply:message.content,tools:store.toolEvents.listByTask(child.id).map(t=>t.title)};
   }
   const row=get();
   if(!row||input.version!==version||input.nonce!==row.nonce)throw Error('请先读回本版完整成果');
   const {action,reason,quote}=input;
   if(action!=='accept'&&action!=='reject'&&action!=='return'&&action!=='clarify')throw Error('不支持的验收动作');
   if(typeof reason!=='string'||reason.trim().length<5||reason.length>1600)throw Error('请说明具体处理依据');
   if(typeof quote!=='string'||quote.trim().length<6||!message.content.includes(quote))throw Error('请逐字引用协作成果中的关键依据');
   if(row.decision)throw Error('该版本已处理，不得重复验收');
   store.db.prepare('UPDATE collaboration_receipts SET decision=?,reason=?,quote=?,decided_at=? WHERE child=? AND version=?')
    .run(action,reason,quote,at,child.id,version);
   return {id:child.id,version,decision:action,reason,quote};
  });
 }
}
