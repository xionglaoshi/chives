import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {Store} from '../src/store/index.js';
import {SignalHub} from '../src/events/signals.js';
import {EventBus} from '../src/events/index.js';
import {TaskReports} from '../src/notifications/task-reports.js';
import {NotificationService} from '../src/notifications/service.js';
import {AdvisorReports,marketLines,planLine} from '../src/inspiration/advisor-reports.js';
import {taskLogs,recordRun} from '../src/settings/task-logs.js';
import type {WaveFund} from '../src/strategies/fund.js';
import type {MarketDashboardDto} from '../src/api/protocol.js';
import {listAdvice} from '../src/notifications/advice.js';

const date='2026-12-31',prior='2026-12-30',clock=(time:string)=>new Date(date+'T'+time+':00+08:00');
const common={code:'000001.SZ',name:'样本',price:10,shares:100,at:clock('10:23').toISOString(),cost:5,status:'已成交',reason:'调仓'};
const trades=[{...common,side:'买入'},{...common,side:'卖出',status:'部分成交',realizedPnl:32.12},{...common,side:'买入',price:null,shares:0}];
const snapshot={indexes:[{name:'甲指数',changePct:1},{name:'乙指数',changePct:-1}],breadth:{up:5,down:6},
 amountYuan:1e9,stale:false,asOf:clock('15:00').toISOString()} as MarketDashboardDto;
const selection=()=>({date:prior,complete:true,counts:{plans:7,sell:0}});
let dir:string,store:Store,at:Date,settled:boolean;
function fixture(){
 const bus=new EventBus(),now=()=>at,forward=vi.fn();
 const notifications=new NotificationService({bus,store,now});
 const reports=new TaskReports(store,bus,{reportTargets:()=>[{id:'weixin',binding:'test'}],sendReport:forward.mockResolvedValue('sent')},now);
 const account=(rows:typeof trades)=>({
  running:true,usageIdentity:()=>({id:'local'}),
  workbenchDay:()=>({trades:rows}),workbenchSelection:()=>({replayThrough:prior}),
  workbenchOverview:()=>({daily:-.01,fundNetAssetValue:.99,last:{date},status:'running',initial:1000000}),
  workbenchContext:()=>({days:[{date:prior,equity:1000000},...settled?[{date,equity:990000,trades:rows}]:[]]}),
 }) as unknown as WaveFund;
 const funds=()=>new Map([['alpha',{account:account(trades),name:'一号',selection}],['beta',{account:account([]),name:'二号',selection}]]);
 const service=new AdvisorReports({store,bus,notifications,now,calendar:()=>[prior,date],funds,market:async()=>snapshot,
  news:async()=>({domestic:{entries:[{title:'央行公开信息',day:date,url:'https://example.org/news',source:'测试'},
    {title:'隔日政策',day:'2027-01-01',url:'https://example.org/future'}]}})});
 return {service,hub:new SignalHub(store.db,now),forward,funds,reports};
}
const logs=()=>taskLogs(store,dir,'advisor-service','suggestions');
beforeEach(()=>{
 dir=mkdtempSync(join(tmpdir(),'reports-'));store=Store.open(dir);at=clock('09:00');settled=true;
 store.settings.set('proactive',{channelAdvice:true,systemNotify:false});
});
afterEach(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
it('reports plans once before open, does not backfill at lunch, and distinguishes no trades from gaps',async()=>{
 const {service,funds}=fixture();
 await service.tick();await fixture().service.tick();
 expect(logs()).toHaveLength(1);
 const text=logs()[0]!.detail;
 expect(text).toContain('等待买入 7 只，等待卖出 0 只');
 expect(text).toContain('央行公开信息');expect(text).not.toContain('隔日政策');
 expect(planLine(funds().get('alpha')!,'2026-12-29')).toContain('待核');
 at=clock('12:00');await service.tick();expect(logs()).toHaveLength(1);
 at=clock('15:10');settled=false;await service.tick();expect(logs()).toHaveLength(1);
 at=clock('15:30');await service.tick();expect(logs()[0]!.detail).toContain('当日经营记录待核');
 expect(logs()[0]!.detail).not.toContain('没有交易');
 at=clock('15:40');settled=true;await service.tick();await fixture().service.tick();expect(logs()).toHaveLength(3);
 const post=logs()[0]!.detail;
 expect(post).toContain('方向分化');expect(post).toContain('二号 · 今日没有交易');
 expect(post).toContain('净值 0.9900，今日盈亏 -10,000.00 元（-1.00%）');
 expect(post).toContain('一号 · 买入样本 100 股，卖出样本 100 股');
 expect(marketLines({...snapshot,stale:true},date,false,at)[0]).toContain('待核');
 at=new Date('2027-01-01T09:00:00+08:00');await service.tick();expect(logs()).toHaveLength(3);
});
it('supplements a missing closing snapshot once after the market recovers',async()=>{
 at=clock('15:10');
 const {service}=fixture();
 const old=snapshot.stale;
 try{
   snapshot.stale=true;
   await service.tick();await fixture().service.tick();
   expect(logs()).toHaveLength(1);
   expect(logs()[0]?.detail).toContain('当日收盘行情待核');
 }finally{snapshot.stale=old;}
 at=clock('15:20');await service.tick();await fixture().service.tick();
 expect(logs()).toHaveLength(2);
 expect(logs()[0]?.title).toContain('盘后补报');
 expect(logs()[0]?.detail).toContain('方向分化');
});
it('delivers each committed fill once, including partial sells, with one channel report per fill',async()=>{
 at=clock('10:24');
 const {hub,service,forward,reports}=fixture();
 const signal={kind:'trade.execution' as const,subject:'alpha',source:'fund-ledger',key:'one',occurredAt:at.toISOString(),
   payload:{accountId:'local',date,trades}};
 hub.publishMany([{...signal,key:'wrong',payload:{...signal.payload,accountId:'different'}}]);service.consume(hub);
 expect(logs()).toHaveLength(0);
 hub.publishMany([signal]);service.consume(hub);
 expect(logs()).toHaveLength(2);
 expect(logs().map(x=>x.detail).join(' ')).toContain('已实现盈亏 +32.12 元');
 expect(logs().map(x=>x.detail).join(' ')).toContain('浮盈亏 -5.00 元');
 expect(listAdvice(store,'advisor',10,at).entries).toHaveLength(2);
 await reports.idle();expect(forward).toHaveBeenCalledTimes(2);
 expect(forward.mock.calls[1]?.[3]).toContain('已实现盈亏 +32.12 元');
 hub.publishMany([{...signal,key:'settled'}]);fixture().service.consume(hub);
 expect(logs()).toHaveLength(2);
 await reports.idle();expect(forward).toHaveBeenCalledTimes(2);
 expect(store.notifications.list({limit:10})).toHaveLength(2);
});
it('keeps separate bounded task histories and reads the actual routine result',()=>{
 for(let i=0;i<102;i++)recordRun(store,'technical','A',{at:String(i),title:'检查',detail:String(i)});
 expect(taskLogs(store,dir,'technical','A')).toHaveLength(100);
 expect(taskLogs(store,dir,'technical','B')).toEqual([]);
 const startedAt=at.toISOString(),botId='advisor';
 const {id:taskId}=store.tasks.create({botId,startedAt,origin:'routine'});
 store.messages.append({id:'start',taskId,botId,role:'system',kind:'proactive',content:'开始',meta:{routineId:'a'},createdAt:startedAt});
 store.messages.append({id:'body',taskId,botId,role:'bot',kind:'text',content:'已执行检查',createdAt:startedAt});
 store.tasks.finish(taskId,'done',startedAt);
 expect(taskLogs(store,dir,'routine','a')[0]?.detail).toBe('已执行检查');
 expect(taskLogs(store,dir,'routine','b')).toEqual([]);
});
