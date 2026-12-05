import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import {createApp} from '../src/app.js';
import {buildCatalog,loadBots,botSkillsDir} from '../src/bots/index.js';
import {BotRegistry} from '../src/bots/registry.js';
import {closeServer,listen,repoRoot,testConfig,makeBot} from './support.js';

it('inherits six shared groups without per-role grants and revokes them for all built-in and custom roles',async()=>{
 const data=await mkdtemp(join(tmpdir(),'chives-shared-'));
 const real=loadBots(join(repoRoot,'bots'),buildCatalog(repoRoot));
 const bots=[...real.list(),makeBot({id:'extra_role'})];
 const registry=new BotRegistry(bots,new Map(bots.map(b=>[b.id,real.get(b.id)?real.personaText(b.id):'新岗位'])),'');
 const app=createApp({config:testConfig(data),registry,startSchedulers:false});
 const base=await listen(app.server),api=base+'/api/settings/desk/capabilities';
 const headers={'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'};
 const toggle=(group:string,id:string,enabled:boolean)=>fetch(api,{method:'POST',headers,body:JSON.stringify({action:'set-global',group,id,enabled})});
 const profile=async(id:string)=>(await (await fetch(base+'/api/bots/'+id+'/assets')).json()).profile;
 try{
  expect(real.residents().map(bot=>bot.id)).toContain('cef');
  expect(bots).toHaveLength(real.list().length+1);
  const original=await profile('ceo');
  expect(original.tools).toContain('propose_user_attribute');
  expect(original.strategies).toContain('zhushenglang');
  const groups={skills:original.skills[0],tools:'propose_user_attribute',databases:'daily.sqlite',strategies:'zhushenglang',mcp:'portfolio',sources:'cn_market'};
  for(const bot of bots){
   const p=await profile(bot.id);
   for(const [group,id] of Object.entries(groups)){expect(p[group]).toEqual(original[group]);expect(p[group]).toContain(id)}
  }
  expect((await toggle('tools','not-registered',false)).status).toBe(400);
  for(const [group,id] of Object.entries(groups))expect((await toggle(group,id,false)).status).toBe(200);
  for(const bot of bots){
   const p=await profile(bot.id);
   for(const [group,id] of Object.entries(groups))expect(p[group]).not.toContain(id);
   expect(p.mcp).not.toContain('cn_market');expect(p.mcp).not.toContain('strategy');
   expect(await readdir(botSkillsDir(data,bot.id))).not.toContain(groups.skills);
   expect((await fetch(base+'/api/strategies/zhushenglang/pools?botId='+bot.id)).status).toBe(403);
  }
  for(const [group,id] of Object.entries(groups))expect((await toggle(group,id,true)).status).toBe(200);
  expect((await profile('extra_role')).mcp).toEqual(original.mcp);
 }finally{app.sse.closeAll();await closeServer(app.server);await app.close();await rm(data,{recursive:true,force:true})}
},30000);
