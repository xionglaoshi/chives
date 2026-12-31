import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { HostJob, hostSessions } from '../src/bots/host-job.js';
import { awaitingRegistration, queueHostFund, receiveHostFunds } from '../src/host-registration.js';

it('keeps progress separate, prevents two writers and propagates cancellation across clients',async()=>{
  const root=mkdtempSync(join(tmpdir(),'host-studio-'));
  const id=randomUUID(),path=join(root,hostSessions,id+'.json');
  const reply=vi.fn(),worker=new HostJob(root,reply),client=new HostJob(root,vi.fn());
  try{
    writeFileSync(path,'completed turn');
    const abort=vi.fn(async()=>rmSync(path));
    worker.start(id,3,{busy:true},()=>'检查中',abort);
    expect(reply).toHaveBeenCalledWith({busy:true});
    expect(client.active(id)).toBe(true);
    expect(()=>client.claim(id)).toThrow('仍在处理');
    await vi.waitFor(()=>expect(client.progress(id)).toBe('检查中'),{timeout:2500});
    expect(readFileSync(path,'utf8')).toBe('completed turn');
    expect(await client.cancel(id,3)).toEqual({cancelled:true});
    expect(abort).toHaveBeenCalledOnce();
    worker.close();
    expect(client.active(id)).toBe(false);
    expect(existsSync(path)).toBe(false);
    expect(client.progress(id)).toBeUndefined();
  }finally{worker.close();client.close();rmSync(root,{recursive:true,force:true});}
});

it('receives an owner-bound account notification once and retries a failed handoff',async()=>{
  const root=mkdtempSync(join(tmpdir(),'host-handoff-')),instance=randomUUID();
  const take=vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  try{
    expect(()=>queueHostFund(root,'u','../bad',instance)).toThrow();
    queueHostFund(root,'u','sample_fund',instance);
    await receiveHostFunds(root,'other',take);
    expect(take).not.toHaveBeenCalled();
    await receiveHostFunds(root,'u',take);
    expect(awaitingRegistration(root,instance)).toBe(true);
    await receiveHostFunds(root,'u',take);
    expect(take).toHaveBeenLastCalledWith('sample_fund',instance);
    expect(awaitingRegistration(root,instance)).toBe(false);
    await receiveHostFunds(root,'u',take);
    expect(take).toHaveBeenCalledTimes(2);
  }finally{rmSync(root,{recursive:true,force:true});}
});
