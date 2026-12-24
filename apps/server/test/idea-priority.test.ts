import {expect,it} from 'vitest';
import {ResearchPriority} from '../src/ideas/priority.js';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

it('serializes heavy work, allows queued cancellation and releases on errors',async()=>{
  const gate=new ResearchPriority();
  const {signal}=new AbortController();
  const order:string[]=[];
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const a=gate.run(signal,async()=>{order.push('video');await hold;throw Error('decode failed');});
  const cancel=new AbortController();
  const b=gate.run(cancel.signal,async()=>order.push('cancelled'));
  const c=gate.run(signal,async()=>order.push('trial'));
  cancel.abort();
  await expect(b).rejects.toMatchObject({code:'idea_cancelled'});
  expect(order).toEqual(['video']);
  release();
  await expect(a).rejects.toThrow('decode failed');
  await c;
  expect(order).toEqual(['video','trial']);
});

it('resumes research only after all concurrent accounts finish even if settlement throws',async()=>{
  const gate=new ResearchPriority();
  const {signal}=new AbortController();
  let done=false;
  let checkpoint!:Promise<void>;
  await expect(gate.operate(async()=>{
    await gate.operate(async()=>{checkpoint=gate.checkpoint(signal).then(()=>{done=true;});});
    expect(done).toBe(false);
    throw Error('settlement failed');
  })).rejects.toThrow('settlement failed');
  await checkpoint;
  expect(done).toBe(true);
});

it.skipIf(process.platform!=='darwin')('cancels a suspended worker and clears the slot',async()=>{
  const gate=new ResearchPriority();
  const ctrl=new AbortController();
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);
  const closed=once(child,'close');
  try{
    gate.supervise(child,ctrl.signal,5000);
    await gate.operate(async()=>{
      ctrl.abort();
      expect(await closed).toEqual([null,'SIGKILL']);
    });
    expect(await gate.run(new AbortController().signal,async()=>42)).toBe(42);
  }finally{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');}
});
