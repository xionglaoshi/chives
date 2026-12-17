import {expect,it,vi} from 'vitest';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/app.js';
import {readInstalledFund} from '../src/bots/fund-install.js';
import {fundPackageDigest} from '../src/bots/fund-package.js';
import {packageFixture} from './hub-fixture.js';
import {testConfig,listen,closeServer} from './support.js';

it('私仓换机只恢复本人策略，拒绝摘要漂移及覆盖，空仓账户重启后保持独立',async()=>{
 const root=mkdtempSync(join(tmpdir(),'private-restore-')),profile=join(root,'hub.json');
 const config=testConfig(root),pkg=packageFixture(),ownerId='trialuser';
 const cmd={action:'restore-private',botId:randomUUID(),slug:pkg.id,digest:fundPackageDigest(pkg)};
 const local=fetch;
 let accountId:string|undefined;
 try{
  writeFileSync(profile,JSON.stringify({ownerId,origin:'https://hub.example.org',token:'a'.repeat(43),
   publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}));
  vi.stubEnv('CHIVES_HUB_PROFILE',profile);
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{
   if(url.pathname==='/v1/me')return Response.json({userId:ownerId});
   if(url.pathname==='/v1/private-package')return Response.json(pkg);
   throw Error('unexpected endpoint');
  }));
  for(const boot of [0,1]){
   const app=createApp({config:{...config,legacyFundTemplates:false,botsDir:join(config.repoRoot,'bots')},startSchedulers:false});
   const base=await listen(app.server);
   try{
    const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
    const restore=(body:unknown)=>local(base+'/api/settings/desk/fund-publications',{method:'POST',headers,body:JSON.stringify(body)});
    if(!boot){
     expect((await restore({...cmd,digest:'0'.repeat(64)})).status).toBe(409);
     expect(await (await restore(cmd)).json()).toEqual({restored:pkg.id});
    }
    expect((await restore(cmd)).status).toBe(409);
    const f=readInstalledFund(root,pkg.id);
    expect(f.identity.ownerId).toBe(ownerId);
    expect(f.identity.restoredPrivate).toBe(true);
    expect(f.identity.packageDigest).toBe(cmd.digest);
    expect(f.revisions.active()).toEqual(pkg);
    const report=await (await local(base+'/api/settings/desk/funds/'+pkg.id,{headers})).json();
    expect(report.initial).toBe(1000000);
    expect(report.fundNetAssetValue).toBe(1);
    expect(report.last?.positions??[]).toEqual([]);
    expect(report.last?.cash??report.initial).toBe(1000000);
    expect(report.trades).toEqual([]);
    expect(report.id).toBe(f.identity.accountId);
    if(boot)expect(report.id).toBe(accountId);
    accountId=report.id;
   }finally{app.sse.closeAll();await closeServer(app.server);await app.close();}
  }
 }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});}
},30000);
