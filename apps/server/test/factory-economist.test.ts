import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createApp} from '../src/app.js';
import {Store} from '../src/store/index.js';
import {closeServer,listen,repoRoot,testConfig} from './support.js';

it.each(['fresh','upgraded'])('ships one protected economist on a %s installation',async mode=>{
 const data=mkdtempSync(join(tmpdir(),'factory-economist-'));
 const config={...testConfig(data),botsDir:join(repoRoot,'bots')};
 const original=readFileSync(join(repoRoot,'bots/cef/persona.md'),'utf8');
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
  db.tasks.finish(task.id,'done',at);db.close();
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
   expect(rows.filter((b:{id:string})=>b.id==='cef')).toEqual([{id:'cef',name:'首席经济学家',hired:true,permanent:true}]);
   const bots=await (await fetch(base+'/api/bots')).json();
   expect(bots.slice(0,2).map((b:{id:string})=>b.id)).toEqual(['ceo','cef']);
   expect(bots.find((b:{id:string})=>b.id==='cef').portraitId).toBe('portrait-rosewell');
   expect(bots.find((b:{id:string})=>b.id==='mmo').portraitId).toBe(mode==='upgraded'?'portrait-langley':'portrait-foster');
   if(mode==='fresh'&&boot===0){
    expect(Object.fromEntries(bots.map((bot:{id:string;portraitId:string})=>[bot.id,bot.portraitId]))).toEqual({
      ceo:'portrait-langley',cef:'portrait-rosewell',cio:'portrait-hawthorn',hqr:'portrait-bennett',
      cro:'woman-20',analyst:'portrait-barclay',mmo:'portrait-foster',
    });
   }
   const portraits=await (await fetch(base+'/api/bot-portraits')).json();
   expect(portraits).toContainEqual({id:'portrait-white',name:'怀特',group:'man'});
   expect(portraits.every((p:{id:string})=>!p.id.startsWith('investor-'))).toBe(true);
   const oldClient=await fetch(base+'/api/bots/ceo/portrait',{method:'PUT',headers,body:JSON.stringify({portraitId:'investor-xu'})});
   expect(oldClient.status).toBe(200);
   expect((await oldClient.json()).portraitId).toBe('portrait-white');
   expect(app.store.settings.get('bot.portrait/ceo')).toBe('portrait-white');
   expect(app.registry.isOfficial('cef')).toBe(true);
   expect(app.registry.residents().slice(0,2).map(b=>b.id)).toEqual(['ceo','cef']);
   expect(app.registry.list().filter(b=>b.id!=='cef').every(b=>b.can_delegate_to.includes('cef'))).toBe(true);
   expect((await api('employment','PUT',{expected:Object.fromEntries(rows.map((b:{id:string,hired:boolean})=>[b.id,b.hired])),hiredIds:rows.filter((b:{id:string})=>b.id!=='cef').map((b:{id:string})=>b.id)})).status).toBe(400);
   expect((await api('custom-bots','POST',{action:'trash',id:'cef',version:2})).status).toBe(409);
   expect((await (await api('custom-bots')).json()).entries).toHaveLength(0);
   const current=await (await api('bot-persona?botId=cef')).json();
   expect(current.persona).toBe(mode==='upgraded'&&boot===0?own:original);
   if(mode==='upgraded'){
    expect(app.store.messages.get('old-macro-note')?.botId).toBe('cef');
    expect(readFileSync(memory,'utf8')).toBe('旧记忆');
    if(!boot){
     const r=await api('bot-persona','POST',{action:'reset',botId:'cef',revision:current.revision});
     expect(r.status).toBe(200);expect((await r.json()).persona).toBe(original);
    }
   }
  }finally{await closeServer(app.server);await app.close();}
 }
 }finally{rmSync(data,{recursive:true,force:true});}
});
