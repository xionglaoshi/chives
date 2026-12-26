import {officialFixtureBots} from './support.js';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import {createApp} from '../src/app.js';
import {buildCatalog,loadBots,botSkillsDir} from '../src/bots/index.js';
import {CapabilityCenter} from '../src/harness/capability-center.js';
import {closeServer,listen,repoRoot,testConfig} from './support.js';

it('inherits six shared groups for the advisor and limits the fund manager to strategy and user read and proposal tools',async()=>{
 const data=await mkdtemp(join(tmpdir(),'chives-shared-'));
 const real=loadBots(officialFixtureBots(),buildCatalog(repoRoot));
 const bots=real.list(),registry=real;
 const app=createApp({config:testConfig(data),registry,startSchedulers:false});
 const base=await listen(app.server),api=base+'/api/settings/desk/capabilities';
 const headers={'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'};
 const toggle=(group:string,id:string,enabled:boolean)=>fetch(api,{method:'POST',headers,body:JSON.stringify({action:'set-global',group,id,enabled})});
 const profile=async(id:string)=>(await (await fetch(base+'/api/bots/'+id+'/assets')).json()).profile;
 try{
  expect(real.residents().map(bot=>bot.id)).toEqual(['advisor']);
  const original=await profile('advisor');
  expect(original.tools).toContain('propose_user_attribute');
  expect(original.strategies).toContain('zhushenglang');
  expect(original.mcp).not.toContain('paper_broker');
  expect(original.mcp).not.toContain('portfolio');
  const groups={skills:original.skills[0],tools:'propose_user_attribute',databases:'daily.sqlite',strategies:'zhushenglang',mcp:'profile',sources:'cn_market'};
  const fund=await profile('wave_fund');
  expect(fund).toMatchObject({mcp:expect.arrayContaining(['strategy','cn_market']),strategies:['zhushenglang'],databases:[],sources:expect.arrayContaining(['cn_market','cn_l2'])});
  expect(fund.tools).toEqual(expect.arrayContaining(['read_user_attributes','remember','recall_memory']));
  expect(fund.tools).toContain('propose_user_attribute');
  expect(fund.tools).not.toContain('routine_create');
  for(const [group,id] of Object.entries(groups))expect(original[group]).toContain(id);
  expect((await toggle('tools','not-registered',false)).status).toBe(400);
  for(const [group,id] of Object.entries(groups))expect((await toggle(group,id,false)).status).toBe(200);
  for(const bot of bots){
   const p=await profile(bot.id);
   for(const [group,id] of Object.entries(groups))expect(p[group]).not.toContain(id);
   expect(p.mcp).not.toContain('cn_market');
   if(bot.id!=='advisor')expect(p.mcp).not.toContain('strategy');
   expect(await readdir(botSkillsDir(data,bot.id))).not.toContain(groups.skills);
   expect((await fetch(base+'/api/strategies/zhushenglang/pools?botId='+bot.id)).status).toBe(403);
  }
  for(const [group,id] of Object.entries(groups))expect((await toggle(group,id,true)).status).toBe(200);
  expect((await profile('advisor')).mcp).toEqual(original.mcp);
  expect((await profile('wave_fund')).mcp).toEqual(expect.arrayContaining(['strategy','cn_market']));
 }finally{app.sse.closeAll();await closeServer(app.server);await app.close();await rm(data,{recursive:true,force:true})}
},30000);

it('preserves narrower saved permissions when a strategy is assigned',async()=>{
 const data=await mkdtemp(join(tmpdir(),'chives-manager-restrictions-'));
 const catalog=buildCatalog(repoRoot),registry=loadBots(officialFixtureBots(),catalog);
 const app=createApp({config:testConfig(data),registry,startSchedulers:false});
 try{
  const original=registry.get('wave_fund')!;
  const manager={...original,id:'private_strategy_manager'};
  const limited={id:manager.id,name:'限权经理',englishTitle:'Restricted manager',
   role:manager.role,headline:'核对授权',persona:'验证为该经理配置的权限。',permissions:['userRead'],mcp:[],
   tools:['read_user_attributes','portfolio_snapshot','propose_user_attribute','memory_write','handoff_request']};
  const center=new CapabilityCenter(app.store,data,catalog,()=>registry.list(),id=>id===manager.id?limited:undefined);
  const effective=center.profile(manager);
  expect(effective.tools).toEqual(['portfolio_snapshot','read_user_attributes']);
  expect(effective.mcp).toEqual([]);
  expect(effective.sources).toEqual([]);
  expect(effective.strategies).toEqual(['zhushenglang']);
 }finally{await app.close();await rm(data,{recursive:true,force:true});}
});
