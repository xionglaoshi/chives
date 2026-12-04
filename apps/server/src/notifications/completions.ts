import type {EventBus} from '../events/index.js';
import type {NotificationService} from './service.js';
import type {Store} from '../store/index.js';

// There can be several user turns in one task segment. Bind the receipt to the
// particular assignment so a subsequent conversational reply cannot repeat it.
export function subscribeTaskCompletions(bus:EventBus,store:Store,notifications:NotificationService,hired:(id:string)=>boolean){
  return bus.subscribe(event=>{
    if(event.type!=='task.updated'||event.task.status!=='done')return;
    const task=store.tasks.get(event.task.id);
    if(!task||task.delegated||!hired(task.botId)||!['ceo','cio','cro','analyst','trader'].includes(task.botId))return;
    const messages=store.messages.listByTask(task.id);
    const userIndex=messages.findLastIndex(m=>m.role==='user');
    const user=messages[userIndex], result=messages.slice(userIndex+1).findLast(m=>m.role==='bot'&&(m.kind==='text'||m.kind==='deliverable')&&m.content.trim());
    // A price-rule report already has a home in the watch inbox. Identify its producer, regardless of bot.
    if(!user&&(task.origin==='technical'||messages.some(m=>m.meta?.source==='cn-watch')||
      store.db.prepare("SELECT 1 FROM watch_events WHERE task_id=? AND kind IN ('triggered','trigger_queued') LIMIT 1").get(task.id)))return;
    if(user&&!result)return;
    const assigned=user&&store.settings.get<string>('completionRequest/'+user.id);
    if(user){
      // The accepting bot owns the completion. A transfer receipt is not a result.
      if(store.db.prepare('SELECT 1 FROM desk_handoffs WHERE source_message=? LIMIT 1').get(user.id))return;
      const file=messages.slice(userIndex+1).some(m=>m.role==='bot'&&m.kind==='deliverable');
      const explicit=/^\s*(?:交办|一次性任务|任务委托)[：:，\s]|(?:做好|做完|完成|处理完|整理好|写好|查完|出结果)(?:以后|之后|后|了)?(?:请|再|记得)?(?:通知|提醒|告诉)我/.test(user.content);
      if(!assigned&&!file&&!explicit)return;
    }else if(!['routine','alert','handoff'].includes(task.origin??''))return;
    const title=(assigned||(user?user.content:task.title)||'任务结果').trim().slice(0,80);
    notifications.completed(user?task.id+':'+user.id:task.id,task.botId,task.id,title,
      (user||task.origin==='handoff'?'交办事项':task.origin==='routine'?'计划任务':'条件任务')+'已完成，点击查看结果。',result?.id??null);
  });
}
