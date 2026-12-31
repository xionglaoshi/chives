import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Store} from '../src/store/index.js';
import {EventBus} from '../src/events/index.js';
import {toMessageDto,toTaskDto} from '../src/api/dto.js';
import {TaskReports} from '../src/notifications/task-reports.js';
import {NotificationService} from '../src/notifications/service.js';
import {Channels} from '../src/settings/channels.js';

let dir:string,store:Store,bus:EventBus,channels:Channels,reports:TaskReports;
const now=()=>new Date('2026-12-31T02:30:00Z'),at=now().toISOString();
function bind(id:string,extra:Record<string,unknown>={}){
 writeFileSync(join(dir,'secrets','channels',id+'.json'),JSON.stringify({enabled:true,verified:true,account:'fixture',key:'fixture',target:'self',paired:true,paired_target:'self',...extra}));
}
function run(origin:string,botId='advisor',user=false,delegated=false){
 const task=store.tasks.create({botId,startedAt:at,title:'任务标题',origin,delegated});
 const taskId=task.id;
 if(user)store.messages.append({id:'input-'+taskId,botId,taskId,role:'user',kind:'text',content:'私聊原文',createdAt:at});
 if(origin==='technical')store.messages.append({id:'radar-'+taskId,botId,taskId,role:'system',kind:'proactive',content:'技术盯盘',meta:{signal:'已核实价格 10 元'},createdAt:at});
 const result=store.messages.append({id:'reply-'+taskId,botId,taskId,role:'bot',kind:'text',content:'本次分析 '+origin,createdAt:at});
 const finished=store.tasks.finish(taskId,'done',at);
 const emit=()=>bus.publish({type:'task.updated',task:toTaskDto(finished),botId,taskId});
 emit();return {taskId,emit,result};
}
beforeEach(()=>{
 dir=mkdtempSync(join(tmpdir(),'channel-reports-'));
 mkdirSync(join(dir,'secrets','channels'),{recursive:true});
 store=Store.open(dir);bus=new EventBus();channels=new Channels(dir,dir,()=> '总顾问');
 reports=new TaskReports(store,bus,channels,now);
 bind('weixin');
});
afterEach(async()=>{await reports.idle();reports.stop();store.close();rmSync(dir,{recursive:true,force:true});});
it('sends all advisor task reports in order, independently of popup levels, exactly once per channel',async()=>{
 bind('telegram');bind('slack',{enabled:false});bind('discord',{verified:false});
 const send=vi.spyOn(channels,'sendReport').mockResolvedValue('sent');
 store.settings.set('proactive',{importantOnly:true,systemNotify:false,channelAdvice:false,browserNotify:false});
 const events=['technical','alert','routine','inspiration','handoff'].map(origin=>run(origin));
 for(const row of events)row.emit();
 const n=new NotificationService({store,bus,now});
 n.notify({botId:'advisor',taskId:events[0]!.taskId,title:'工具提醒',body:'非正式结果',level:'important'});
 reports.post('advisor','archive/day','客户档案','复核完成');
 reports.post('advisor','archive/day','客户档案','重复');
 reports.post('fund','weekly/id','每周策略复盘','维持当前版本');
 await reports.idle();
 expect(send).toHaveBeenCalledTimes(12);
 expect(send.mock.calls.filter(c=>c[0]==='weixin').map(c=>c[3].split('\n').at(-1))).toEqual(
  ['本次分析 technical','本次分析 alert','本次分析 routine','本次分析 inspiration','本次分析 handoff','复核完成']);
 expect(send.mock.calls[0]?.[3]).toContain('已核实价格');
 expect(store.db.prepare("SELECT content FROM messages WHERE bot_id='fund'").get()?.content).toContain('维持当前版本');
 expect(store.db.prepare("SELECT count(*) n FROM task_channel_reports WHERE state='sent'").get()?.n).toBe(12);
});
it('keeps ordinary and inbound chats, delegates, other Bots, and revoked recipients private',async()=>{
 const send=vi.spyOn(channels,'sendReport').mockResolvedValue('sent');
 run('routine','advisor',true);run('technical','other');run('routine','advisor',false,true);run('conversation');
 run('alert');bind('weixin',{target:'changed',paired_target:'changed'});
 await reports.idle();
 expect(send).not.toHaveBeenCalled();
 expect(store.db.prepare('SELECT state FROM task_channel_reports').get()?.state).toBe('skipped');
 bind('weixin',{target:'mismatch'});expect(channels.reportTargets()).toEqual([]);
});
it('recovers queued reports only and never rebroadcasts an ambiguous response',async()=>{
 const send=vi.spyOn(channels,'sendReport').mockResolvedValue('unknown');
 const event=run('technical');reports.stop();
 reports=new TaskReports(store,bus,channels,now);reports.resume();await reports.idle();
 event.emit();reports.resume();await reports.idle();
 expect(send).toHaveBeenCalledTimes(1);
 expect(store.db.prepare('SELECT state FROM task_channel_reports').get()?.state).toBe('unknown');
});
it('routes a watch trigger even without automatic analysis, but not a raw tool notice',async()=>{
 const send=vi.spyOn(channels,'sendReport').mockResolvedValue('sent');
 for(const code of ['auto_analysis_disabled','raw']){
  const m=store.messages.append({id:code,botId:'advisor',taskId:null,role:'system',kind:'notice',content:'盯盘已触发',createdAt:at,meta:{watchId:'w',code}});
  bus.publish({type:'message.created',message:toMessageDto(m),taskId:null,botId:'advisor'});
 }
 await reports.idle();expect(send).toHaveBeenCalledTimes(1);
});
it('keeps a confirmed technical signal if analysis fails, without sharing the failure trace',async()=>{
 const send=vi.spyOn(channels,'sendReport').mockResolvedValue('sent');
 const botId='advisor',t=store.tasks.create({botId,startedAt:at,origin:'technical',title:'信号'});
 store.messages.append({id:'signal',botId,taskId:t.id,role:'system',kind:'proactive',meta:{signal:'参考价 11 元'},content:'内部错误信息',createdAt:at});
 const task=toTaskDto(store.tasks.finish(t.id,'failed',at,'harness_unavailable'));
 for(let i=0;i<2;i++)bus.publish({type:'task.updated',botId,taskId:t.id,task});
 await reports.idle();
 expect(send).toHaveBeenCalledTimes(1);
 expect(send.mock.calls[0]?.[3]).toContain('参考价 11 元');
 expect(send.mock.calls[0]?.[3]).not.toContain('内部错误信息');
});
