import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packageFixture} from './hub-fixture.js';
import {upgrade,mergeRules} from '../src/bots/hub-upgrade.js';
import {fundPackageDigest} from '../src/bots/fund-package.js';
import {FundRevisionStore} from '../src/bots/fund-revisions.js';

it('checks competing edits, stale confirmations and repeated submissions without changing active rules',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'upgrade-'));
 try{
  const base=packageFixture(),incoming=packageFixture(),local=packageFixture();
  incoming.strategy.mechanical!.buy[0]!.right=11.5;
  local.strategy.mechanical!.buy[0]!.right=11.2;
  expect(mergeRules(base,local,incoming).ready).toBe(false);
  const revisions=new FundRevisionStore(dir,base);
  const ownerId='tester',workId=randomUUID(),offerId=randomUUID(),old=randomUUID(),rights={modify:true};
  const source=(p:typeof base)=>({id:p.id,publisherId:'chives',digest:fundPackageDigest(p)});
  const identity={ownerId,id:base.id,parent:source(base),market:{workId,releaseId:old,rights}};
  const funds=new Map([[base.id,{identity,revisions}]]) as unknown as Parameters<typeof upgrade>[2];
  const fetchRelease:Parameters<typeof upgrade>[3]=async releaseId=>{
   const pkg=releaseId===old?base:incoming;
   return {package:pkg,approval:{ownerId,releaseId,workId,rights,source:source(pkg)}} as Awaited<ReturnType<Parameters<typeof upgrade>[3]>>;
  };
  const run=(confirm?:unknown)=>upgrade({offerId,confirm},ownerId,funds,fetchRelease,new Date());
  await expect(run()).rejects.toThrow('更高版本');
  incoming.release='1.0.1';
  const preview=await run();
  if(!('proof' in preview))throw Error('preview');
  expect(revisions.drafts()).toHaveLength(0);
  await expect(run({...preview.proof,base:'0'.repeat(64)})).rejects.toThrow('重新核对');
  expect(await run(preview.proof)).toEqual(await run(preview.proof));
  expect(revisions.drafts()).toHaveLength(1);
  expect(revisions.active()).toEqual(base);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('keeps a local exit when the publisher only changes entry, without editing either package',()=>{
 const base=packageFixture(),local=packageFixture(),incoming=packageFixture();
 local.strategy.mechanical!.sell[0]!.right=8;
 incoming.strategy.mechanical!.buy[0]!.right=12;
 const result=mergeRules(base,local,incoming);
 expect(result.ready).toBe(true);
 expect(result.pkg.strategy.mechanical!.sell[0]!.right).toBe(8);
 expect(result.pkg.strategy.mechanical!.buy[0]!.right).toBe(12);
 expect(result.changes.map(x=>x.field)).toEqual(['买入规则']);
 expect(local.strategy.mechanical!.buy[0]!.right).toBe(11);
 expect(incoming.strategy.mechanical!.sell[0]!.right).toBe(9);
 local.strategy.mechanical!.buy[0]!.right=13;
 expect(mergeRules(base,local,incoming).ready).toBe(false);
 local.strategy.mechanical!.buy[0]!.right=11;
 incoming.strategy.mechanical!.metrics.extra={kind:'close'};
 expect(mergeRules(base,local,incoming).ready).toBe(false);
});
