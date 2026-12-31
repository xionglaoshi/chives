import {expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/app.js';
import {FakeDriver} from '../src/harness/fake.js';
import {BackgroundService} from '../src/settings/background-services.js';
import {WorkbenchPreparation} from '../src/strategies/workbench-preparation.js';
import {WaveFund} from '../src/strategies/fund.js';
import type {RuntimeSettingsDto} from '../src/api/protocol.js';
import {testConfig,repoRoot,listen,closeServer} from './support.js';
import {catalog} from '../../web/src/components/runtimeCatalog.js';

it('covers every timer and engine registered by an app without initiating business work',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'runtime-'));
  const app=createApp({config:testConfig(dir),driver:new FakeDriver(),engineHealth:async()=>true,startSchedulers:false});
  const url=await listen(app.server);
  const inspect=vi.spyOn(WorkbenchPreparation.prototype,'inspect'),report=vi.spyOn(WaveFund.prototype,'report');
  try{
    const response=await fetch(url+'/api/settings/runtime');
    expect(response.status).toBe(200);
    const r:RuntimeSettingsDto=await response.json();
    expect(r.schedules!.map(j=>j.name).sort()).toEqual(catalog.flatMap(c=>c.timer?[c.timer]:[]).sort());
    expect(r.engines.map(j=>j.engineId).sort()).toEqual(catalog.flatMap(c=>c.engine?[c.engine]:[]).sort());
    expect(r.schedules!.every(j=>!j.enabled&&!j.completedAt&&!j.pid)).toBe(true);
    expect(r.systems.some(s=>s.id==='l2')).toBe(false);
    expect(r.bots.find(b=>b.id==='expert')?.activity).toBe('idle');
    expect(inspect).not.toHaveBeenCalled();expect(report).not.toHaveBeenCalled();
  }finally{
    vi.restoreAllMocks();await closeServer(app.server);await app.close();await rm(dir,{recursive:true,force:true});
  }
});
it('records a failed tick and recovery separately, without publishing error payloads',async()=>{
  let n=0;
  const job=new BackgroundService(repoRoot,'runtime-test',60000,async()=>{if(!n++)throw Error('private-info');});
  job.start();
  try{
    await vi.waitFor(()=>expect(job.snapshot().process).toBe('error'),{timeout:4000});
    const first=job.snapshot();
    expect(first.failedAt).toBeTruthy();expect(first.completedAt).toBeNull();
    expect(JSON.stringify(first)).not.toContain('private-info');
    job.wake();
    await vi.waitFor(()=>expect(job.snapshot().recoveredAt).toBeTruthy(),{timeout:3000});
    expect(job.snapshot()).toMatchObject({process:'running',failedAt:first.failedAt,busySince:null});
    expect(job.snapshot().nextAt!).toBeGreaterThan(job.snapshot().completedAt!);
  }finally{await job.stop();}
  expect(job.snapshot()).toMatchObject({enabled:false,pid:null,nextAt:null});
},10000);
