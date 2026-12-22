import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {MeetingCall} from '../src/meetings/room.js';
import {MeetingRooms} from '../src/meetings/room.js';
import {publishMeetingMinutes} from '../src/meetings/report.js';
import {Store} from '../src/store/index.js';
import {EventBus} from '../src/events/index.js';
import {listAdvice,confirmAdvice} from '../src/notifications/advice.js';
import {NotificationService} from '../src/notifications/service.js';

let dir:string,store:Store,bus:EventBus,service:NotificationService,rooms:MeetingRooms;
let failModel=false,failReceipt=false;
const invoke:MeetingCall=async(bot,stage,p)=>{
 if(stage==='close'){if(failModel)throw Error('模拟失败');return '散会结论：核实甲乙两项，保留异议。';}
 if(stage==='plan')return JSON.stringify({topic:'探讨泰豪科技买入时机',question:'讨论材料',assignments:[{bot:'wave_fund',task:'核实'}]});
 return bot+' 的本轮记录';
};
function start(){
 rooms=new MeetingRooms(dir,invoke);
 rooms.onMinutesReady((m,raw)=>{if(failReceipt)throw Error('模拟写入失败');publishMeetingMinutes(store,bus,service,m,raw);});
}
const rows=()=>listAdvice(store,'advisor',40).entries;
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-03T16:10:00Z'));
 dir=mkdtempSync(join(tmpdir(),'chives-report-'));store=Store.open(dir);bus=new EventBus();
 service=new NotificationService({store,bus,now:()=>new Date()});failModel=false;failReceipt=false;start();
});
afterEach(()=>{rooms.shutdown();store.close();vi.useRealTimers();rmSync(dir,{recursive:true,force:true});});
it('delivers a finished advisor one-off with the full archived Markdown, links both inboxes to it and keeps each new edition',async()=>{
 const m=rooms.open();rooms.invite(m.id,'wave_fund');rooms.submit(m.id,'question','甲场独有的第一句','q1');await vi.advanceTimersByTimeAsync(1);
 expect(rows()).toHaveLength(0);rooms.close(m.id);rooms.close(m.id);await vi.advanceTimersByTimeAsync(1);
 expect(m.phase).toBe('closed');const item=rows()[0]!;
 expect(item.title).toBe('20261204探讨泰豪科技买入时机会议纪要');expect(item.summary).toContain('核实甲乙两项');
 const message=store.messages.get(item.messageId)!,file=readFileSync(join(dir,'user','meetings',new Date(m.at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})+'-'+m.id+'.md'),'utf8');
 expect(message.content).toBe(file.split('\n\n<!-- chives-meeting-v1 ')[0]+'\n');
 expect(message.content).toContain('## 完整发言');expect(message.content).toContain('wave_fund 的本轮记录');
 expect(message.role).toBe('bot');expect(store.tasks.get(message.taskId!)?.status).toBe('done');
 expect(store.notifications.list({limit:10})[0]?.messageId).toBe(message.id);
 service.markAllRead();expect(rows()).toHaveLength(1);
 rooms.shutdown();start();rooms.resume(m.id);rooms.close(m.id);expect(rows()).toHaveLength(1);
 rooms.submit(m.id,'question','续会的新议题','q2',[],true);await vi.advanceTimersByTimeAsync(10);rooms.close(m.id);await vi.advanceTimersByTimeAsync(10);
 expect(rows()).toHaveLength(2);const newer=store.messages.get(rows()[0]!.messageId)!;
 expect(newer.content).toContain('续会的新议题');expect(newer.content).toContain('历次散会');expect(store.messages.get(message.id)!.content).not.toContain('续会的新议题');
 confirmAdvice(store,'advisor',message.id,new Date().toISOString());rooms.shutdown();start();expect(rows()).toHaveLength(1);
 expect(store.messages.get(message.id)?.content).toBe(message.content);
});
it('delivers each idle closure only for its own room, never for a silent draft or a failed closure',async()=>{
 const ghost=rooms.open();expect(rooms.close(ghost.id)).toBeNull();
 const first=rooms.open();rooms.submit(first.id,'question','甲会议私有标记','first');await vi.advanceTimersByTimeAsync(1);
 failModel=true;rooms.close(first.id);await vi.advanceTimersByTimeAsync(1);expect(first.phase).toBe('close-failed');expect(rows()).toHaveLength(0);
 failModel=false;rooms.close(first.id);await vi.advanceTimersByTimeAsync(1);expect(rows()).toHaveLength(1);
 const second=rooms.open();rooms.submit(second.id,'question','乙会议独有的正文','second');await vi.advanceTimersByTimeAsync(3599999);
 expect(rows()).toHaveLength(1);await vi.advanceTimersByTimeAsync(1);expect(rows()).toHaveLength(2);
 const doc=store.messages.get(rows()[0]!.messageId)!;
 expect(doc.meta?.meetingId).toBe(second.id);expect(doc.content).toContain('乙会议独有的正文');expect(doc.content).toContain('自动结束');expect(doc.content).not.toContain('甲会议私有标记');
});
it('replays an archived-but-undelivered receipt after a crash and retries transient failures without a second summary',async()=>{
 const m=rooms.open();rooms.invite(m.id,'wave_fund');rooms.submit(m.id,'question','隔离问题','q');await vi.advanceTimersByTimeAsync(1);failReceipt=true;
 rooms.close(m.id);await vi.advanceTimersByTimeAsync(1);expect(m.phase).toBe('closed');expect(rows()).toHaveLength(0);
 rooms.shutdown();start();expect(rows()).toHaveLength(0);failReceipt=false;await vi.advanceTimersByTimeAsync(30000);expect(rows()).toHaveLength(1);
 rooms.shutdown();start();expect(rows()).toHaveLength(1);
});
