import {AgentBridge} from '../src/harness/agent-bridge.js';
import {it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

it('ends only HTTP claims and polling on grant rotation',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'grant-'));
  const bridge=new AgentBridge(dir);
  try{
    const pending=Promise.allSettled(['http','stdio','queue'].map(bot=>bridge.submit('trae',bot,'test')));
    const a=bridge.receive('trae',true),b=bridge.receive('trae');
    if(!a.id||!b.id)throw Error('missing tasks');
    bridge.cancelHttp();
    expect(bridge.answer('trae',a.id,a.lease,'late')).toBe(false);
    expect(bridge.activity('trae')).toMatchObject({claimed:1,queued:1});
    expect(bridge.ready('trae')).toBe(true);
    expect(bridge.answer('trae',b.id,b.lease,'ok')).toBe(true);
    const next=bridge.receive('trae');
    if(!next.id)throw Error('missing queued task');
    expect(next.bot).toBe('queue');
    expect(bridge.answer('trae',next.id,next.lease,'ok')).toBe(true);
    expect((await pending).map(r=>r.status)).toEqual(['rejected','fulfilled','fulfilled']);
    const wait=bridge.wait('doubao',25,new AbortController().signal,true);
    bridge.cancelHttp();
    expect(await wait).toBe(false);
    expect(bridge.ready('doubao')).toBe(false);
  }finally{bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});

it('isolates active tasks and discards late results after a host switch',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-tools-'));
  const bridge=new AgentBridge(dir);
  try{
    let finish!:(text:string)=>void;
    const call=vi.fn(()=>new Promise<string>(resolve=>{finish=resolve;}));
    const assets={names:['read_skill'],call};
    const tasks=Promise.allSettled(['advisor','second'].map(bot=>bridge.submit('trae',bot,'test',undefined,assets)));
    const a=bridge.receive('trae'),b=bridge.receive('trae');
    if(!a.id||!b.id)throw Error('missing tasks');
    expect(await bridge.tool('trae',a.id,b.lease,'read_skill',{})).toBeUndefined();
    expect(await bridge.tool('doubao',a.id,a.lease,'read_skill',{})).toBeUndefined();
    const active=bridge.tool('trae',a.id,a.lease,'read_skill',{});
    expect(await bridge.tool('trae',a.id,a.lease,'read_skill',{})).toBeUndefined();
    expect(bridge.answer('trae',a.id,a.lease,'early')).toBe(false);
    bridge.cancelAll();
    finish('late');
    expect(await active).toBeUndefined();
    expect(await bridge.tool('trae',a.id,a.lease,'read_skill',{})).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(1);
    expect((await tasks).every(t=>t.status==='rejected')).toBe(true);
  }finally{bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});

it('keeps native Hermes handles out of the pull queue and revokes on cancellation',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'native-'));
  const bridge=new AgentBridge(dir);
  try{
    const control=new AbortController();
    const call=vi.fn(async()=>({ok:true}));
    const {id,release}=bridge.native({names:['read_skill'],call},control.signal);
    expect(bridge.receive('hermes')).toEqual({empty:true});
    expect(bridge.answer('hermes',id,id,'foreign')).toBe(false);
    expect(await bridge.tool('hermes',id,id,'save_report',{})).toBeUndefined();
    expect(await bridge.tool('hermes',id,id,'read_skill',{})).toEqual({ok:true});
    control.abort();
    expect(await bridge.tool('hermes',id,id,'read_skill',{})).toBeUndefined();
    release();
    expect(call).toHaveBeenCalledTimes(1);
  }finally{bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});


it('exposes counts only for the selected host and clears them on answer',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-activity-'));
  const bridge=new AgentBridge(dir);
  const idle={waiting:false,queued:0,claimed:0};
  try{
    const wait=bridge.wait('workbuddy',10,new AbortController().signal);
    expect(bridge.lastCheck('workbuddy')).toEqual(expect.any(Number));
    expect(bridge.lastCheck('trae')).toBeNull();
    expect(bridge.activity('workbuddy')).toEqual({...idle,waiting:true});
    const result=bridge.submit('workbuddy','advisor','private question');
    expect(await wait).toBe(true);
    expect(bridge.activity('workbuddy')).toEqual({...idle,queued:1});
    expect(bridge.activity('trae')).toEqual(idle);
    const task=bridge.receive('workbuddy');
    if(!task.id)throw Error('missing task');
    expect(bridge.activity('workbuddy')).toEqual({...idle,claimed:1});
    expect(bridge.answer('workbuddy',task.id,task.lease,'ok')).toBe(true);
    expect(await result).toBe('ok');
    expect(bridge.activity('workbuddy')).toEqual(idle);
    bridge.cancelAll();
    expect(bridge.lastCheck('workbuddy')).toBeNull();
  }finally{bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});

it('withdraws queued and claimed work synchronously on abort',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-abort-'));
  const bridge=new AgentBridge(dir);
  try{
    const controller=new AbortController();
    const call=vi.fn(async()=>({ok:true}));
    const receipt=vi.fn();
    const results=Promise.allSettled(['one','two'].map(prompt=>bridge.submit('doubao','advisor',prompt,
      controller.signal,{names:['save_report'],call},receipt)));
    const task=bridge.receive('doubao');
    if(!task.id)throw Error('missing task');
    controller.abort();
    const late=bridge.tool('doubao',task.id,task.lease,'save_report',{});
    const queued=bridge.receive('doubao');
    expect(queued).toEqual({empty:true});
    expect(await late).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
    expect((await results).every(r=>r.status==='rejected')).toBe(true);
    expect(receipt).not.toHaveBeenCalled();
  }finally{bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});

it('expires a disconnected host claim once without replaying its tools',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-expiry-'));
  const bridge=new AgentBridge(dir);
  vi.useFakeTimers();
  try{
    const call=vi.fn(async()=>({ok:true}));
    const receipt=vi.fn();
    const result=Promise.allSettled([bridge.submit('trae','advisor','original',undefined,
      {names:['save_report'],call},receipt)]);
    const task=bridge.receive('trae');
    if(!task.id)throw Error('missing task');
    await bridge.tool('trae',task.id,task.lease,'save_report',{});
    await vi.advanceTimersByTimeAsync(119999);
    expect(bridge.receive('trae')).toEqual({empty:true});
    await vi.advanceTimersByTimeAsync(1);
    expect((await result)[0]).toMatchObject({status:'rejected',reason:{message:expect.stringContaining('宿主已领取')}});
    const idle=Promise.allSettled([bridge.submit('trae','advisor','unclaimed')]);
    await vi.advanceTimersByTimeAsync(120000);
    expect((await idle)[0]).toMatchObject({status:'rejected',reason:{message:expect.stringContaining('没有宿主领取')}});
    expect(bridge.receive('trae')).toEqual({empty:true});
    expect(bridge.answer('trae',task.id,task.lease,'late',{total_tokens:32})).toBe(false);
    expect(await bridge.tool('trae',task.id,task.lease,'save_report',{})).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(1);
    expect(receipt).not.toHaveBeenCalled();
  }finally{vi.useRealTimers();bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});

it('only reserves a pull call at claim and never releases a task after budget rejection',async()=>{
  const {HostDriver}=await import('../src/harness/host.js');
  const {FundUsage}=await import('../src/settings/fund-usage.js');
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(':memory:'),usage=new FundUsage(db);
  const dir=mkdtempSync(join(tmpdir(),'bridge-budget-'));
  const host=new HostDriver(dir,dir,'http://127.0.0.1:1');
  host.select('workbuddy');
  vi.useFakeTimers();
  try{
    const id='bot',at=new Date();
    usage.saveBudget(id,{enabled:true,dailyCalls:1,monthlyCalls:null});
    const receipt=vi.fn();
    const run=(signal?:AbortSignal)=>{
      let reserved='';
      return host.run('private',id,{...(signal?{signal}:{}),
        beforeCall:()=>{reserved=usage.reserveModel({instanceId:id,revisionId:'1',taskId:'test'},at);},
        onReceipt:r=>{receipt(r);usage.finishModel(reserved,r);}});
    };
    const claim=()=>host.bridge.receive('workbuddy');
    claim();
    const expired=expect(run()).rejects.toThrow(/没有宿主领取/);
    await vi.advanceTimersByTimeAsync(120000);
    await expired;
    claim();
    const controller=new AbortController();
    const cancelled=expect(run(controller.signal)).rejects.toThrow(/取消/);
    controller.abort();
    await cancelled;
    const paused=expect(run()).rejects.toThrow(/预算/);
    usage.saveBudget(id,{enabled:false,dailyCalls:1,monthlyCalls:null});
    expect(claim()).toEqual({empty:true});
    await paused;
    usage.saveBudget(id,{enabled:true,dailyCalls:1,monthlyCalls:null});
    const first=run(),second=expect(run()).rejects.toThrow(/预算/);
    expect(host.bridge.receive('trae')).toEqual({empty:true});
    expect(usage.publication(id).modelUsage).toEqual([]);
    expect(usage.modelCalls(id,at).daily).toBe(0);
    expect(receipt).not.toHaveBeenCalled();
    const task=claim();
    if(!task.id)throw Error('missing task');
    expect(usage.modelCalls(id,at).daily).toBe(1);
    expect(claim()).toEqual({empty:true});
    await second;
    expect(host.bridge.answer('workbuddy',task.id,task.lease,'ok',{total_tokens:12})).toBe(true);
    await expect(first).resolves.toBe('ok');
    expect(receipt).toHaveBeenCalledTimes(1);
    expect(usage.publication(id).modelUsage).toMatchObject([{calls:1,tokens:12}]);
    usage.saveBudget(id,{enabled:true,dailyCalls:2,monthlyCalls:null});
    const timeout=expect(run()).rejects.toThrow(/宿主已领取/);
    const late=claim();
    if(!late.id)throw Error('missing second task');
    await vi.advanceTimersByTimeAsync(120000);
    await timeout;
    expect(host.bridge.answer('workbuddy',late.id,late.lease,'late',{total_tokens:9})).toBe(false);
    expect(usage.publication(id).modelUsage).toMatchObject([{calls:2,measured:1,tokens:12}]);
    expect(host.bridge.activity('workbuddy')).toMatchObject({queued:0,claimed:0});
  }finally{vi.useRealTimers();await host.shutdown();db.close();rmSync(dir,{recursive:true,force:true});}
});

it('gives late claims a full reply window without extending it on tool use',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'late-claim-'));
  const bridge=new AgentBridge(dir);
  vi.useFakeTimers();
  try{
    for(const http of [true,false]){
      const pending=bridge.submit('workbuddy','advisor','read',undefined,{names:['read'],call:async()=>42});
      await vi.advanceTimersByTimeAsync(119000);
      const task=bridge.receive('workbuddy',http);
      if(!task.id)throw Error('missing task');
      expect(task.expires).toBe(Date.now()+120000);
      await vi.advanceTimersByTimeAsync(119000);
      expect(await bridge.tool('workbuddy',task.id,task.lease,'read',{})).toBe(42);
      if(http){
        const expired=expect(pending).rejects.toThrow(/领取后两分钟/);
        await vi.advanceTimersByTimeAsync(1000);
        await expired;
        expect(bridge.answer('workbuddy',task.id,task.lease,'late')).toBe(false);
      }else{
        expect(bridge.answer('workbuddy',task.id,task.lease,'ok')).toBe(true);
        await expect(pending).resolves.toBe('ok');
      }
      expect(vi.getTimerCount()).toBe(0);
    }
  }finally{bridge.cancelAll();vi.useRealTimers();rmSync(dir,{recursive:true,force:true});}
});

it('withdraws only cancelled poll timestamps and keeps prior successful activity',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-wait-'));
  const bridge=new AgentBridge(dir);
  const a=new AbortController(),b=new AbortController();
  vi.useFakeTimers();
  try{
    const first=bridge.wait('trae',25,a.signal);
    const stamp=bridge.lastCheck('trae');
    vi.advanceTimersByTime(500);
    const second=bridge.wait('trae',25,b.signal,true);
    expect(bridge.lastCheck('trae')).toBe(stamp!+500);
    b.abort();
    expect(await second).toBe(false);
    expect(bridge.activity('trae').waiting).toBe(true);
    expect(bridge.lastCheck('trae')).toBe(stamp);
    a.abort();
    expect(await first).toBe(false);
    expect(bridge.ready('trae')).toBe(false);
    bridge.receive('trae');
    const prior=bridge.lastCheck('trae');
    vi.advanceTimersByTime(500);
    const c=new AbortController();
    const third=bridge.wait('trae',25,c.signal);
    c.abort();
    expect(await third).toBe(false);
    expect(bridge.lastCheck('trae')).toBe(prior);
    const last=bridge.wait('trae',25,new AbortController().signal);
    bridge.cancelAll();
    expect(await last).toBe(false);
    expect(bridge.ready('trae')).toBe(false);
  }finally{vi.useRealTimers();bridge.cancelAll();rmSync(dir,{recursive:true,force:true});}
});

it('keeps reported models scoped to the calling Bot and host',async()=>{
  const {HostDriver}=await import('../src/harness/host.js');
  const dir=mkdtempSync(join(tmpdir(),'host-model-'));
  const host=new HostDriver(dir,dir,'http://127.0.0.1:1');
  try{
    host.select('workbuddy');
    host.bridge.receive('workbuddy');
    const pending=host.run('fixture','demo');
    const task=host.bridge.receive('workbuddy');
    if(!task.id)throw Error('missing task');
    expect(host.bridge.answer('workbuddy',task.id,task.lease,'ok',{model:'example-v2'})).toBe(true);
    await pending;
    expect(host.reportedModel('demo')).toBe('example-v2');
    expect(host.reportedModel('other')).toBeUndefined();
    host.select('codex');
    expect(host.reportedModel('demo')).toBeUndefined();
  }finally{await host.shutdown();rmSync(dir,{recursive:true,force:true});}
});
