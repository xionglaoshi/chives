import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Store} from '../src/store/index.js';
import {EventBus} from '../src/events/index.js';
import {toTaskDto} from '../src/api/dto.js';
import {NotificationService} from '../src/notifications/service.js';
import {subscribeTaskCompletions} from '../src/notifications/completions.js';
import {preferenceKey} from '../src/settings/workbench.js';
import {checkDailyUpdates} from '../src/settings/daily-updates.js';

let dir:string,store:Store,bus:EventBus,notices:NotificationService;
const at=new Date('2026-12-04T09:00:00'),stamp=at.toISOString();
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'chives-inbox-'));store=Store.open(dir);
  bus=new EventBus();notices=new NotificationService({store,bus,now:()=>at});
  subscribeTaskCompletions(bus,store,notices,()=>true);
});
afterEach(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
it('delivers only eligible completed work, links to the result and isolates both inboxes',()=>{
  const finish=(botId:string,origin?:string,user?:string,status:'done'|'failed'='done',file=false)=>{
    const t=store.tasks.create({botId,startedAt:stamp,...(origin?{origin}:{})});
    if(user)store.messages.append({id:t.id+'u',botId,taskId:t.id,kind:'text',role:'user',content:user,createdAt:stamp});
    store.messages.append({id:t.id+'m',botId,taskId:t.id,kind:file?'deliverable':'text',role:'bot',content:'结果',createdAt:stamp});
    const task=toTaskDto(store.tasks.finish(t.id,status,stamp));
    for(let i=0;i<2;i++)bus.publish({type:'task.updated',task,botId,taskId:t.id});
    return t.id;
  };
  const t=finish('cro','routine');finish('analyst','alert');finish('ceo','handoff');
  finish('cio',undefined,'处理完通知我');finish('analyst',undefined,'请制作表格','done',true);
  finish('mmo','technical');finish('mmo','alert');finish('ceo',undefined,'这句话是什么意思？');
  finish('cio','routine',undefined,'failed');
  notices.notifySystem('updates.app','a','有更新','请手动安装');
  notices.notifySystem('updates.app','a','有更新','请手动安装');
  const hidden=notices.notifyGuardrail('mmo','watch','交易信号','查看盯盘');
  expect(notices.list({limit:50})).toHaveLength(7);
  expect(notices.list({limit:50,botId:'cro'})[0]?.messageId).toBe(t+'m');
  expect(notices.unreadCounts()).toEqual({system:1,ceo:1,cro:1,analyst:2,cio:1,mmo:1});
  const first=notices.list({limit:2});const next=notices.list({limit:10,before:first[1]!.id});
  expect(new Set([...first,...next].map(n=>n.id)).size).toBe(7);
  expect(notices.markAllRead()).toBe(7);expect(store.notifications.get(hidden.id)?.readAt).toBeNull();
});
it('notifies once per revision when manual, retries failures and applies in the background when enabled',async()=>{
  const report={revision:'a'.repeat(40),installed:'b'.repeat(40),count:1,changedRevision:true,protected:false,localOnly:0,summary:['会议纪要有更新。']};
  const updates={check:vi.fn(async()=>report),applyLatest:vi.fn(async()=>report),job:()=>({})};
  const run=()=>checkDailyUpdates(store,updates,at,(...args)=>notices.notifySystem(...args));
  updates.check.mockRejectedValueOnce(Error('offline'));await expect(run()).rejects.toThrow('offline');
  await run();await run();expect(updates.check).toHaveBeenCalledTimes(2);expect(notices.list({limit:10})).toHaveLength(1);expect(updates.applyLatest).not.toHaveBeenCalled();
  store.settings.set(preferenceKey,{autoUpdateOnCheck:true});await run();expect(updates.applyLatest).toHaveBeenCalledTimes(1);
  report.protected=true;await run();expect(updates.applyLatest).toHaveBeenCalledTimes(1);
});

import {listAdvice,confirmAdvice} from '../src/notifications/advice.js';
it('routes assignments for all seats and keeps MMO price conditions exclusively in Watch, including legacy rows',()=>{
 for(const botId of ['ceo','cef','cio','cro','hqr','analyst','mmo']){
  for(const origin of ['routine','alert','one-off','watch','technical']){
   const id=botId+'-'+origin;
   store.tasks.create({id,botId,startedAt:stamp,title:id,origin:origin==='watch'?'alert':origin});
   if(origin==='one-off')store.messages.append({id:id+'u',botId,taskId:id,kind:'text',role:'user',content:'一次性任务：整理本周资料',createdAt:stamp});
   if(origin==='watch')store.db.prepare("INSERT INTO watch_events(watch_id,bot_id,kind,actor,task_id,detail,created_at) VALUES(?,?,'triggered','system',?,'条件触发',?)").run(id,botId,id,stamp);
   store.messages.append({id:id+'m',botId,taskId:id,kind:'text',role:'bot',content:'完成'+id,createdAt:stamp});
   const task=toTaskDto(store.tasks.finish(id,'done',stamp));
   for(let i=0;i<2;i++)bus.publish({type:'task.updated',task,botId,taskId:id});
  }
  const ids=listAdvice(store,botId,10,at).entries.map(r=>r.messageId);
  expect(ids).toHaveLength(botId==='mmo'?3:4);
  for(const suffix of ['routine','alert','one-off'])expect(ids).toContain(botId+'-'+suffix+'m');
  expect(ids.includes(botId+'-watchm')).toBe(botId!=='mmo');
  expect(listAdvice(store,botId,10,at).today).toHaveLength(0);
 }
 expect(confirmAdvice(store,'mmo','mmo-watchm',stamp)).toBe(false);
 expect(store.db.prepare("SELECT 1 FROM watch_inbox WHERE botId='mmo' AND messageId='mmo-watchm'").get()).toBeTruthy();
 expect(store.db.prepare("SELECT count(*) n FROM watch_inbox_reads").get()?.n).toBe(0);
});
