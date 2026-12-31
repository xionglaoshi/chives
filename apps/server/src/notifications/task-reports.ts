import {createHash} from 'node:crypto';
import type {Store} from '../store/index.js';
import {transaction} from '../store/db.js';
import type {EventBus} from '../events/index.js';
import {toMessageDto,toTaskDto} from '../api/dto.js';
import type {Channels} from '../settings/channels.js';

type Transport=Pick<Channels,'reportTargets'|'sendReport'>;
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const sources=new Set(['routine','alert','technical','inspiration','task-report','handoff']);

// The timeline owns the text. Only references and an opaque recipient binding go into the outbox.
export class TaskReports {
  private active=new Map<string,Promise<void>>();
  private unsubscribe:()=>void;
  private stopped=false;
  constructor(private store:Store,private bus:EventBus,private transport:Transport,private now:()=>Date){
    store.db.exec(`CREATE TABLE IF NOT EXISTS task_channel_reports(
      message TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, channel TEXT NOT NULL,
      binding TEXT NOT NULL, state TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(message,channel));
      CREATE INDEX IF NOT EXISTS task_report_queue ON task_channel_reports(channel,state);`);
    this.unsubscribe=bus.subscribe(event=>{
      if(event.type==='task.updated'&&['done','failed'].includes(event.task.status)&&event.botId==='advisor'){
        const task=store.tasks.get(event.task.id);
        if(!task||task.botId!=='advisor'||task.delegated||!sources.has(task.origin??''))return;
        const rows=store.messages.listByTask(task.id);
        // Follow-ups in the same segment belong to the user, not to the scheduled run.
        if(rows.some(m=>m.role==='user'))return;
        const final=rows.findLast(m=>m.role==='bot'&&['text','deliverable'].includes(m.kind)&&m.content.trim());
        if(event.task.status==='done'&&final)this.enqueue(final.id);
        else if(task.origin==='technical'||task.origin==='alert'){
          const signal=rows.find(m=>m.kind==='proactive')?.meta?.signal;
          const summary=typeof signal==='string'?signal:task.title;
          if(summary)this.post('advisor','watch-fallback/'+task.id,'盯盘触发',summary+'\n本次分析未完成，先报已触发的信号。');
        }
      }
      if(event.type==='message.created'&&event.botId==='advisor'&&event.message.kind==='notice'){
        const row=store.messages.get(event.message.id);
        if(row?.role==='system'&&row.meta?.watchId&&['auto_analysis_disabled','watch_sync_error'].includes(String(row.meta.code)))this.enqueue(row.id);
      }
      if(event.type==='notification.created'&&event.botId==='advisor'){
        const n=event.notification;
        if(n.inboxKind==='system'&&['system:surge.daily','system:surge.signals'].includes(n.taskId))
          this.post('advisor',n.id,n.title,n.body);
        // Explicit assignments have a completion receipt. A reply to an inbound channel
        // message is already sent by the inbox, and must never be echoed to other channels.
        if(n.inboxKind!=='completion'||!n.id.startsWith('completed:')||!n.messageId)return;
        const task=store.tasks.get(n.taskId);
        if(!task||task.delegated||task.botId!=='advisor'||task.origin==='archive-report')return;
        const user=store.messages.listByTask(task.id).findLast(m=>m.role==='user');
        if(user&&!/^(weixin|telegram)-/.test(user.id)&&
           (store.settings.get('completionRequest/'+user.id)||/^\s*(交办|一次性任务|任务委托)[：:，\s]/.test(user.content)))this.enqueue(n.messageId);
      }
    });
  }

  // Background services without an orchestrator turn still need a real, closed chat segment.
  post(botId:string,key:string,title:string,body:string){
    const {store,bus}=this,at=this.now().toISOString(),id='task-report:'+hash(JSON.stringify([botId,key]));
    const result=transaction(store.db,()=>{
      if(store.messages.get(id))return;
      const t=store.tasks.create({botId,title,startedAt:at,origin:'task-report'});
      const row=store.messages.append({id,botId,taskId:t.id,role:'bot',kind:'text',content:body.startsWith(title)?body:title+'\n\n'+body,
        createdAt:at,meta:{source:'task-report'}});
      const task=store.tasks.finish(t.id,'done',at);
      store.db.prepare('UPDATE tasks SET closed_at=? WHERE id=?').run(at,t.id);
      return {row,task:{...task,closedAt:at}};
    });
    if(!result)return;
    const {task,row}=result;
    bus.publish({type:'message.created',botId,taskId:task.id,message:toMessageDto(row)});
    bus.publish({type:'task.updated',botId,taskId:task.id,task:toTaskDto(task)});
  }
  private enqueue(message:string){
    const row=this.store.messages.get(message);
    if(row?.botId!=='advisor'||!row.content.trim())return;
    for(const {id,binding} of this.transport.reportTargets()){
      this.store.db.prepare('INSERT OR IGNORE INTO task_channel_reports VALUES(?,?,?,?,?)')
        .run(message,id,binding,'queued',this.now().toISOString());
      this.wake(id);
    }
  }
  resume(){
    // An interrupted network call may already have reached the recipient. Do not retry blindly.
    this.store.db.exec("UPDATE task_channel_reports SET state='unknown' WHERE state='sending'");
    for(const row of this.store.db.prepare("SELECT DISTINCT channel FROM task_channel_reports WHERE state='queued'").all())this.wake(String(row.channel));
  }
  private wake(id:string){
    if(this.stopped||this.active.has(id))return;
    const p=Promise.resolve().then(()=>this.drain(id)).then(()=>{
      this.active.delete(id);
      if(!this.stopped&&this.next(id))this.wake(id);
    }).catch(()=>{this.active.delete(id);console.warn('[task-reports] 待核对投递记录',id);});
    this.active.set(id,p);
  }
  private next(id:string){
    return this.store.db.prepare("SELECT message,binding FROM task_channel_reports WHERE channel=? AND state='queued' ORDER BY rowid LIMIT 1").get(id);
  }
  private async drain(id:string){
    while(!this.stopped){
      const pending=this.next(id);if(!pending)return;
      const message=String(pending.message),binding=String(pending.binding);
      const set=(state:string)=>this.store.db.prepare('UPDATE task_channel_reports SET state=?,updated=? WHERE message=? AND channel=?')
        .run(state,this.now().toISOString(),message,id);
      const row=this.store.messages.get(message);
      if(!row||row.botId!=='advisor'||!this.transport.reportTargets().some(t=>t.id===id&&t.binding===binding)){
        set('skipped');continue;
      }
      const task=row.taskId&&row.role==='bot'?this.store.tasks.get(row.taskId):undefined;
      const title=task?.title?.trim();
      const signal=task?.origin==='technical'?this.store.messages.listByTask(task.id).find(m=>m.kind==='proactive')?.meta?.signal:null;
      const body=[title&&!row.content.startsWith(title)?title:'',typeof signal==='string'&&!row.content.includes(signal)?signal:'',row.content].filter(Boolean).join('\n\n');
      set('sending');
      let state='unknown';
      try{state=await this.transport.sendReport(id,binding,hash(message),body);}
      catch{console.warn('[task-reports] 通讯频道未确认',id);}
      if(!this.stopped)set(state);
    }
  }
  async idle(){while(this.active.size)await Promise.all(this.active.values());}
  stop(){this.unsubscribe();this.stopped=true;}
}
