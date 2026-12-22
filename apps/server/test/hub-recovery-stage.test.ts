import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/app.js';
import {hubClient} from '../src/bots/hub-client.js';
import {readInstalledFund} from '../src/bots/fund-install.js';
import {packageFixture} from './hub-fixture.js';
import {testConfig,listen,closeServer} from './support.js';

const dir=process.env.CHIVES_STAGE_RECOVERY_FIXTURE;
it.skipIf(!dir)('预发布双设备私仓同步、换机、重启、独立开户和后续版本',async()=>{
 const roots=[0,1].map(()=>mkdtempSync(join(tmpdir(),'recovery-device-')));
 const pkg=packageFixture(),ids=new Set<string>();
 const {syncFunds,privateConflict}=await import('../../../market/upload.mjs');
 let account:string|undefined;
 try{
  for(const i of [0,1,1,0]){
   const profile=join(dir!,i+'.json');
   const settings=JSON.parse(readFileSync(profile,'utf8'));
   expect(settings.origin).toBe('http://127.0.0.1:18649');
   expect(settings.ownerId).toMatch(/^recovery_[a-f0-9]{16}$/);
   expect((await (await fetch(settings.origin+'/v1/health')).json()).stage).toBe(true);
   const client=hubClient(profile);
   vi.stubEnv('CHIVES_HUB_PROFILE',profile);
   const root=roots[i]!,config=testConfig(root);
   const app=createApp({config:{...config,legacyFundTemplates:false,botsDir:join(config.repoRoot,'bots')},startSchedulers:false});
   const base=await listen(app.server);
   try{
    const api=async(section:string,data?:unknown,status=200)=>{
     const res=await fetch(base+'/api/settings/desk/'+section,{headers:{'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'},
      ...(data?{method:'POST',body:JSON.stringify(data)}:{})});
     expect(res.status).toBe(status);
     return res.json();
    };
    const library=()=>api('fund-publications');
    if(!i&&!account){
     expect((await library()).mine).toHaveLength(0);
     await api('fund-bot-install',{requestId:randomUUID(),package:pkg});
    }else if(!account){
     const [work]=(await library()).mine;
     expect(work.can_restore).toBe(true);
     const cmd={action:'restore-private',botId:work.id,digest:work.digest,slug:work.slug};
     expect(await api('fund-publications',cmd)).toEqual({restored:pkg.id});
     await api('fund-publications',cmd,409);
    }
    const f=readInstalledFund(root,pkg.id);
    expect(f.identity.ownerId).toBe(settings.ownerId);
    expect(f.revisions.active()).toEqual(pkg);
    const report=await api('funds/'+pkg.id);
    expect(report.initial).toBe(1000000);
    expect(report.trades).toEqual([]);
    expect(report.fundNetAssetValue).toBe(1);
    ids.add(report.id);
    if(!i&&account){
     const [before]=(await library()).mine;
     const stale=structuredClone(pkg);
     stale.strategy.mechanical!.buy[0]!.right=11.8;
     const original={identity:f.identity,revisions:{active:()=>stale}};
     let rejected=false;
     await syncFunds(new Map([[pkg.id,original]]),{ownerId:settings.ownerId,privateSync:true,ledgerBots:[]},
      root,new Date(Date.now()+8*86400000),async(item:unknown)=>{
       try{return await client.send(item);}catch(e){rejected=true;throw e;}
      });
     expect(rejected).toBe(true);
     const [after]=(await library()).mine;
     const saved=await client.privatePackage({action:'restore-private',botId:after.id,slug:after.slug,digest:after.digest});
     expect(saved.strategy.mechanical!.buy[0]!.right).toBe(11.5);
     expect(after.digest).toBe(before.digest);
     expect(after.private_version).toBe('1.0.1');
     expect(privateConflict(original,settings.ownerId,root,after.digest)).toBeTruthy();
     expect(report.id).not.toBe(account);
     const grant={action:'ledger-consent',botId:after.id,slug:after.slug,enabled:true};
     await api('fund-publications',grant);
     expect((await library()).mine[0].ledger_here).toBe(true);
     const other=hubClient(join(dir!,'1.json'));
     const remote=(await other.devices()).devices.find(x=>!x.current)!;
     expect((await other.revoke({device:remote.id})).revoked).toBe(true);
     expect((await other.publications()).mine[0]?.ledger_public).toBe(false);
     await expect(client.publications()).rejects.toThrow();
    }else if(account){
     expect(report.id).toBe(account);
     const [work]=(await library()).mine;
     expect(work.can_restore).toBe(false);
     await api('fund-publications',{action:'ledger-consent',botId:work.id,slug:work.slug,enabled:true,binding:'1'.repeat(64)},409);
     expect((await library()).mine[0].ledger_public).toBe(false);
     expect(work.private_version).toBe('1.0.1');
     expect(work.ledger_public).toBe(false);
    }else{
     if(i)account=report.id;
     // Simulate a newly accepted local revision without touching the installed account.
     const edited=structuredClone(pkg);
     if(i)edited.strategy.mechanical!.buy[0]!.right=11.5;
     await syncFunds(new Map([[pkg.id,{identity:f.identity,revisions:{active:()=>edited}}]]),
      {ownerId:settings.ownerId,privateSync:true,ledgerBots:[]},root,new Date(),client.send);
     const [published]=(await library()).mine;
     expect(published.private_version).toBe(i?'1.0.1':'1.0.0');
     if(!i){
      const grant={action:'ledger-consent',botId:published.id,slug:published.slug,enabled:true};
      await api('fund-publications',grant);
      await api('fund-publications',{...grant,enabled:false});
     }
    }
   }finally{app.sse.closeAll();await closeServer(app.server);await app.close();}
  }
  expect(ids.size).toBe(2);
 }finally{vi.unstubAllEnvs();for(const root of roots)rmSync(root,{recursive:true,force:true});}
},60000);
