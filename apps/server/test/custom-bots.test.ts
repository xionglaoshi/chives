import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {Store} from '../src/store/index.js';
import {loadBots,buildCatalog} from '../src/bots/index.js';
import {BotEmployment} from '../src/bots/employment.js';
import {CustomBots,permanentCustomBotsKey} from '../src/bots/custom.js';
it('keeps custom identity across restart, dismissal and restore, reserves retired ids',()=>{
 const dir=mkdtempSync(join(tmpdir(),'roster-')),root=resolve('../..');
 const open=()=>{
  const store=Store.open(dir),registry=loadBots(join(root,'bots'),buildCatalog(root));
  const custom=new CustomBots(store,registry),employment=new BotEmployment(store,registry);
  return {store,registry,custom,hire:(value:boolean)=>employment.update({expected:Object.fromEntries(employment.list().map(b=>[b.id,b.hired])),hiredIds:employment.list().filter(b=>b.id==='mra'?value:b.hired).map(b=>b.id)})};
 };
 let a=open();
 try{
 const p={id:'mra',name:'宏观研究员',englishTitle:'Macro Research Analyst',role:'研究货币政策与市场流动性，定期核对宏观数据来源及修订。',headline:'研究宏观变化',persona:'核对宏观数据和原始口径。'.repeat(12)};
 expect(()=>a.custom.save({...p,id:'ceo'})).toThrow();
 a.custom.save(p);a.hire(true);const uuid=a.custom.state().entries[0]?.uuid;
 expect(()=>a.custom.lifecycle('mra',1,'trash')).toThrow();
 a.store.close();a=open();expect(a.registry.isHired('mra')).toBe(true);
 expect(a.registry.personaText('mra')).toContain(p.persona);
 a.hire(false);a.custom.lifecycle('mra',1,'trash');expect(a.registry.get('mra')).toBeUndefined();
 a.custom.lifecycle('mra',2,'restore');expect(a.custom.state().entries[0]?.uuid).toBe(uuid);
 expect(a.registry.isHired('mra')).toBe(false);a.hire(true);a.hire(false);
 a.custom.lifecycle('mra',3,'trash');a.custom.lifecycle('mra',4,'purge');
 expect(a.registry.nameFor('mra')).toBe(p.name);expect(()=>a.custom.save(p)).toThrow();
 expect(a.registry.isHired('ceo')).toBe(true);
 }finally{a.store.close();rmSync(dir,{recursive:true,force:true})}
});

import {CapabilityCenter} from '../src/harness/capability-center.js';
import {updateEntry,mountConnections} from '../src/settings/mcp-connections.js';
import {connect} from '../src/settings/mcp-client.js';
import {choosePeers} from '../src/delegations/team.js';
it('scales to 20 and 50 registered roles, with isolated restrictions and a stable resident roster',()=>{
 const dir=mkdtempSync(join(tmpdir(),'scale-')),root=resolve('../..'),store=Store.open(dir);
 try{
 const catalog=buildCatalog(root),registry=loadBots(join(root,'bots'),catalog);
 const custom=new CustomBots(store,registry),employment=new BotEmployment(store,registry);
 const residents=registry.residents().map(b=>b.id);
 const center=new CapabilityCenter(store,dir,catalog,()=>registry.list(),id=>custom.profile(id));
 for(const count of [20,50]){
 while(registry.list().length<count){
 const i=registry.list().length;
 custom.save({id:'desk'+i,name:'专题研究员'+i,englishTitle:'Sector Analyst',role:'聚焦行业供需变化，核查上市公司财报披露及中长期供给约束。',headline:'核查供需',persona:'根据公开数据核对供需变化。'.repeat(12),...(i===19?{permissions:[],tools:[],strategies:[],skills:[],mcp:[]}:{})});
 }
 const rows=employment.list();
 employment.update({expected:Object.fromEntries(rows.map(b=>[b.id,b.hired])),hiredIds:rows.map(b=>b.id)});
 expect(registry.active()).toHaveLength(count);
 expect(registry.residents().map(b=>b.id)).toEqual(residents);
 const newest=registry.get('desk'+(count-1))!;
 expect(registry.get('ceo')!.can_delegate_to).toContain(newest.id);
 expect(choosePeers(registry.get('ceo')!,newest.name+' 请复核行业变化',()=>true,registry.active())).toContain(newest.id);
 expect(center.profile(registry.get('desk19')!).tools).toEqual([]);
 expect(center.profile(registry.get('desk19')!).mcp).toEqual([]);
 expect(center.profile(registry.get('ceo')!).tools).toContain('delegate');
 expect(registry.get('desk19')!.memory.user).toBe('none');
 }
 }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});

import {backupPersonal,restorePersonal} from '../src/settings/personal-backup.js';
it('transfers custom versions and employment together and rejects tampered privileges',()=>{
 const root=resolve('../..'),catalog=buildCatalog(root);
 const a=mkdtempSync(join(tmpdir(),'export-')),b=mkdtempSync(join(tmpdir(),'import-'));
 const source=Store.open(a),dest=Store.open(b);
 try{
 const reg=loadBots(join(root,'bots'),catalog),custom=new CustomBots(source,reg);
 const profile={id:'mra',name:'宏观研究员',englishTitle:'Macro Research Analyst',role:'研究货币政策与市场流动性，定期核对宏观数据来源及修订。',headline:'研究宏观变化',persona:'核对宏观数据和原始口径。'.repeat(12)};
 custom.save(profile);custom.save({...profile,headline:'核对宏观变化'},1);
 source.settings.set('bots.hired.v1',['mra','ceo']);
 const backup=backupPersonal(a,source);
 restorePersonal(b,dest,backup);
 const next=loadBots(join(root,'bots'),catalog),restored=new CustomBots(dest,next);
 new BotEmployment(dest,next);
 expect(restored.state()).toEqual(custom.state());
 expect(next.isHired('mra')).toBe(true);
 const tampered=JSON.parse(JSON.stringify(backup));
 tampered.preferences['bots.custom.v1'].entries[0].profile.permanent=true;
 expect(()=>restorePersonal(b,dest,tampered)).toThrow();
 expect(restored.state()).toEqual(custom.state());
 }finally{source.close();dest.close();for(const dir of [a,b])rmSync(dir,{recursive:true,force:true})}
});

it('resolves legacy portraits on custom profiles, including saved history',()=>{
 const dir=mkdtempSync(join(tmpdir(),'custom-portrait-')),root=resolve('../..'),store=Store.open(dir);
 try{
  const registry=loadBots(join(root,'bots'),buildCatalog(root));
  const profile={id:'mra',name:'宏观研究员',englishTitle:'Macro Research Analyst',
    role:'负责从全球宏观经济的变化中研判对中国股市的影响。',headline:'分析宏观',persona:'根据公开数据核对宏观变化。'.repeat(12)};
  const portrait='investor-xu';
  store.settings.set('bots.custom.v1',{entries:[{uuid:'legacy',version:2,profile:{...profile,portrait},
    history:[{...profile,portrait:'investor-wood'}]}],retired:{}});
  const custom=new CustomBots(store,registry);
  expect(registry.get('mra')?.portrait_id).toBe('portrait-white');
  expect(custom.state().entries[0]?.history[0]?.portrait).toBe('portrait-rosewell');
  custom.save({...profile,portrait},2);
  const saved=store.settings.get<ReturnType<CustomBots['state']>>('bots.custom.v1');
  expect(saved?.entries[0]?.profile.portrait).toBe('portrait-white');
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

it('shares an enabled market connection with a custom role whose built-in MCP list is empty',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'shared-market-')),root=resolve('../..'),store=Store.open(dir);
 try{
  const catalog=buildCatalog(root),registry=loadBots(join(root,'bots'),catalog),custom=new CustomBots(store,registry);
  custom.save({id:'mra',name:'宏观研究员',englishTitle:'Macro Research Analyst',
   role:'研究货币政策与市场流动性，定期核对宏观数据来源及修订。',headline:'研究宏观变化',
   persona:'核对宏观数据和原始口径。'.repeat(12),mcp:[]});
  const id='ext_0000000000000001';
  updateEntry(dir,{id,source:'market',provider:'alpha-vantage',name:'市场测试连接',enabled:true,marketAccess:true,
   spec:{command:process.execPath,args:[join(root,'apps/server/test/fixtures/fake-profile-mcp.mjs')],env:{}},
   tools:['profile_get'],revision:'fixture'});
  const center=new CapabilityCenter(store,dir,catalog,()=>registry.list(),botId=>custom.profile(botId));
  for(const bot of registry.list())expect(center.profile(bot).mcp).toContain(id);
  const bot=registry.get('mra')!;
  expect(center.profile(bot).mcp).toEqual([id]);
  const [bridge]=mountConnections(dir,center.profile(bot).mcp);
  const client=await connect({command:bridge!.command,args:bridge!.args,env:{}});
  try{
   expect((await client.listTools()).tools.map(tool=>tool.name)).toContain('profile_get');
   expect((await client.callTool({name:'profile_get',arguments:{}})).isError).not.toBe(true);
  }finally{await client.close();}
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
},20000);

it('keeps a locally designated custom Bot resident and rejects dismissal',()=>{
 const dir=mkdtempSync(join(tmpdir(),'resident-custom-')),root=resolve('../..'),store=Store.open(dir);
 try{
  const load=()=>loadBots(join(root,'bots'),buildCatalog(root));
  const registry=load(),custom=new CustomBots(store,registry);
  custom.save({id:'econ',name:'宏观研究员',englishTitle:'Macro Research Analyst',
   role:'研究货币政策与市场流动性，定期核对宏观数据来源及修订。',headline:'研究宏观变化',
   persona:'核对宏观数据和原始口径。'.repeat(12)});
  const {uuid,profile}=custom.state().entries[0]!;
  expect(registry.isPermanent('econ')).toBe(false);
  store.settings.set(permanentCustomBotsKey,[uuid]);
  const resumed=load(),resumedCustom=new CustomBots(store,resumed);
  const employment=new BotEmployment(store,resumed),rows=employment.list();
  expect(resumed.residents().map(bot=>bot.id)).toContain('econ');
  expect(resumed.isHired('econ')).toBe(true);
  expect(()=>employment.update({expected:Object.fromEntries(rows.map(bot=>[bot.id,bot.hired])),
   hiredIds:rows.filter(bot=>bot.hired&&bot.id!=='econ').map(bot=>bot.id)})).toThrow('无法解聘');
  expect(()=>resumedCustom.lifecycle('econ',1,'trash')).toThrow('仅可处理已解聘');
  resumedCustom.save({...profile,headline:'跟踪宏观数据'},1);
  expect(resumed.isPermanent('econ')).toBe(true);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
