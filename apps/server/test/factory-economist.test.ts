import {officialFixtureBots} from './support.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,renameSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createApp} from '../src/app.js';
import {Store} from '../src/store/index.js';
import {closeServer,listen,repoRoot,testConfig} from './support.js';

it.each(['fresh','upgraded'])('ships the advisor and strategy manager and retires old assignments on a %s installation',async mode=>{
 const data=mkdtempSync(join(tmpdir(),'factory-economist-'));
 const config={...testConfig(data),botsDir:officialFixtureBots()};
 const own='保留本机已有的宏观研究个性。'.repeat(12), uuid=randomUUID();
 const memory=join(data,'bots/cef/memory/macro.md');
 if(mode==='upgraded'){
  const db=Store.open(data);
  db.settings.set('bots.custom.v1',{entries:[{uuid,version:2,history:[],profile:{id:'cef',name:'首席经济学家',englishTitle:'Chief Economist',role:'负责从全球宏观经济的变化中研判对中国股市的影响。',headline:'分析宏观',persona:own,portrait:'investor-wood'}}],retired:{}});
  db.settings.set('bots.custom.permanent.v1',[uuid]);
  db.settings.set('bot.portrait/mmo','investor-buffett');
  const at='2026-12-01T00:00:00Z';
  const task=db.tasks.create({botId:'cef',startedAt:at});
  db.messages.append({id:'old-macro-note',botId:'cef',taskId:task.id,role:'user',kind:'text',content:'旧会话',createdAt:at});
  db.tasks.finish(task.id,'done',at);
  db.tasks.create({id:'legacy-running',botId:'cio',startedAt:at});
  db.routines.create({id:'legacy-routine',botId:'cio',source:'manifest',title:'盘前简报',
   schedule:{kind:'cron',expression:'30 8 * * 1-5',tz:'Asia/Shanghai'},prompt:'盘前观察',
   tradingDaysOnly:true,enabled:true,createdAt:at,nextRunAt:null});
  db.close();
  mkdirSync(join(data,'bots/cef/memory'),{recursive:true});writeFileSync(memory,'旧记忆');
 }
 const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
 try{
 for(let boot=0;boot<2;boot++){
  const app=createApp({config,startSchedulers:false});
  try{
   const base=await listen(app.server);
   const api=(path:string,method='GET',body?:object)=>fetch(base+'/api/settings/desk/'+path,{method,headers,...(body?{body:JSON.stringify(body)}:{})});
   const rows=await (await api('employment')).json();
   expect(rows).toHaveLength(21);
   expect(rows.filter((row:{id:string})=>['advisor','wave_fund'].includes(row.id))).toEqual([
    {id:'advisor',name:'总顾问',hired:true,permanent:true},
    {id:'wave_fund',name:'主升浪',hired:boot===1,permanent:false},
   ]);
   const bots=await (await fetch(base+'/api/bots')).json();
   expect(bots).toHaveLength(21);
   expect(bots.filter((b:{hired:boolean})=>b.hired).map((b:{id:string})=>b.id)).toEqual(boot?['advisor','wave_fund']:['advisor']);
   expect((await api('custom-bots','POST',{action:'trash',id:'cef',version:2})).status).toBe(410);
   expect((await api('custom-bots')).status).toBe(410);
   const account=await (await api('funds/wave_fund')).json();
   expect(account.initial).toBe(1_000_000);
   expect(account.status).toBe(boot?'running':'new');
   expect(await (await api('funds/wave_fund?view=decision')).json()).toEqual({decision:null});
   expect((await api('funds/wave_fund?view=decision&date=unknown')).status).toBe(400);
   if(!boot){
     const clone=await api('funds/wave_fund','PUT',{action:'clone'});
     expect(await clone.json()).toMatchObject({initial:1000000,status:'running',last:null});
     expect((await api('funds/wave_fund','PUT',{action:'clone'})).status).toBe(409);
     for(const [action,status] of [['pause','paused'],['resume','running'],['archive','archived'],['restore','running']]){
       expect(await (await api('funds/wave_fund','PUT',{action})).json()).toMatchObject({status});
       expect(app.registry.isHired('wave_fund')).toBe(status!=='archived');
     }
     const firstPage=await (await api('signal-events?kind=fund.lifecycle&subject=wave_fund&limit=2')).json();
     expect(firstPage.events.map((event:{payload:{action:string}})=>event.payload.action)).toEqual(['clone','pause']);
     const nextPage=await (await api(`signal-events?kind=fund.lifecycle&subject=wave_fund&after=${firstPage.next}`)).json();
     expect(nextPage.events.map((event:{payload:{action:string}})=>event.payload.action)).toEqual(['resume','archive','restore']);
     expect((await api('signal-events?kind=unknown')).status).toBe(400);
     expect((await fetch(base+'/api/settings/desk/signal-events')).status).toBe(403);
   }
   if(mode==='fresh' && boot===0){
    const portraitIds = bots.map((bot: {portraitId: string}) => bot.portraitId);
    expect(new Set(portraitIds).size).toBe(bots.length);
    const catalog: {id: string; group: string}[] = await (await fetch(base+'/api/bot-portraits')).json();
    const groupsById = new Map(catalog.map(({id, group}) => [id, group]));
    expect(portraitIds.every((id: string) => groupsById.has(id))).toBe(true);
    const managerGroups = bots
      .filter((bot: {id: string}) => bot.id !== 'advisor')
      .map((bot: {portraitId: string}) => groupsById.get(bot.portraitId));
    expect(new Set(managerGroups)).toEqual(new Set(['man','woman']));
    const files = portraitIds.map((id: string) => readFileSync(join(repoRoot,'apps/web/public/bot-portraits',`${id}.webp`)));
    expect(new Set(files.map((file: Buffer) => createHash('sha256').update(file).digest('hex'))).size).toBe(bots.length);
    const id='wave_fund';
    const before=await (await api('bot-persona?botId='+id)).json();
    expect(typeof before.persona).toBe('string');
    const rejected=await api('bot-persona','POST',{botId:id,action:'save',revision:before.revision,persona:'测试人格'});
    expect(rejected.status).toBe(405);
    expect((await api('bot-persona','POST',{botId:id,action:'reset',revision:before.revision})).status).toBe(405);
    expect(await (await api('bot-persona?botId='+id)).json()).toEqual(before);
    expect(app.registry.get(id)?.strategies).toEqual(['zhushenglang']);
    expect(app.registry.get(id)?.memory.user).toBe('read');
    expect((await api('bot-guide?botId='+id,'PUT',{role:'模拟交易'})).status).toBe(405);
    expect(await (await api('bot-guide?botId='+id)).json()).toEqual({role:''});
   }
   if(mode==='upgraded'){
    expect(app.store.messages.get('old-macro-note')?.botId).toBe('cef');
    expect(readFileSync(memory,'utf8')).toBe('旧记忆');
    expect(app.store.settings.get('bots.custom.v1')).toBeUndefined();
    expect(app.store.tasks.get('legacy-running')?.status).toBe('cancelled');
    expect(app.store.routines.list()).toEqual([]);
    expect(app.store.settings.get('migration.fund-managers.v1')).toMatchObject({
     routines:[{id:'legacy-routine',bot_id:'cio'}], running:[{id:'legacy-running'}],
     custom:{entries:[{uuid,profile:{id:'cef',persona:own}}]},
    });
   }
  }finally{await closeServer(app.server);await app.close();}
 }
 }finally{rmSync(data,{recursive:true,force:true});}
});

it('can clone each official market template once with a distinct empty simulation account',async()=>{
 const data=mkdtempSync(join(tmpdir(),'factory-market-clone-'));
 const app=createApp({config:{...testConfig(data),botsDir:officialFixtureBots()},startSchedulers:false});
 try{
   const base=await listen(app.server);
   const path=(part:string)=>base+'/api/settings/desk/'+part;
   const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
   const options={method:'PUT',headers,
     body:JSON.stringify({action:'clone'})};
   const catalog=await (await fetch(path('strategy-catalog'),{headers})).json() as {
     botId:string;summary:string;principle:string;history:string;example:string;sources:{title:string;url:string}[];
   }[];
   expect(catalog).toHaveLength(20);
   const ids:string[]=[];
   for(const spec of catalog){
     expect(spec.summary.length).toBeLessThanOrEqual(100);
     expect([spec.principle,spec.history,spec.example].every(value=>value.trim())).toBe(true);
     expect(spec.sources.every(source=>source.title&&new URL(source.url).protocol==='https:')).toBe(true);
     expect(spec.sources.length).toBeGreaterThan(0);
     const endpoint=path('funds/'+spec.botId);
     const first=await fetch(endpoint,options);
     expect(first.status).toBe(200);
     const account=await first.json();
     expect(account).toMatchObject({initial:1_000_000,status:'running',days:0,last:null,trades:[]});
     ids.push(account.id);
     expect((await fetch(endpoint,options)).status).toBe(409);
   }
   expect(new Set(ids).size).toBe(20);
 }finally{
   await closeServer(app.server);
   await app.close();
   rmSync(data,{recursive:true,force:true});
 }
});

it('keeps a missing account frozen across server restart without blocking other managers',async()=>{
 const data=mkdtempSync(join(tmpdir(),'factory-missing-fund-'));
 const config={...testConfig(data),botsDir:officialFixtureBots()};
 const directory=join(data,'funds','wave_fund');
 const recovery=join(data,'preserved-fund');
 let accountId:string|undefined;
 try{
  for(const phase of ['clone','missing','restored']){
   if(phase==='missing')renameSync(directory,recovery);
   if(phase==='restored')renameSync(recovery,directory);
   const app=createApp({config,startSchedulers:false});
   try{
    const base=await listen(app.server);
    const funds=base+'/api/settings/desk/funds/';
    const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
    const clone=(bot:string)=>fetch(funds+bot,{method:'PUT',headers,body:JSON.stringify({action:'clone'})});
    const wave=()=>fetch(funds+'wave_fund',{headers});
    if(phase==='clone'){
      const response=await clone('wave_fund');
      expect(response.status).toBe(200);
      ({id:accountId}=await response.json());
      expect(accountId).toBeTruthy();
    }else if(phase==='missing'){
      expect((await wave()).status).toBe(409);
      expect((await clone('wave_fund')).status).toBe(409);
      expect((await clone('turtle_fund')).status).toBe(200);
    }else{
      const report=await wave();
      expect(report.status).toBe(200);
      expect(await report.json()).toMatchObject({status:'running',id:accountId});
      expect((await clone('turtle_fund')).status).toBe(409);
    }
   }finally{await closeServer(app.server);await app.close();}
  }
 }finally{rmSync(data,{recursive:true,force:true});}
});
