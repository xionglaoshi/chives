import {legacyServiceRegistry} from './support.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AddressInfo} from 'node:net';
import {expect,it,vi} from 'vitest';
import {createApp} from '../src/app.js';
import {loadConfig} from '../src/config.js';
import {FakeDriver} from '../src/harness/fake.js';
import type {ServerEvent,TimelinePage,BotSummary} from '../src/api/protocol.js';

it('shows a live assignment and its durable answer to the recipient and returns that answer to the sender',async()=>{
  const repo=fileURLToPath(new URL('../../../',import.meta.url));
  const dir=mkdtempSync(join(tmpdir(),'chives-delegation-'));
  const config={...loadConfig({CHIVES_REPO_ROOT:repo,CHIVES_DATA_DIR:dir}),repoRoot:repo,botsDir:join(repo,'apps/server/test/fixtures/bots'),
    dshHome:join(dir,'dsh'),dataDir:dir,port:0,harness:'fake' as const};
  let release!:()=>void;
  const gate=new Promise<void>(r=>{release=r;});
  const driver=new FakeDriver();
  let attempts=0;
  driver.prompt=async(bot,_session,_text,sink)=>{
    expect(bot.id).toBe('analyst');
    if(++attempts===1)throw Error('harness process exited (code=0, signal=null)');
    sink({type:'draft_delta',kind:'text',text:'核对中'});
    await gate;
    sink({type:'message',text:'隔离样例的研究结论'});
    return {stopReason:'end_turn'};
  };
  const app=createApp({config,registry:legacyServiceRegistry(),driver,startSchedulers:false});
  const events:ServerEvent[]=[];
  const stop=app.bus.subscribe(e=>events.push(e));
  try{
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const url='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
    const read=async<T>(path:string):Promise<T>=>{
      const response=await fetch(url+path);
      expect(response.status).toBe(200);
      return response.json();
    };
    const task=app.store.tasks.create({botId:'ceo',startedAt:new Date().toISOString()});
    const sender={botId:'ceo',taskId:task.id,depth:0};
    const start=await app.delegations.delegate(sender,{bot:'analyst',brief:'核对样例资料',waitSeconds:0});
    if(!('id' in start))throw new Error(start.message);
    await vi.waitFor(()=>expect(events.some(e=>e.type==='draft.delta'&&e.botId==='analyst')).toBe(true));
    const running=await read<TimelinePage>('/api/bots/analyst/timeline');
    expect(attempts).toBe(2);
    expect(running.messages.some(m=>m.content.includes('重新建立会话'))).toBe(true);
    expect(running.messages.filter(m=>m.meta?.delegatedBy)).toEqual([expect.objectContaining({role:'system',taskId:start.id,content:'核对样例资料',meta:expect.objectContaining({delegatedBy:'ceo'})})]);
    expect(running.tasks[0]).toMatchObject({id:start.id,status:'running',delegatedBy:'ceo'});
    expect(running.assignmentSnapshot?.drafts).toEqual([{taskId:start.id,text:'核对中',committed:false}]);
    expect((await read<BotSummary[]>('/api/bots')).find(b=>b.id==='analyst')?.incomingDelegations).toBe(1);
    expect(await app.delegations.delegate(sender,{bot:'analyst',brief:'核对样例资料'})).toMatchObject({error:'duplicate'});
    expect(await app.delegations.delegate({botId:'analyst',depth:1,taskId:start.id},{bot:'ceo',brief:'回派'})).toMatchObject({error:'cycle'});
    release();
    const [report]=await app.delegations.wait(sender,{ids:[start.id],waitSeconds:3});
    const review=(args:Record<string,unknown>)=>app.delegations.review(sender,{id:start.id,...args});
    await expect(review({action:'accept'})).rejects.toThrow('读回');
    await expect(app.delegations.review({...sender,botId:'cro'},{id:start.id,action:'read'})).rejects.toThrow('主任务');
    const receipt=await review({action:'read'});
    const accept={...receipt,action:'accept',reason:'已复核关键事实',quote:'隔离样例的研究结论'};
    await expect(review({...accept,nonce:'wrong'})).rejects.toThrow('读回');
    await expect(review({...accept,quote:'伪造的引用内容'})).rejects.toThrow('逐字');
    await expect(review(accept)).resolves.toMatchObject({decision:'accept'});
    await expect(review(accept)).rejects.toThrow('重复');
    expect(await read('/api/settings/collaboration')).toMatchObject({items:[{owner:'ceo',helper:'analyst',decision:'accept',reason:accept.reason}]});
    const finished=await read<TimelinePage>('/api/bots/analyst/timeline');
    expect(finished.tasks[0]?.status).toBe('done');
    expect(report?.result).toBe('隔离样例的研究结论');
    expect(finished.messages.filter(m=>m.role==='bot').map(m=>m.content)).toEqual([report?.result]);
    expect(finished.assignmentSnapshot?.drafts).toEqual([]);
    expect((await read<BotSummary[]>('/api/bots')).find(b=>b.id==='analyst')?.incomingDelegations).toBe(0);
    expect((await read<TimelinePage>('/api/bots/ceo/timeline')).messages.map(m=>m.kind)).toEqual(['delegation']);
    expect(events.some(e=>e.type==='message.created'&&e.botId==='analyst'&&e.message.content===report?.result)).toBe(true);
    expect(events.some(e=>e.type==='delegation.updated'&&e.botId==='ceo'&&e.delegation.status==='done')).toBe(true);
  }finally{release();stop();await app.close();rmSync(dir,{recursive:true,force:true});}
});
