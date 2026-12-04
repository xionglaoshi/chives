import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {Store} from '../src/store/index.js';
import {EventBus} from '../src/events/index.js';
import {NotificationService} from '../src/notifications/service.js';
import {Inspiration,type Fact,type Role,type ModelCall} from '../src/inspiration/service.js';
import {readWatchInbox,watchInboxPage,watchInboxUnread} from '../src/watches/inbox.js';

const root=fileURLToPath(new URL('../../../',import.meta.url));
let dir:string,store:Store,bus:EventBus,n:NotificationService,now:Date,running:Role[],fact:Fact;
const f=(id:string,stamp:string,text:string):Fact=>({id,at:new Date(stamp).toISOString(),text,story:'契约A'});
beforeEach(()=>{
 dir=mkdtempSync(join(tmpdir(),'chives-inspiration-test-'));store=Store.open(dir);bus=new EventBus();now=new Date('2026-11-23T01:00:00Z');
 n=new NotificationService({store,bus,now:()=>now});running=['ceo','cro'];fact=f('a','2026-11-23T00:10Z','标的一期完成验收，未确认收到款项');
});
afterEach(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
function engine(edit:(bot:Role,history:any[])=>object=()=>({action:'new'}),limit=4,hook?:()=>void){
 const call:ModelCall=async(bot,_p,input)=>{
   const value=input as {history:any[];candidates:{bot:Role}[]};
   if(bot==='editor'){hook?.();return {decisions:value.candidates.map(d=>({bot:d.bot,prior:'',quote:'',reason:'已核实',...edit(d.bot,value.history)}))};}
   return {candidate:{title:bot+'跟踪',angle:'验收',subject:'项目A',claim:fact.text,body:fact.text+'，建议查明下一次确认条件。',evidence:[fact.id]}};
 };
 return new Inspiration({store,repo:root,now:()=>now,active:bot=>running.includes(bot),persona:()=>'',brief:async()=>({facts:[fact],context:{}}),call,notifications:n,bus,dailyLimit:limit});
}
const sent=async(e:Inspiration,s:string)=>(await e.run(s)).filter(x=>x.sent).length;
it('blocks simultaneous and cross-role rewrites, and requires a later quoted change even two Beijing calendar days later',async()=>{
 expect(await sent(engine(),'am')).toBe(1);
 expect(await sent(engine(),'am')).toBe(0);
 running=['analyst'];now=new Date('2026-11-25T15:59Z');
 fact=f('b','2026-11-25T11:00Z','媒体再次转述标的一期完成验收，未确认收到款项');
 expect(await sent(engine(),'rewrite')).toBe(0);
 fact=f('c','2026-11-25T12:00Z','一期设备的首期款1200万元已到账');
 expect(await sent(engine((_b,h)=>({action:'progress',prior:h[0].id,quote:'已经全部结清'})),'fabricated')).toBe(0);
 expect(await sent(engine((_b,h)=>({action:'progress',prior:h[0].id,quote:'1200万元已到账'})),'received')).toBe(1);
 expect(n.list({limit:10}).map(x=>x.botId).sort()).toEqual(['analyst','ceo']);
});
it('isolates both inboxes, links titles to persisted originals and does not ping twice after restart',async()=>{
 running=['trader'];expect(await sent(engine(),'am')).toBe(1);
 expect(watchInboxUnread(store.db)).toBe(0);expect(n.list({limit:10})).toHaveLength(1);
 const entry=n.list({limit:10})[0]!;
 expect(entry.botId).toBe('trader');expect(store.messages.listByTask(entry.taskId)[0]?.id).toBe(entry.messageId);
 expect(watchInboxPage(store.db,'analysis',null).entries).toEqual([]);
 expect(await sent(engine(),'am')).toBe(0);
 running=['cro'];fact={...fact,id:'b',story:'组合',text:'两笔模拟持仓共用同一客户，客户刚刚削减采购'};
 expect(await sent(engine(),'pm')).toBe(1);
 const notice=n.list({limit:10})[0]!;
 expect(notice.inboxKind).toBe('inspiration');expect(store.messages.listByTask(notice.taskId)[0]?.id).toBe(notice.messageId);
 expect(watchInboxUnread(store.db)).toBe(0);
});
it('ignores future and expired evidence, rechecks still-active roles and respects the daily maximum',async()=>{
 fact=f('old','2026-11-20T15:59Z','过期资料');expect(await sent(engine(),'old')).toBe(0);
 fact=f('future','2026-11-23T10:00Z','尚未披露');expect(await sent(engine(),'future')).toBe(0);
 fact=f('today','2026-11-23T00:20Z','两家供应商已经完成首轮交割');expect(await sent(engine(undefined,1,()=>{running=[];}),'off')).toBe(0);
 running=['cro'];expect(await sent(engine(undefined,1),'on')).toBe(1);running=['cio'];
 fact={...fact,id:'other',story:'其他',text:'另一家公司刚完成厂房投产'};
 expect(await sent(engine(undefined,1),'cap')).toBe(0);expect(store.settings.get('inspiration.schedule')).toBeUndefined();
});
it('consults recent normal bot replies, rejects a rewiring of the same fact and ignores an irrelevant old conversation',async()=>{
 const t=store.tasks.create({botId:'cro',startedAt:now.toISOString()});
 store.messages.append({id:'already-shared',botId:'cro',taskId:t.id,role:'bot',kind:'text',content:fact.text+'，后续再核实。',createdAt:now.toISOString()});
 store.tasks.finish(t.id,'done',now.toISOString());
 running=['analyst'];let prior:string[]=[];
 const e=engine((_b,h)=>{prior=h.map(x=>x.id);return {action:'new'};});
 expect(await sent(e,'rewrite')).toBe(0);expect(prior).toContain('already-shared');
 now=new Date('2026-11-26T02:00Z');fact=f('new','2026-11-26T01:00Z','标的二期设备已经收到首笔订金');
 expect(await sent(e,'new')).toBe(1);expect(prior).not.toContain('already-shared');
});
it('checks every large history batch and keeps a veto from an early batch through final delivery',async()=>{
 const t=store.tasks.create({botId:'cio',startedAt:now.toISOString()});
 for(let i=0;i<150;i++)store.messages.append({id:'legacy-'+i,botId:'cio',taskId:t.id,role:'bot',kind:'text',
   content:'同一周的独立模拟事项'.repeat(40)+i,createdAt:new Date(+now-i*1000).toISOString()});
 store.tasks.finish(t.id,'done',now.toISOString());let checked=0;
 const e=engine((bot,h)=>{checked++;return h.some(m=>m.id==='legacy-0')&&bot==='ceo'?{action:'skip'}:{action:'new'};});
 expect(await sent(e,'batch')).toBe(1);expect(checked).toBeGreaterThan(3);expect(n.list({limit:5})[0]!.botId).toBe('cro');
});
it('keeps reports until independently read, even after all Dock mail was read; never removes chat history',async()=>{
 const {listAdvice,confirmAdvice,archiveReport,adviceSummary}=await import('../src/notifications/advice.js');
 running=['trader'];await sent(engine(),'day');const a=listAdvice(store,'trader',10).entries[0]!;
 expect(a.kind).toBe('inspiration');expect(a.summary).toContain(fact.text);expect(n.markAllRead()).toBe(1);
 expect(listAdvice(store,'trader',10).entries).toHaveLength(1);
 expect(confirmAdvice(store,'cio',a.messageId,now.toISOString())).toBe(false);
 expect(confirmAdvice(store,'trader',a.messageId,now.toISOString())).toBe(true);
 expect(listAdvice(store,'trader',10).entries).toHaveLength(0);expect(store.messages.get(a.messageId)?.content).toContain(fact.text);
 expect(Array.from(adviceSummary('**测试**'+ '甲'.repeat(80))).length).toBe(50);
 const archive=archiveReport(store,'每日档案','本次整理后的真实报告正文','2026-11-23',now.toISOString());
 n.completed('archive:2026-11-23','ceo',archive.taskId,'每日档案','摘要',archive.messageId);
 expect(listAdvice(store,'ceo',10).entries[0]?.summary).toBe('本次整理后的真实报告正文');
});
