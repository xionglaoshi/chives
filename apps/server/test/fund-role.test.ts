import {expect,it,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkFundRole,renderFundRole,taskRole} from '../src/bots/fund-role.js';
import {transferActiveWatches} from '../src/bots/employment.js';
import {createApp} from '../src/app.js';
import type {HostDriver} from '../src/harness/host.js';
import {installWaveFund} from './fixtures/install-wave-fund.js';
import {roleFixture as fields} from './fixtures/publication.js';
import {closeServer,listen,repoRoot,testConfig} from './support.js';

it('accepts complete quoted answers without accepting a dangling quote or an incomplete sentence',()=>{
 const quoted={...fields,communication:'我会回答“'+fields.communication+'”'};
 checkFundRole(renderFundRole(quoted));
 expect(()=>renderFundRole({...quoted,communication:'我会回答“'+fields.communication.slice(0,-1)+'”'})).toThrow();
 expect(()=>renderFundRole({...quoted,communication:fields.communication+'”'})).toThrow();
});
it('requires ten distinct paragraphs, complete sentences and both length budgets',()=>{
 const copy=renderFundRole(fields);
 checkFundRole(copy);
 expect(()=>checkFundRole({...copy,duties:copy.duties.replace('调研与证据','调研与资料')})).toThrow();
 expect(()=>renderFundRole({...fields,discipline:fields.stance})).toThrow();
 expect(()=>renderFundRole({...fields,stance:fields.stance+fields.stance})).toThrow();
 expect(()=>renderFundRole({...fields,buy:fields.buy.slice(0,-1)})).toThrow();
 expect(()=>renderFundRole({...fields,mission:'待填写。'})).toThrow();
 expect(()=>renderFundRole(Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.slice(0,52)+'。'])))).toThrow();
});

it('selects complete role paragraphs and keeps old unstructured roles readable',()=>{
 const copy=renderFundRole(fields);
 const core=taskRole(copy,'你好');
 expect(core).toContain(fields.mission);
 expect(core).toContain(fields.stance);
 expect(core.length).toBeLessThan(300);
 expect(core).not.toContain(fields.buy);
 const message=taskRole(copy,'今天为什么没买？');
 for(const key of ['buy','discipline','communication'] as const)expect(message).toContain(fields[key]);
 expect(message).not.toContain(fields.exit);
 const review=taskRole(copy,'复盘');
 expect(review).toContain(fields.review);
 expect(review).toContain(fields.disproof);
 const full=taskRole(copy,'列出完整职责与人格');
 for(const v of Object.values(fields))expect(full).toContain(v);
 expect(taskRole({duties:'只做研究',persona:'审慎核对'},'你好')).toContain('只做研究\n审慎核对');
});

it('loads the current approved revision into real host and meeting contexts without changing the account',async()=>{
 // An approved revision schedules a sync. Keep all fixture traffic on loopback.
 vi.stubEnv('CHIVESMCP_HUB','http://127.0.0.1:1');
 const dir=await mkdtemp(join(tmpdir(),'chives-role-'));
 installWaveFund(dir,repoRoot);
 await mkdir(join(dir,'user/portfolio'),{recursive:true});
 await writeFile(join(dir,'user/portfolio/watchlist.json'),JSON.stringify({schemaVersion:1,entries:[{code:'000528.SZ',name:'柳工'}]}));
 const app=createApp({config:{...testConfig(dir),botsDir:join(repoRoot,'bots'),legacyFundTemplates:false,harness:'host'},watchEngineUrl:'http://127.0.0.1:1',startSchedulers:false});
 const base=await listen(app.server);
 try{
  const bot=app.registry.get('wave_fund')!;
  const task=app.store.tasks.create({botId:bot.id,startedAt:new Date().toISOString()});
  const host=(app.orchestrator as unknown as {driver:HostDriver}).driver;
  const enqueue=(q:string)=>host.contextFor!(bot,task,q);
  const prev=enqueue('你好').persona;
  const url=base+'/api/settings/desk/fund-bot-revisions?botId='+bot.id;
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const call=async(body?:object)=>{
   const res=await fetch(url,body?{headers,method:'POST',body:JSON.stringify(body)}:{headers});
   const value=await res.json();expect(res.status,JSON.stringify(value).slice(0,160)).toBe(200);
   return value;
  };
  const copy=renderFundRole(fields);
  const root=join(dir,'bots',bot.id);
  const account=join(root,'fund','account.json');
  const ledger=await readFile(account,'utf8');
  const draft=await call({action:'propose',proposal:{base:(await call()).digest,reason:'按测试定稿更新职责与人格，交易规则保持不变。',changes:copy}});
  expect(enqueue('你好').persona).toEqual(prev);
  await call({action:'approve',id:draft.id});
  expect(await readFile(account,'utf8')).toEqual(ledger);
  for(const key of ['persona','duties'] as const)expect((await readFile(join(root,key+'.md'),'utf8')).trim()).toEqual(copy[key]);
  const lite=enqueue('你好');
  expect(lite.persona).toContain(fields.mission);
  expect(lite.persona).not.toContain(fields.communication);
  expect(lite.tools).toEqual([]);
  const exit=enqueue('为什么没有卖出？');
  expect(exit.persona).toContain(fields.exit);
  expect(exit.persona).toContain(fields.communication);
  expect(exit.persona).not.toContain(fields.buy);
  expect(exit.tools).not.toContain('read_user_attributes');
  expect(enqueue('结合我的风险偏好分析持仓').tools).toContain('read_user_attributes');
  const meeting=host.meetingContext!(bot,true,[],'如何买入');
  expect(meeting.persona).toContain(fields.buy);
  expect(meeting.persona).not.toContain(fields.exit);
  expect(meeting.tools).not.toContain('read_user_attributes');
  expect(meeting.tools).not.toContain('memory_write');
  const direct=(path:string,body:object={})=>fetch(base+'/api/internal/'+path,{
   method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+app.sessions.issue({botId:bot.id,taskId:task.id,depth:0})},
   body:JSON.stringify(body),
  });
  expect((await direct('routines/list')).status).toBe(200);
  expect((await direct('user/attributes',{keys:[]})).status).toBe(200);
  expect((await direct('user/apply')).status).toBe(403);
  const created=await direct('watch-plans/create',{code:'000528.SZ',label:'回踩提醒',when:[{type:'price_cross',direction:'down',level:7.71}],expires_in_days:5,note:'跟踪量能'});
  const watch=await created.json();
  expect(created.status,JSON.stringify(watch)).toBe(200);
  transferActiveWatches(app.store,app.registry,new Date());
  expect(app.store.watches.get(watch.id)?.botId).toBe(bot.id);
 }finally{
  vi.unstubAllEnvs();
  app.sse.closeAll();await closeServer(app.server);await app.close();await rm(dir,{recursive:true,force:true});
 }
},30000);

it('uses the same dated research calculations for the advisor and a fund, and honors revocation',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'chives-research-access-'));
 const daily=join(dir,'daily.sqlite'),db=new DatabaseSync(daily);
 db.exec('CREATE TABLE calendar(date TEXT); CREATE TABLE bars(code TEXT,date TEXT,open REAL,close REAL,high REAL,low REAL,volume REAL,amount REAL,adj_factor REAL);');
 for(const day of [1,2,3]){
  const date='2024-04-0'+day;
  db.prepare('INSERT INTO calendar VALUES(?)').run(date);
  for(const code of ['000528.SZ','600519.SH'])db.prepare('INSERT INTO bars VALUES(?,?,10,?,20,2,100,1000,1)').run(code,date,day+9);
 }
 db.close();
 installWaveFund(dir,repoRoot);
 vi.stubEnv('CN_DAILY_STORE_DB',daily);
 const app=createApp({config:{...testConfig(dir),botsDir:join(repoRoot,'bots'),legacyFundTemplates:false},startSchedulers:false});
 const base=await listen(app.server);
 try{
  for(const botId of ['advisor','wave_fund']){
   const task=app.store.tasks.create({botId,startedAt:new Date().toISOString()});
   const token=app.sessions.issue({botId,taskId:task.id,depth:0});
   const run=(id:string)=>fetch(base+'/api/internal/research/'+id,{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify({code:'000528',sessions:3,...(id==='compare'?{peer:'600519'}:{})})});
   for(const id of ['market_breadth','daily_window','drawdown','volume_profile','breakout_history','compare']){
    const r=await run(id);
    expect(await r.json()).toMatchObject({query:{tool:id},result:{code:'000528.SZ',asOf:'2024-04-03',returnPct:20}});
   }
   for(const disabled of ['tools/daily_window','databases/daily.sqlite']){
    app.store.settings.set('capabilities/disabled-v1',[disabled]);
    expect((await run('daily_window')).status).toBe(403);
    app.store.settings.set('capabilities/disabled-v1',[]);
   }
  }
 }finally{
  vi.unstubAllEnvs();app.sse.closeAll();await closeServer(app.server);await app.close();await rm(dir,{recursive:true,force:true});
 }
},30000);
