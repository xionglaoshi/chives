import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {Store} from '../src/store/index.js';
import {EventBus} from '../src/events/index.js';
import {listAdvice} from '../src/notifications/advice.js';
import {NotificationService} from '../src/notifications/service.js';
import {migrate} from '../src/store/db.js';

let dir:string,store:Store,bus:EventBus,notices:NotificationService;
const nextDay='2026-12-04T16:02:00.000Z',start='2026-12-03T16:00:00Z';
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'chives-dated-'));store=Store.open(dir);bus=new EventBus();
  notices=new NotificationService({store,bus,now:()=>new Date(nextDay)});});
afterEach(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
function seed(id:string,origin:string,at:string,title:string,botId='cio'){
  store.tasks.create({id,origin,startedAt:at,botId,title:'会话后来改名'});
  if(origin==='routine')store.messages.append({id:id+'-start',botId,taskId:id,role:'system',kind:'proactive',
    content:'开始',meta:{origin,title},createdAt:at});
  const msg=store.messages.append({id:id+'-result',botId,taskId:id,role:'bot',kind:'text',content:'本期正文',createdAt:nextDay});
  store.tasks.finish(id,'done',nextDay);return msg.id;
}
it.each(['ceo','cef','cio','cro','hqr','mmo','analyst'])('shows the same issue title live and in both inboxes for %s',bot=>{
  const id='report',msg=seed(id,'routine',start,'盘前简报',bot),seen:string[]=[];
  bus.subscribe(e=>{if(e.type==='notification.created')seen.push(e.notification.title);});
  notices.completed(id,bot,id,'会话后来改名','完成',msg);
  const title='2026年12月4日盘前简报';
  expect(seen).toEqual([title]);expect(notices.list({limit:2})[0]).toMatchObject({title,messageId:msg});
  expect(listAdvice(store,bot,2).entries[0]).toMatchObject({title,messageId:msg,summary:'本期正文'});
});
it('migrates earlier receipts without touching read state, re-delivering or changing non-routine titles',()=>{
  const id='nov',msg=seed(id,'routine','2026-11-27T00:30:00Z','11月27日盘前简报');
  const receipt=store.notifications.add({id:'legacy-uuid',botId:'cio',taskId:id,messageId:msg,inboxKind:'completion',
    title:'盘前简报',body:'正文摘要',level:'info',createdAt:nextDay});notices.markRead(receipt.id,new Date(nextDay));
  store.db.prepare('UPDATE notifications SET title=? WHERE id=?').run('盘前简报',receipt.id);
  const userKey=id+':user-question';notices.completed(userKey,'cio',id,'用户另行交办','完成',msg);
  for(const origin of ['alert','handoff','meeting-report']){
    const m=seed(origin,origin,start,'不加日期');notices.completed(origin,'cio',origin,'不加日期','完成',m);
  }
  // Exercise the actual upgrade entry point against a pre-upgrade receipt.
  const titleBackfillVersion=18;
  store.db.prepare('DELETE FROM schema_version WHERE version>=?').run(titleBackfillVersion);
  migrate(store.db);migrate(store.db);
  expect(store.notifications.get(receipt.id)).toMatchObject({title:'2026年11月27日盘前简报',messageId:msg,readAt:nextDay,body:'正文摘要'});
  expect(store.notifications.get('completed:'+userKey)?.title).toBe('用户另行交办');
  for(const origin of ['alert','handoff','meeting-report'])expect(store.notifications.get('completed:'+origin)?.title).toBe('不加日期');
  expect(notices.list({limit:10})).toHaveLength(5);
});
it('uses the archive business date for late catch-up and the original issue date for custom jobs',()=>{
  const id='archive-report:2026-11-30',msg=seed(id,'archive-report',start,'每日客户档案整理','ceo');
  notices.completed('archive:2026-11-30','ceo',id,'每日客户档案整理','说明',msg);
  expect(listAdvice(store,'ceo',2).entries[0]?.title).toBe('2026年11月30日每日客户档案整理');
  const custom=seed('my-job','routine','2027-01-01T16:00:00Z','2027年1月2日自定义财报复核');
  notices.completed('my-job','cio','my-job','已完成','完成',custom);
  expect(listAdvice(store,'cio',2).entries[0]?.title).toBe('2027年1月2日自定义财报复核');
});
