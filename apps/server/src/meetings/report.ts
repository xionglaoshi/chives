import type {Meeting} from '../api/meeting.js';
import {toMessageDto,toTaskDto} from '../api/dto.js';
import type {EventBus} from '../events/index.js';
import {adviceSummary} from '../notifications/advice.js';
import type {NotificationService} from '../notifications/service.js';
import {transaction} from '../store/db.js';
import type {Store} from '../store/index.js';

export function publishMeetingMinutes(store:Store,bus:EventBus,notifications:NotificationService,m:Meeting,archive:string){
  const last=m.rounds.at(-1);
  if(m.phase!=='closed'||!last||!m.end||!m.conclusion.trim())throw Error('仅已归档的有效会议可投递纪要');
  const id='meeting-minutes:'+m.id+':'+last.id, messageId=id+':message';
  // A continued meeting has a new last round. Retries, repeated clicks and recovery reuse the same receipt.
  if(store.notifications.get('completed:'+id))return;
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(m.resumedAt||m.at)).replaceAll('-','');
  const topic=m.topic.trim().replace(/[。？！?！\s]+$/u,'');
  const title=day+(topic||'讨论')+'会议纪要';
  // The compressed recovery comment is private machine data. Every character of the visible Markdown is copied.
  const content=archive.replace(/\n\n<!-- chives-meeting-v1 [A-Za-z0-9+/=]+ -->\n$/u,'\n');
  const summary=adviceSummary(m.conclusion);
  const {message,task,notice}=transaction(store.db,()=>{
    store.tasks.create({id,botId:'advisor',origin:'meeting-minutes',title,startedAt:m.resumedAt||m.at});
    const message=store.messages.append({id:messageId,botId:'advisor',taskId:id,role:'bot',kind:'text',content,createdAt:m.end,
      meta:{source:'meeting-minutes',meetingId:m.id,lastRound:last.id,closedAt:m.end,reportSummary:summary}});
    store.tasks.finish(id,'done',m.end);
    store.tasks.markClosed(id,m.end);
    const task=store.tasks.get(id)!;
    const notice=store.notifications.add({id:'completed:'+id,botId:'advisor',taskId:id,messageId,title,body:summary,level:'info',inboxKind:'completion',createdAt:m.end});
    return {task,message,notice};
  });
  bus.publish({type:'task.updated',botId:'advisor',taskId:id,task:toTaskDto(task)});
  bus.publish({type:'message.created',botId:'advisor',taskId:id,message:toMessageDto(message)});
  notifications.publishCreated(notice);
}
