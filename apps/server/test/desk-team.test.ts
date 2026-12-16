import {legacyServiceRegistry} from './support.js';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Store} from '../src/store/index.js';
import {buildCatalog,loadBots,BotRegistry} from '../src/bots/index.js';
import {EventBus} from '../src/events/index.js';
import type {Orchestrator,ProactiveTaskInput} from '../src/orchestrator.js';
import {NotificationService} from '../src/notifications/service.js';
import {Handoffs,authorizedThresholds} from '../src/delegations/handoffs.js';
import {briefingOverview,DeskInputs} from '../src/dashboard/desk-inputs.js';
import {macHasFullWake,RoutineService} from '../src/routines/service.js';
import {morningId,reviewId,legacyBriefingPrompt,morningRoutineId} from '../src/routines/initial-briefing.js';
import {readWatchInbox,watchInboxPage,watchInboxUnread} from '../src/watches/inbox.js';
import {TechnicalWatches,type TechnicalOptions} from '../src/watches/technical.js';
import {createApp} from '../src/app.js';
import {loadConfig} from '../src/config.js';
import type {AddressInfo} from 'node:net';

const root=fileURLToPath(new URL('../../../',import.meta.url));
let data:string, store:Store;
const bus=new EventBus();
const registry=legacyServiceRegistry();
const now=()=>new Date('2026-11-27T10:30:00+08:00');
beforeEach(()=>{
  data=mkdtempSync(join(process.env.CHIVES_TEST_DIR||tmpdir(),'team-'));
  store=Store.open(data);
  registry.setHired(['ceo','cio','cro','analyst','mmo']);
});
afterEach(()=>{store.close();rmSync(data,{recursive:true,force:true});});

function handoffFixture(){
  const input=new DeskInputs(store,root,data);
  const dispatch=vi.fn(async(botId:string,r:ProactiveTaskInput)=>{
    const task=store.tasks.create({id:r.taskId,botId,origin:r.origin,startedAt:now().toISOString()});
    return {taskId:task.id,messageId:'separator'};
  });
  const runner={submitProactive:dispatch,runningTaskId:()=>null} as unknown as Orchestrator;
  const queue=new Handoffs(store,registry,runner,bus,now,c=>input.directory[c],()=>'',s=>input.symbols(s).map(x=>x.code));
  const task=store.tasks.create({botId:'cio',startedAt:now().toISOString()});
  const who={botId:'cio',taskId:task.id,depth:0};
  const say=(id:string,content:string,role:'user'|'bot'='user')=>store.messages.append({id,botId:'cio',taskId:task.id,role,kind:'text',content,createdAt:now().toISOString()});
  return {dispatch,queue,who,say};
}

it('routes an actual customer request with a cited prior security, reuses its receipt and bounds the mmo’s authority',async()=>{
  const {queue,who,dispatch,say}=handoffFixture();
  say('context','我想了解宁德时代，跌破150元特别注意');
  say('ignored','另外还可关注600519','bot');
  say('request','帮我盯这只股票，跌破前面说的价提醒');
  const a=await queue.request(who,'watch','盯宁德时代，顺便买入别的股票');
  const b=await queue.request(who,'watch','再试一次');
  expect(a.id).toBe(b.id);expect(dispatch).toHaveBeenCalledTimes(1);
  const target={botId:'mmo',depth:0,taskId:dispatch.mock.calls[0]![1].taskId!};
  expect(queue.received(target)?.context).toContain('300750.SZ');
  expect(()=>queue.authorizeWatch(target,'start','300750')).not.toThrow();
  expect(()=>queue.authorizeWatch(target,'start','600519')).toThrow();
  expect(()=>queue.authorizeWatch(target,'start','')).toThrow();
  expect(()=>queue.authorizeWatch(target,'delete','300750')).toThrow();
  expect(authorizedThresholds('跌破150元',{when:[{type:'price_cross',direction:'down',level:150}]})).toBe(true);
  expect(authorizedThresholds('跌破150元',{when:[{type:'price_cross',direction:'up',level:150}]})).toBe(false);
  queue.receipt(target,'实际启用技术盯盘','#/settings?tab=tasks&kind=technical&task=300750.SZ');
  store.tasks.finish(target.taskId,'done',now().toISOString());
  await queue.tick();
  const notice=store.messages.listByTask(who.taskId).at(-1)!;
  expect(notice.content).toContain('实际启用');expect(notice.meta?.managedTaskHref).toContain('300750.SZ');
});

it('holds a draft until hired, reports missing information and declines hypothetical or delegated requests',async()=>{
  const {queue,who,dispatch,say}=handoffFixture();
  registry.setHired(['cio']);
  say('a','帮我盯这只股票');
  expect((await queue.request(who,'watch','跟踪')).status).toBe('待聘用');
  expect(dispatch).not.toHaveBeenCalled();
  registry.setHired(['cio','mmo']);await queue.tick();
  const id=dispatch.mock.calls[0]![1].taskId!;
  expect(()=>queue.authorizeWatch({botId:'mmo',taskId:id,depth:0},'start','300750')).toThrow();
  store.tasks.finish(id,'done',now().toISOString());await queue.tick();
  expect(store.messages.listByTask(who.taskId).at(-1)?.content).toContain('待补资料');
  say('b','只想讨论宁德时代该怎么看');
  await expect(queue.request(who,'watch','办理')).rejects.toThrow();
  await expect(queue.request({...who,depth:1},'watch','办理')).rejects.toThrow();
});

it('installs each employed director’s default once and preserves pauses, edits and deletions across re-hire',()=>{
  const s=new RoutineService({registry,store,orchestrator:{} as Orchestrator,repoRoot:root,now});
  registry.setHired([]);s.syncManifest();expect(store.routines.list()).toHaveLength(0);
  registry.setHired(['cio','cro']);s.syncManifest();s.syncManifest();
  expect(s.get(morningId)).toMatchObject({title:'盘前简报',enabled:false,tradingDaysOnly:true,schedule:{expression:'30 8 * * 1-5'}});
  expect(s.get(reviewId)).toMatchObject({title:'复盘简报',enabled:true,tradingDaysOnly:true,schedule:{expression:'30 16 * * 1-5'}});
  s.setEnabled(morningId,true);s.syncManifest();
  expect(s.get(morningId)?.enabled).toBe(true);
  s.setEnabled(morningId,false);s.editManaged(morningId,{title:'我的盘前观察'});s.deleteManaged(reviewId);
  registry.setHired([]);s.syncManifest();registry.setHired(['cio','cro']);s.syncManifest();
  expect(s.get(morningId)).toMatchObject({enabled:false,title:'我的盘前观察'});expect(s.get(reviewId)).toBeUndefined();
});

it('dispatches each director once at its trading-day time and skips a weekday without a session',async()=>{
  let at=new Date('2026-11-27T08:00:00+08:00');
  const dispatch=vi.fn(async(botId:string,input:{taskId:string})=>{
    store.tasks.create({id:input.taskId,botId,startedAt:at.toISOString(),origin:'routine'});
    return {taskId:input.taskId,messageId:'receipt'};
  });
  const scheduler=new RoutineService({registry,store,repoRoot:root,now:()=>at,
    tradingDays:new Set(['2026-11-27']),canStartBriefing:()=>true,orchestrator:{submitProactive:dispatch} as unknown as Orchestrator});
  scheduler.syncManifest();
  scheduler.setEnabled(morningId,true);
  for(const stamp of ['2026-11-27T08:30','2026-11-27T08:30','2026-11-27T16:30','2026-11-30T08:30','2026-11-30T16:30']){
    at=new Date(stamp+':00+08:00');await scheduler.tick();
  }
  expect(dispatch.mock.calls).toEqual([
    ['cio',expect.objectContaining({title:'盘前简报',meta:expect.objectContaining({routineId:morningId})})],
    ['cro',expect.objectContaining({title:'复盘简报',meta:expect.objectContaining({routineId:reviewId})})],
  ]);
});

it('defers dark wakes, retries failed briefings inside the window, and records only one completed result',async()=>{
  expect(macHasFullWake('"System Capabilities" = 9')).toBe(false);
  expect(macHasFullWake('"System Capabilities" = 15')).toBe(true);
  expect(macHasFullWake('')).toBe(false);
  let at=new Date('2026-11-27T08:00:00+08:00'), awake=false;
  const dispatch=vi.fn(async(botId:string,input:{taskId:string})=>{
    store.tasks.create({id:input.taskId,botId,startedAt:at.toISOString(),origin:'routine'});
    return {taskId:input.taskId,messageId:'receipt'};
  });
  const opts={registry,store,repoRoot:root,now:()=>at,canStartBriefing:()=>awake,
    tradingDays:new Set(['2026-11-27']),orchestrator:{submitProactive:dispatch} as unknown as Orchestrator};
  let scheduler=new RoutineService(opts);
  scheduler.syncManifest();
  scheduler.setEnabled(morningId,true);
  at=new Date('2026-11-27T08:30:00+08:00');
  await scheduler.tick();expect(dispatch).not.toHaveBeenCalled();
  expect(scheduler.get(morningId)?.nextRunAt).toBe(at.toISOString());
  at=new Date('2026-11-27T08:33:00+08:00');awake=true;
  await scheduler.tick();
  const first=dispatch.mock.calls[0]![1].taskId;
  expect(scheduler.get(morningId)?.lastRunAt).toBeNull();
  scheduler=new RoutineService(opts);
  await scheduler.tick();expect(dispatch).toHaveBeenCalledTimes(1);
  store.tasks.finish(first,'failed',at.toISOString(),'harness_unavailable');
  await scheduler.tick();expect(dispatch).toHaveBeenCalledTimes(1);
  at=new Date('2026-11-27T08:34:00+08:00');
  await scheduler.tick();expect(dispatch).toHaveBeenCalledTimes(2);
  const second=dispatch.mock.calls[1]![1].taskId;
  store.messages.append({id:'briefing-complete',botId:'cio',taskId:second,role:'bot',kind:'text',content:'盘前简报已生成',createdAt:at.toISOString()});
  store.tasks.finish(second,'done',at.toISOString());
  await scheduler.tick();await scheduler.tick();
  expect(scheduler.get(morningId)?.lastRunAt).toBe(at.toISOString());
  expect(dispatch).toHaveBeenCalledTimes(2);
  at=new Date('2026-11-27T16:30:00+08:00');awake=false;await scheduler.tick();
  at=new Date('2026-11-27T16:46:00+08:00');awake=true;await scheduler.tick();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(scheduler.get(reviewId)?.lastRunAt).toBeNull();
});

it.each([false,true])('migrates an existing morning report and preserves its ID, additions and enabled=%s',(enabled)=>{
  const s=new RoutineService({registry,store,orchestrator:{} as Orchestrator,repoRoot:root,now});
  const old=s.createForBot('cio',{title:'每日投研简报',schedule:{cron:'0 9 * * 1-5',tz:'Asia/Shanghai'},prompt:legacyBriefingPrompt('附加事项XYZ')});
  s.setEnabled(old.id,enabled);
  s.syncManifest();
  expect(morningRoutineId(store)).toBe(old.id);expect(s.get(old.id)?.prompt).toContain('附加事项XYZ');
  expect(s.get(old.id)?.enabled).toBe(enabled);expect(s.get(morningId)).toBeUndefined();
});

it('uses all three weekend news windows, sources security mentions and excludes intraday prices from closed sessions',()=>{
  const input=new DeskInputs(store,root,data),mon=new Date('2026-11-23T08:30:00+08:00');
  for(const date of ['2026-11-20','2026-11-21','2026-11-22']){
    input.noteNews({domestic:{updatedAt:date+'T12:00:00+08:00',entries:[{title:date,url:date}]}},mon);
  }
  const news=input.newsWindows(mon);
  expect(news.filter(i=>i.type==='财经热榜')).toHaveLength(3);
  expect(news.filter(i=>i.type==='新闻覆盖'&&i.scope==='global').every(i=>i.snapshots===0)).toBe(true);
  expect(input.closedDates(mon)).toEqual(['2026-11-18','2026-11-19','2026-11-20']);
  expect(input.closedDates(mon,input.dates.length).slice(-4)).toEqual(['2026-11-17','2026-11-18','2026-11-19','2026-11-20']);
  mkdirSync(join(data,'user'),{recursive:true});
  writeFileSync(join(data,'user/recent-memory.md'),'2026-11-21 宁德时代，观察分红。\n600519 查看估值，不应披露私密补充。');
  const securities=input.securities([{code:'300750.SZ'}],[{code:'300750.SZ'}],true);
  expect(securities).toHaveLength(2);expect(securities[0]?.sources).toEqual(['持仓','关注','短期记忆']);
  expect(JSON.stringify(securities)).not.toContain('私密');expect(input.securities([],[],false)).toEqual([]);
  input.observePositions({positions:[{code:'300750.SZ',qty:100}]},mon);
  input.observePositions({positions:[{code:'300750.SZ',qty:200}]},now());
  expect(input.behavior(now(),'300750','live',10).positionChanges).toHaveLength(1);
  expect(input.behavior(now(),'','simulation',10).positionChanges).toHaveLength(0);
});

function fixture(){
  const states={hired:true,read:true,active:true,calendar:true,stale:false,holdings:[{code:'300750.SZ'}],offset:0,ratio:1};
  const notify=vi.fn();
  const options:TechnicalOptions={store,bus,notifications:{notify} as unknown as NotificationService,names:{'300750.SZ':'宁德时代','600519.SH':'贵州茅台'},
    now:()=>new Date(now().getTime()+states.offset*60_000),hired:()=>states.hired,canReadHoldings:()=>states.read,
    active:()=>states.active,tradingDay:()=>states.calendar,holdings:async()=>states.holdings,
    bars:async()=>({stale:states.stale,bars:Array.from({length:5},(_,i)=>({time:new Date(now().getTime()+(states.offset+(i-4)*5)*60_000).toISOString(),
      open:10,high:11,low:9,close:10,volume_shares:100}))}),
    quote:async()=>({price:10,quote_time:new Date(now().getTime()+states.offset*60_000).toISOString(),volume_ratio:states.ratio,change_pct:null}),
    calculate:async()=>[{name:'测试均线',before:9,after:11,levelBefore:10,levelAfter:10,up:true}]};
  return {watch:new TechnicalWatches(options),options,states,notify};
}
it('merges holdings and explicit monitors; remembers pauses and deletion across clear-out, permission changes and restart',async()=>{
  const {watch,states,options}=fixture();
  await watch.tick();expect(watch.list()[0]?.sources).toEqual(['持仓']);
  watch.edit('300750','start');await watch.tick();expect(watch.list()).toHaveLength(1);
  watch.edit('300750','pause');states.holdings=[];await watch.tick();
  const reopened=new TechnicalWatches(options);expect(reopened.list()[0]).toMatchObject({enabled:false,sources:['客户点名']});
  states.holdings=[{code:'300750.SZ'},{code:'600519.SH'}];await reopened.tick();expect(reopened.list()).toHaveLength(2);
  states.read=false;expect(reopened.list().map(x=>x.code)).toEqual(['300750.SZ']);states.read=true;
  reopened.edit('300750','delete');await reopened.tick();expect(reopened.list()).toMatchObject([{code:'300750.SZ',enabled:false},{code:'600519.SH'}]);
  states.holdings=[];await reopened.tick();expect(reopened.list()).toHaveLength(0);
});

it('publishes only fresh crossings, retains the timestamp and groups repeats and delayed data',async()=>{
  const {watch,states,notify}=fixture();await watch.tick();expect(notify).not.toHaveBeenCalled();
  states.offset=1;states.ratio=2.3;await watch.tick();expect(notify).toHaveBeenCalledTimes(1);
  states.offset=5;await watch.tick();expect(notify).toHaveBeenCalledTimes(2);
  await watch.tick();expect(notify).toHaveBeenCalledTimes(2);
  states.stale=true;states.offset=15;await watch.tick();expect(watch.list()[0]?.state).toContain('延迟');
  states.hired=false;states.offset=20;await watch.tick();expect(notify).toHaveBeenCalledTimes(2);
  states.hired=true;states.calendar=false;await watch.tick();expect(notify).toHaveBeenCalledTimes(2);
});

it('writes readable mmo notices when model analysis is unavailable',async()=>{
  const {watch,states,options,notify}=fixture();
  options.calculate=async()=>[
    {name:'PSY12 与75',before:75,after:66.67,levelBefore:75,levelAfter:75,up:false},
    {name:'成交量与前5周期均量的2倍',before:90000,after:50000,levelBefore:80000,levelAfter:70000,up:false},
  ];
  await watch.tick();
  states.offset=5;
  await watch.tick();
  const summary=notify.mock.calls[0]?.[0].body as string;
  expect(summary).toContain('宁德时代（300750.SZ）');
  expect(summary).toContain('5分钟 K 线收于 10.00 元');
  expect(summary).toContain('最近12根 K 线中上涨的比例从 75% 变为 66.67%，跌破 75%');
  expect(summary).toContain('跌破前5根 K 线平均成交量的2倍');
  expect(summary).not.toContain('T02:');
  const message=store.messages.listByKind('text').find(m=>m.botId==='advisor');
  expect(message?.content).toContain('留意下一根5分钟 K 线收盘时，信号是否仍然成立。');
});

it('evaluates the last completed bar at market close and waits for a new signal after a missing feed',async()=>{
  const {options,states,notify}=fixture();
  const close=Date.parse('2026-11-27T15:00:00+08:00');
  let at=close-5*60_000;
  options.now=()=>new Date(at);
  delete options.quote;
  options.bars=async()=>({stale:states.stale,timeBasis:'end',bars:Array.from({length:5},(_,i)=>({
    time:new Date(at+(i-4)*5*60_000).toISOString(),open:10,high:11,low:9,close:10,volume_shares:100}))});
  const monitor=new TechnicalWatches(options);
  await monitor.tick();
  at=close;
  await monitor.tick();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(store.db.prepare('SELECT bar_time FROM technical_watches').get()?.bar_time).toBe(new Date(close).toISOString());
  at=Date.parse('2026-11-30T10:00:00+08:00');
  await monitor.tick();
  expect(notify).toHaveBeenCalledTimes(1);
});

it('enforces each real API token and exposes an advisor task in settings with the same ID',async()=>{
  const appData=join(data,'http'),config={...loadConfig({CHIVES_REPO_ROOT:root,CHIVES_DATA_DIR:appData}),repoRoot:root,botsDir:join(root,'bots'),
    dataDir:appData,dshHome:join(data,'test-dsh'),port:0,harness:'fake' as const,gatewayUrl:'http://127.0.0.1:1'};
  const app=createApp({config,startSchedulers:false});
  new (await import('../src/dashboard/watchlist.js')).Watchlist(root,appData).add(['300750.SZ'],'manual',now());
  app.registry.setHired(['cio','mmo','cro','analyst','wave_fund']);
  await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
  const post=(path:string,body:object,token:string)=>fetch(base+'/api/internal/'+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)});
  try{
    for(const botId of ['advisor','wave_fund']){
      const t=app.store.tasks.create({botId,startedAt:now().toISOString()});
      const token=app.sessions.issue({botId,taskId:t.id,depth:0});
      const roster=await post('desk/roster',{},token);
      expect(roster.status).toBe(botId==='advisor'?200:403);
      if(botId==='advisor')expect((await roster.json()).find((r:{id:string})=>r.id==='advisor')).toMatchObject({hired:true,accepts:expect.arrayContaining(['watch'])});
      expect((await post('desk/technical',{action:'start',code:'300750'},token)).status).toBe(botId==='advisor'?200:403);
      expect((await post('desk/behavior',{},token)).status).toBe(botId==='advisor'?200:403);
    }
    const rows=await fetch(base+'/api/settings/tasks').then(r=>r.json());
    expect(rows.find((r:{kind:string})=>r.kind==='technical')).toMatchObject({id:'300750.SZ',botId:'advisor',botName:'总顾问',enabled:true});
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));await app.close();}
});

it('uses only closing fund ranks observed on that trading day and records genuine gaps',async()=>{
  const desk=new DeskInputs(store,root,data);
  const collect=vi.fn(async()=>({as_of:'2026-11-27T15:10:05+08:00',data:{rows:[{code:'300750.SZ'}]}}));
  await desk.captureClosingFlows(now(),collect);expect(collect).not.toHaveBeenCalled();
  const close=new Date('2026-11-27T15:10:00+08:00');
  await desk.captureClosingFlows(close,collect);await desk.captureClosingFlows(close,collect);expect(collect).toHaveBeenCalledTimes(4);
  const result=desk.closingFlows(['2026-11-26','2026-11-27'],'out');
  expect(result[0]?.rows).toBeNull();expect(result[2]?.rows).toEqual([{code:'300750.SZ'}]);
});

it('rechecks a failed closing bar after restart and does not replay its signals',async()=>{
  const {watch,options,notify}=fixture();
  const close=Date.parse('2026-11-27T15:00:00+08:00');
  let at=close;
  let stale=false;
  let unavailable=false;
  options.now=()=>new Date(at);
  options.bars=vi.fn(async()=>{
    if(unavailable)throw new Error('行情网关返回 HTTP 503');
    return {timeBasis:'end' as const,stale,bars:Array.from({length:65},(_,i)=>({
      time:new Date(close+(i-64)*300_000).toISOString(),open:10,high:11,low:9,close:10,volume_shares:100}))};
  });
  delete options.quote;
  const calculate=vi.fn(options.calculate);
  options.calculate=calculate;
  await watch.tick();
  at+=60_000;
  unavailable=true;
  await watch.tick();
  expect(watch.list()[0]?.state).toBe('行情源暂不可用');
  expect(store.settings.get('technical.lastFailure.300750.SZ')).toMatchObject({stage:'fetch'});
  unavailable=false;
  const restored=new TechnicalWatches(options);
  at+=2*3600_000;
  stale=true;
  await restored.tick();
  expect(restored.list()[0]?.state).toBe('行情延迟或停牌');
  stale=false;
  at+=300_000;
  calculate.mockRejectedValueOnce(new Error('技术指标服务暂不可用'));
  await restored.tick();
  expect(restored.list()[0]?.state).toBe('技术指标计算失败');
  at+=300_000;
  store.db.exec("CREATE TRIGGER fail_bar_write BEFORE UPDATE OF bar_time ON technical_watches BEGIN SELECT RAISE(ABORT,'test write failure'); END");
  await restored.tick();
  expect(restored.list()[0]?.state).toBe('盯盘结果保存失败');
  expect(store.settings.get('technical.lastFailure.300750.SZ')).toMatchObject({stage:'persist',reason:'test write failure'});
  store.db.exec('DROP TRIGGER fail_bar_write');
  at+=300_000;
  await restored.tick();
  expect(restored.list()[0]?.state).toBe('监测中');
  expect(notify).not.toHaveBeenCalled();
  expect(store.db.prepare('SELECT COUNT(*) AS n FROM technical_events').get()?.n).toBe(0);
  at+=300_000;
  await restored.tick();
  expect(calculate).toHaveBeenCalledTimes(3);
});

it('retries an uncommitted live bar and publishes its fresh crossing once',async()=>{
  const {watch,options,states,notify}=fixture();
  delete options.quote;
  const start=options.now().getTime();
  let barAt=start;
  options.bars=async()=>({timeBasis:'end',stale:false,bars:Array.from({length:65},(_,i)=>({
    time:new Date(barAt+(i-64)*300_000).toISOString(),open:10,high:11,low:9,close:10,volume_shares:100}))});
  const calculate=vi.fn(options.calculate);
  options.calculate=calculate;
  await watch.tick();
  states.offset=5;
  barAt+=300_000;
  calculate.mockRejectedValueOnce(new Error('计算暂时不可用'));
  await watch.tick();
  expect(watch.list()[0]?.state).toBe('技术指标计算失败');
  expect(notify).not.toHaveBeenCalled();
  states.offset=6;
  await watch.tick();
  expect(watch.list()[0]?.state).toBe('监测中');
  states.offset=7;
  await watch.tick();
  expect(calculate).toHaveBeenCalledTimes(2);
  expect(notify).toHaveBeenCalledTimes(1);
});

it('keeps condition triggers and delivered mmo analyses in distinct, readable inbox pages',async()=>{
  const add=(kind:'created'|'triggered'|'trigger_queued',botId='mmo')=>store.watches.addEvent({
    watchId:'rule',botId,kind,actor:'system',taskId:null,before:null,
    after:{label:'跌破约定价格',messageId:'trigger-notice'},detail:'条件已满足',createdAt:now().toISOString(),
  });
  add('created');add('triggered','cio');
  const other=watchInboxPage(store.db,'condition',null).entries[0]!;
  expect(other.botId).toBe('cio');expect(watchInboxUnread(store.db)).toBe(1);
  readWatchInbox(store.db,other.id,now().toISOString());
  add('trigger_queued');add('trigger_queued');
  const queued=watchInboxPage(store.db,'condition',null).entries.filter(x=>x.botId==='mmo');
  expect(queued).toHaveLength(1);
  expect(watchInboxUnread(store.db)).toBe(1);
  for(let i=0;i<8;i++)add('triggered');
  const {watch,states}=fixture();
  await watch.tick();states.offset=5;await watch.tick();
  const condition=watchInboxPage(store.db,'condition',null);
  expect(condition.entries).toHaveLength(6);
  expect(condition.entries[0]).toMatchObject({title:'跌破约定价格',messageId:'trigger-notice',readAt:null});
  const older=watchInboxPage(store.db,'condition',condition.next);
  expect(older.entries).toHaveLength(3);
  expect([...condition.entries,...older.entries].map(x=>x.id)).toContain(queued[0]?.id);
  expect(new Set([...condition.entries,...older.entries].map(x=>x.id)).size).toBe(9);
  const analysis=watchInboxPage(store.db,'analysis',null).entries;
  expect(analysis).toHaveLength(1);
  expect(analysis[0]?.body).toContain('宁德时代');
  expect(analysis[0]?.messageId).toBeTruthy();
  expect(watchInboxUnread(store.db)).toBe(9);
  for(let i=0;i<2;i++)expect(readWatchInbox(store.db,analysis[0]!.id,now().toISOString()).unread).toBe(8);
  expect(watchInboxPage(store.db,'analysis',null).entries[0]?.readAt).toBe(now().toISOString());
  expect(readWatchInbox(store.db,null,now().toISOString()).unread).toBe(0);
  add('triggered');
  expect(watchInboxUnread(store.db)).toBe(1);
});

it('scans every briefing record while bounding individual news and board previews', () => {
  const items = [
    { type: '股票池', code: '600519.SH' },
    { type: '榜单', id: 'hot' },
    ...Array.from({ length: 9 }, (_, i) => ({ type: '榜单条目', id: 'hot', code: i })),
    { type: '新闻覆盖', scope: 'domestic', start: 'a', end: 'b', snapshots: 4 },
    ...Array.from({ length: 900 }, (_, i) => ({
      type: '财经热榜', scope: 'domestic', start: 'a', end: 'b', title: String(i),
      bestRank: 900 - i, lastSeen: i,
    })),
    { type: '新闻覆盖', scope: 'global', start: 'a', end: 'b', snapshots: 0 },
  ];
  const overview = briefingOverview(items);
  expect(overview.scannedTotal).toBe(items.length);
  expect(overview.records).toEqual([items[0]]);
  expect(overview.boards[0]).toMatchObject({ id: 'hot', count: 9 });
  expect(overview.boards[0]?.top).toHaveLength(5);
  expect(overview.news[0]).toMatchObject({ scope: 'domestic', count: 900, snapshots: 4 });
  expect(overview.news[0]?.top[0]).toMatchObject({ title: '899', offset: 911 });
  expect(overview.news[1]).toMatchObject({ scope: 'global', count: 0, snapshots: 0, top: [] });
});

it('synchronizes followed and held symbols into one technical watch and preserves explicit pauses',async()=>{
 const known={'300750.SZ':'宁德时代','600519.SH':'贵州茅台'};
 let following=[{code:'300750.SZ',name:known['300750.SZ']}];
 let positions=[...following,{code:'600519.SH',name:known['600519.SH']}];
 const notifications=new NotificationService({store,bus,now});
 const monitor=new TechnicalWatches({store,bus,notifications,now,names:known,hired:()=>true,canReadHoldings:()=>true,
  active:()=>true,tradingDay:()=>false,holdings:async()=>positions,automaticFollowed:()=>following,
  calculate:async()=>[],bars:async()=>({bars:[],stale:false})});
 await monitor.tick();
 expect(monitor.list()).toMatchObject([
  {code:'300750.SZ',sources:['持仓','自选股']},{code:'600519.SH',sources:['持仓']},
 ]);
 monitor.edit('300750.SZ','pause');
 positions=positions.slice(1);
 await monitor.tick();
 expect(monitor.list()[0]).toMatchObject({enabled:false,sources:['自选股']});
 following=[];
 await monitor.tick();
 expect(monitor.list().map(row=>row.code)).toEqual(['600519.SH']);
 monitor.edit('600519.SH','delete');
 await monitor.tick();
 expect(monitor.list()[0]).toMatchObject({enabled:false,sources:['持仓']});
 monitor.edit('600519.SH','resume');
 expect(monitor.list()[0]).toMatchObject({enabled:true,sources:['持仓']});
});

it('refreshes expiring fund sessions in memory without replacing an in-flight calendar',async()=>{
  const desk=new DeskInputs(store,root,data);
  const prior=desk.dates;
  const at=new Date(prior.at(-1)!+'T12:00:00+08:00');
  mkdirSync(join(data,'config'));
  const refresh=vi.fn(async()=>writeFileSync(join(data,'config','trade_calendar.json'),JSON.stringify([...prior,'2099-01-05'])));
  await desk.refreshCalendar(at,data,refresh);
  await desk.refreshCalendar(at,data,refresh);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(desk.dates.at(-1)).toBe('2099-01-05');
  expect(prior).not.toContain('2099-01-05');
});
