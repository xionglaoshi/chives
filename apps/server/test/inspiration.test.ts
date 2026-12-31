import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {Store} from '../src/store/index.js';
import {EventBus} from '../src/events/index.js';
import {NotificationService} from '../src/notifications/service.js';
import {ThinkingEngine,type Fact,type Role} from '../src/inspiration/service.js';
import {watchInboxUnread} from '../src/watches/inbox.js';

const root=fileURLToPath(new URL('../../../',import.meta.url));
let dir:string,store:Store,bus:EventBus,n:NotificationService,now:Date,running:Role[],fact:Fact;
const f=(id:string,stamp:string,text:string):Fact=>({id,at:new Date(stamp).toISOString(),text,story:'契约A'});
beforeEach(()=>{
 dir=mkdtempSync(join(tmpdir(),'chives-inspiration-test-'));store=Store.open(dir);bus=new EventBus();now=new Date('2026-11-23T01:00:00Z');
 n=new NotificationService({store,bus,now:()=>now});running=['advisor','cro'];fact=f('a','2026-11-23T00:10Z','标的一期完成验收，未确认收到款项');
});
afterEach(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
import {recordDecision,recordResult} from '../src/reasoning/journal.js';
import {review} from '../src/reasoning/review.js';
function engine(){
 return new ThinkingEngine({store,repo:root,cache:dir,now:()=>now,active:b=>running.includes(b),persona:()=>'',notifications:n,bus,
  brief:async()=>({facts:[],context:{}}),call:async()=>{throw Error('offline');}});
}
function candidate(e:ThinkingEngine,owner:Role,index:number){
 const id=e.journal.discover({owner,question:'核查'+index,hypothesis:'可能存在遗漏',collaborators:[],resume:'批复'},
 [{source:'test',subject:'测试',text:fact.text,occurred:fact.at,visible:fact.at}],now);
 const job=e.journal.claim(owner,now,60000,id)!;
 const p={id,owner,title:'核查'+index,decision:'动作'+index,body:fact.text,scores:[25,20,20,15,10,10],
 receipt:{query:{tool:'daily_window',sessions:10,code:'000001.SZ'},source:['daily.sqlite'],result:{}}} as Parameters<ThinkingEngine['deliver']>[0];
 e.journal.receipt(job,now,'tool',p.receipt);
 e.journal.move(id,'researching','ready',now,p,job.token);return p;
}
it('recovers approved work, honors slots and never routes manager advice to Watch',async()=>{
 running=['wave_fund'];const e=engine();
 for(let i=0;i<5;i++)e.enqueue(candidate(e,'wave_fund',i),now);
 for(const hour of [1,3,7]){
  now.setUTCHours(hour);await engine().tick();await engine().tick();
 }
 expect(engine().status().sent).toBe(3);
 expect(n.list({limit:10})).toHaveLength(3);expect(watchInboxUnread(store.db)).toBe(0);
 const msg=n.list({limit:10})[0]!.messageId!;
 const phase=()=>store.db.prepare('SELECT phase FROM reasoning_cases WHERE message=?').get(msg)?.phase;
 recordDecision(store.db,msg,'task','同意吗？',now);expect(phase()).toBe('submitted');
 recordDecision(store.db,msg,'task','暂缓',now);expect(phase()).toBe('deferred');
 recordDecision(store.db,msg,'task','批准',now);expect(phase()).toBe('executing');
 recordResult(store.db,'task','done',now);expect(phase()).toBe('review');
});
it('vetoes historical, cross-role and unreliable actions',async()=>{
 const e=engine(),a=candidate(e,'advisor',1),b=candidate(e,'cio',2),c=candidate(e,'cro',3);
 const call=async()=>({pass:[0,1,2].map(i=>({i,scores:[25,20,i===2?10:20,i===0?10:15,10,10]}))});
 expect(await review(call,[a,{...b,decision:a.decision},c],[])).toHaveLength(1);
 expect(await review(call,[a],[a.decision])).toHaveLength(0);
});
it('keeps reports until independently read, even after all Dock mail was read; never removes chat history',async()=>{
 const {listAdvice,confirmAdvice,archiveReport,adviceSummary}=await import('../src/notifications/advice.js');
 running=['wave_fund'];const e=engine();e.deliver(candidate(e,'wave_fund',1),now,1);const a=listAdvice(store,'wave_fund',10).entries[0]!;
 expect(a.kind).toBe('inspiration');expect(a.summary).toContain(fact.text);expect(n.markAllRead()).toBe(1);
 expect(listAdvice(store,'wave_fund',10).entries).toHaveLength(1);
 expect(confirmAdvice(store,'cio',a.messageId,now.toISOString())).toBe(false);
 expect(confirmAdvice(store,'wave_fund',a.messageId,now.toISOString())).toBe(true);
 expect(listAdvice(store,'wave_fund',10).entries).toHaveLength(0);expect(store.messages.get(a.messageId)?.content).toContain(fact.text);
 expect(Array.from(adviceSummary('**测试**'+ '甲'.repeat(80))).length).toBe(50);
 const archive=archiveReport(store,'每日档案','本次整理后的真实报告正文','2026-11-23',now.toISOString());
 n.completed('archive:2026-11-23','advisor',archive.taskId,'每日档案','摘要',archive.messageId);
 expect(listAdvice(store,'advisor',10).entries[0]?.summary).toBe('本次整理后的真实报告正文');
});

it('resumes review after advisor interruption without repeating research or sending stale work',async()=>{
 const e=engine();running=['wave_fund'];
 const first=candidate(e,'wave_fund',1);
 await e.tick();
 expect(e.status().sent).toBe(0);
 let calls=0;
 const resume=()=>new ThinkingEngine({repo:root,cache:dir,store,bus,notifications:n,now:()=>now,active:b=>b==='advisor'||b==='wave_fund',persona:()=>'',brief:async()=>{throw Error('unexpected fetch');},call:async()=>{
  calls++;return calls===1?{pass:[{i:0,scores:first.scores}]}:{reject:[]};
 }});
 const manager=candidate(e,'advisor',2);e.enqueue(manager,now);
 await resume().tick();
 expect(calls).toBe(2);
 expect(e.status().queued).toBe(1);
 await resume().tick();expect(e.status().sent).toBe(2);
 const stale=candidate(e,'wave_fund',3);e.enqueue(stale,now);
 now=new Date(+now+86400000);running=[];
 await e.tick();expect(e.status().queued).toBe(0);
 expect(store.db.prepare('SELECT phase FROM reasoning_cases WHERE id=?').get(stale.id)?.phase).toBe('archived');
});

it('limits suggestions to trading hours and checks the exchange calendar again at delivery',()=>{
 const e=new ThinkingEngine({store,repo:root,cache:dir,now:()=>now,active:()=>true,persona:()=>'',notifications:n,bus,
  advisorHourly:true,tradingDay:day=>day==='2026-11-30',brief:async()=>({facts:[],context:{}}),call:async()=>{throw Error('offline');}});
 now=new Date('2026-11-28T10:00:00+08:00');
 expect(e.deliver(candidate(e,'advisor',91),now,10)).toBeUndefined();
 now=new Date('2026-11-30T11:30:00+08:00');
 expect(e.deliver(candidate(e,'advisor',92),now,11)).toBeUndefined();
 now=new Date('2026-11-30T08:59:00+08:00');
 expect(e.deliver(candidate(e,'advisor',50),now,8)).toBeUndefined();
 for(let hour=9;hour<=18;hour++){
  now=new Date('2026-11-30T'+String(hour).padStart(2,'0')+':01:00+08:00');
  expect(e.deliver(candidate(e,'advisor',hour),now,hour)?.slot).toBe([10,11,13,14].includes(hour)?hour:undefined);
  expect(e.deliver(candidate(e,'advisor',hour+50),now,hour)).toBeUndefined();
 }
 expect(e.deliver(candidate(e,'wave_fund',88),now,18)).toBeUndefined();
 expect(e.deliver(candidate(e,'advisor',89),now,17)).toBeUndefined();
 expect(e.status().sent).toBe(4);
});
