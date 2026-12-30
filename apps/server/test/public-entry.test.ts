import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {randomBytes,scryptSync} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {it,expect} from 'vitest';
import {createApp} from '../src/app.js';
import {loadConfig} from '../src/config.js';
import {Store} from '../src/store/index.js';
import {repoRoot,listen,closeServer} from './support.js';

it('upgrades a password-protected local database and keeps management local-only',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-entry-')),dataDir=join(dir,'user-data');mkdirSync(dataDir);
 const store=Store.open(dataDir);store.settings.set('workbench.local-access',{enabled:true});store.close();
 const config={...loadConfig({CHIVES_DATA_DIR:dataDir}),repoRoot,botsDir:join(repoRoot,'bots'),dataDir,dshHome:join(dir,'dsh'),port:0,harness:'fake' as const};
 const app=createApp({config,startSchedulers:false});const base=await listen(app.server);
 try{
  expect(await (await fetch(base+'/api/health')).json()).toMatchObject({ok:true});
  expect((await fetch(base+'/api/bots')).status).toBe(200);
  expect((await fetch(base+'/api/local-access/login',{method:'POST'})).status).toBe(410);
  const url=base+'/api/public-access',h={'x-chives-kernel-manager':'local'};
  expect((await fetch(url)).status).toBe(403);
  expect(await (await fetch(url,{headers:h})).json()).toEqual({servers:[]});
  for(const extra of [{'x-chives-public-auth':'untrusted'},{'x-forwarded-for':'192.0.2.1'},{Origin:'https://elsewhere.test'}])expect((await fetch(url,{headers:{...h,...extra} as HeadersInit})).status).toBe(403);
  expect((await fetch(url,{method:'POST',headers:{...h,'Content-Type':'application/json'},body:JSON.stringify({action:'add',ip:'127.0.0.1',port:22,user:'test'})})).status).toBe(400);
 }finally{await closeServer(app.server);await app.close();rmSync(dir,{recursive:true,force:true});}
});
it('uses one login template and enforces credentials on a non-default mount',async()=>{
 const upstream=createServer((q,s)=>{if(q.url==='/api/health'){s.end('{"ok":true}');return;}s.end('<div id="root">isolated</div>');});await listen(upstream);
 const origin='https://192.0.2.2',salt=randomBytes(16),password=randomBytes(20).toString('hex'),path='/laojiucai';
 const {createGateway}=await import(pathToFileURL(join(repoRoot,'scripts/public-gateway.mjs')).href);
 const gateway=await createGateway({root:repoRoot,mount:path,port:0,upstreamPort:(upstream.address() as AddressInfo).port,origin,
  credentials:{salt:salt.toString('hex'),digest:scryptSync(password,salt,32).toString('hex')}});
 const url='http://127.0.0.1:'+gateway.address().port+path;
 const login=(p:string,o=origin)=>fetch(url+'/login',{method:'POST',headers:{Origin:o},body:new URLSearchParams({password:p}),redirect:'manual'});
 try{
  expect((await fetch(url,{redirect:'manual'})).headers.get('location')).toBe(path+'/');
  const html=await(await fetch(url+'/')).text();expect(html).toContain('name="password"');expect(html).toContain(path+'/entry/login.css');expect(html).not.toContain('/chives/');
  expect((await fetch(url+'/api/health')).status).toBe(401);
  expect((await login(password,'https://elsewhere.test')).status).toBe(403);expect((await login('unrelated')).status).toBe(401);
  const ok=await login(password);expect(ok.status).toBe(303);const token=ok.headers.get('set-cookie')!;expect(token).toContain('Path='+path+'/; HttpOnly; Secure; SameSite=Strict');
  const cookie=token.split(';')[0];expect(await(await fetch(url+'/',{headers:{cookie}})).text()).toContain('isolated');
  expect((await fetch(url+'/api/public-access',{headers:{cookie}})).status).toBe(404);
  for(const asset of ['login.css','chart.js','offline-reconnect.js','H00985.json','logo.svg']){
    const response=await fetch(url+'/entry/'+asset);
    expect(response.status).toBe(200);
    const text=await response.text();
    expect(text.length).toBeGreaterThan(100);
    if(asset==='H00985.json'){
      const snapshot=JSON.parse(text);
      expect(snapshot.symbol).toBe('H00985');
      expect(snapshot.points.length).toBeGreaterThan(200);
      expect(snapshot.points.every(([day,v]:[string,number],i:number)=>day>(snapshot.points[i-1]?.[0]??'')&&v>0)).toBe(true);
    }
  }
  for(const route of ['chivesmcp/agents','chivesmcp/connector','chivesmcp/market/status','settings/desk/zip-backup?kind=user'])
    expect((await fetch(url+'/api/'+route,{headers:{cookie}})).status).toBe(403);
  await fetch(url+'/logout',{method:'POST',headers:{Origin:origin,cookie},redirect:'manual'});
  expect((await fetch(url+'/api/health',{headers:{cookie}})).status).toBe(401);
 }finally{await closeServer(gateway);await closeServer(upstream);}
});
