import {officialFixtureBots} from './support.js';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { FakeDriver } from '../src/harness/fake.js';
import { Watchlist } from '../src/dashboard/watchlist.js';
import { preferenceKey } from '../src/settings/workbench.js';
import { closeServer, listen, repoRoot, testConfig } from './support.js';

const local={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};

it('consults every cloned manager with that manager’s own simulated account and persists the answer',async()=>{
  const data=mkdtempSync(join(tmpdir(),'fund-consult-'));
  const driver=new FakeDriver();
  const prompts=new Map<string,string>();
  driver.prompt=async (bot,_session,text,sink)=>{
    prompts.set(bot.id,text);
    sink({type:'message',text:'按本经理的策略与账本核对。'});
    return {stopReason:'end_turn'};
  };
  const app=createApp({config:{...testConfig(data),botsDir:officialFixtureBots()},driver,startSchedulers:false});
  const base=await listen(app.server);
  try{
    const managerIds=app.registry.list().filter(bot=>bot.id!=='advisor').map(bot=>bot.id);
    expect(managerIds).toHaveLength(20);
    writeFileSync(join(data,'user/recent-memory.md'),'不进入咨询提示词的用户近期偏好');
    const first=app.store.tasks.create({botId:'advisor',startedAt:new Date().toISOString()});
    const owner={botId:'advisor',taskId:first.id,depth:0};
    expect(await app.delegations.delegate(owner,{bot:managerIds[0]!,brief:'核对模拟账本'})).toMatchObject({error:'forbidden'});
    for(const id of managerIds){
      const cloned=await fetch(base+'/api/settings/desk/funds/'+id,{method:'PUT',headers:local,body:'{"action":"clone"}'});
      expect(cloned.status).toBe(200);
      const readTask=app.store.tasks.create({botId:id,startedAt:new Date().toISOString()});
      const token=app.sessions.issue({botId:id,taskId:readTask.id,depth:0});
      const reading=await fetch(base+'/api/internal/user/attributes',{method:'POST',
        headers:{...local,Authorization:'Bearer '+token},body:'{"keys":["A01"]}'});
      expect(reading.status).toBe(200);
      expect(await reading.json()).toMatchObject([{id:'A01'}]);
      app.store.tasks.finish(readTask.id,'done',new Date().toISOString());
      const parent=app.store.tasks.create({botId:'advisor',startedAt:new Date().toISOString()});
      const identity={botId:'advisor',taskId:parent.id,depth:0};
      const started=await app.delegations.delegate(identity,{bot:id,brief:'核对该经理的模拟账户',reportBack:false});
      if(!('id' in started))throw Error(started.message);
      const [answer]=await app.delegations.wait(identity,{ids:[started.id],waitSeconds:2});
      expect(answer).toMatchObject({status:'done',result:'按本经理的策略与账本核对。'});
      const strategy=app.registry.get(id)!.strategies![0];
      expect(prompts.get(id)).toContain('本机模拟账本');
      expect(prompts.get(id)).toContain(strategy+'-v1/model-v2');
      expect(prompts.get(id)).not.toContain('不进入咨询提示词的用户近期偏好');
      expect(app.store.tasks.get(started.id)).toMatchObject({botId:id,delegated:true,parentTaskId:parent.id});
      expect(app.store.messages.listByTask(started.id).filter(message=>message.role==='bot').map(message=>message.content))
        .toEqual(['按本经理的策略与账本核对。']);
      app.store.tasks.finish(parent.id,'done',new Date().toISOString());
    }
    const roster=await (await fetch(base+'/api/bots')).json();
    expect(roster.find((bot:{id:string})=>bot.id==='advisor').canDelegateTo).toEqual(expect.arrayContaining(managerIds));
  }finally{app.sse.closeAll();await closeServer(app.server);await app.close();rmSync(data,{recursive:true,force:true});}
},15000);

it('queues a manager’s watchlist change for user confirmation in the advisor chat and preserves the simulated account',async()=>{
  const data=mkdtempSync(join(tmpdir(),'fund-pr-'));
  const app=createApp({config:{...testConfig(data),botsDir:officialFixtureBots()},startSchedulers:false});
  const base=await listen(app.server);
  const botId='turtle_fund';
  const fund=base+'/api/settings/desk/funds/'+botId;
  const path=join(data,'funds',botId,'account.json');
  try{
    expect((await fetch(fund,{method:'PUT',headers:local,body:'{"action":"clone"}'})).status).toBe(200);
    const original=readFileSync(path,'utf8');
    const at=new Date().toISOString();
    const caller=app.store.tasks.create({botId,startedAt:at});
    app.store.messages.append({id:caller.id+'-user',taskId:caller.id,botId,createdAt:at,role:'user',kind:'text',content:'请把贵州茅台加入自选股。'});
    const token=app.sessions.issue({botId,taskId:caller.id,depth:0});
    const headers={...local,Authorization:'Bearer '+token};
    const post=(body:object)=>fetch(base+'/api/internal/desk/watchlist',{method:'POST',headers,body:JSON.stringify(body)});
    expect(await (await post({action:'read'})).json()).toEqual([]);
    app.store.settings.set(preferenceKey,{memoryWrite:false});
    const readOnly=(await (await fetch(base+'/api/bots/'+botId+'/assets')).json()).profile.tools;
    expect(readOnly).toEqual(expect.arrayContaining(['read_user_attributes','portfolio_snapshot','user_watchlist']));
    expect(readOnly).not.toContain('propose_customer_note');
    expect((await post({action:'add',codes:['600519.SH']})).status).toBe(403);
    app.store.settings.set(preferenceKey,{databaseRead:false});
    expect((await post({action:'read'})).status).toBe(403);
    const narrowed=(await (await fetch(base+'/api/bots/'+botId+'/assets')).json()).profile.tools;
    for(const tool of ['read_user_attributes','portfolio_snapshot','user_watchlist'])expect(narrowed).not.toContain(tool);
    app.store.settings.delete(preferenceKey);
    const proposed=await (await post({action:'add',codes:['600519.SH']})).json();
    expect(proposed).toMatchObject({status:'awaiting_confirmation',executor:'advisor',confirmation:expect.any(String)});
    expect(await (await post({action:'read'})).json()).toEqual([]);
    expect((await fetch(fund,{method:'PUT',headers,body:'{"action":"archive"}'})).status).toBe(403);
    app.store.tasks.finish(caller.id,'done',at);
    await app.orchestrator.submitMessage(botId,proposed.confirmation);
    await vi.waitFor(()=>expect(app.store.tasks.latestForBot(botId)?.status).toBe('done'));
    expect(app.store.settings.get('ceo.portfolio-pr/'+proposed.pr)).toBeTruthy();
    app.store.settings.set(preferenceKey,{databaseRead:false});
    const denied=await app.orchestrator.submitMessage('advisor',proposed.confirmation);
    await vi.waitFor(()=>expect(app.store.tasks.get(denied.taskId)?.status).toBe('done'));
    expect(app.store.settings.get('ceo.portfolio-pr/'+proposed.pr)).toBeTruthy();
    expect(new Watchlist(repoRoot,data).read()).toEqual([]);
    app.store.settings.delete(preferenceKey);
    await app.orchestrator.submitMessage('advisor',proposed.confirmation);
    await vi.waitFor(()=>expect(app.store.settings.get('ceo.pr.result/'+proposed.pr)).toMatchObject({status:'merged',executor:'advisor'}));
    expect(new Watchlist(repoRoot,data).read().map(stock=>stock.code)).toEqual(['600519.SH']);
    expect(app.store.settings.get('ceo.portfolio-pr/'+proposed.pr)).toBeUndefined();
    expect(readFileSync(path,'utf8')).toBe(original);
  }finally{app.sse.closeAll();await closeServer(app.server);await app.close();rmSync(data,{recursive:true,force:true});}
},10000);
