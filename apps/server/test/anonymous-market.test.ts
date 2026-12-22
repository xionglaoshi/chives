import {it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/app.js';
import {testConfig,listen,closeServer} from './support.js';

it.skipIf(process.env.CHIVES_PUBLIC_CHECK!=='1')('无设备凭证读取正式 HTTPS 市场并独立开户',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'public-funds-'));
 vi.stubEnv('CHIVES_HUB_PROFILE','');
 const config=testConfig(dir);
 const app=createApp({config:{...config,legacyFundTemplates:false,botsDir:join(config.repoRoot,'bots')},startSchedulers:false});
 const base=await listen(app.server);
 try{
  const api=async(path:string,body?:unknown)=>{
   const res=await fetch(base+'/api/settings/desk/'+path,{headers:{'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
   const data=await res.json() as any;
   expect(res.status,JSON.stringify(data).slice(0,150)).toBe(200);
   return data;
  };
  const list=await api('fund-hub');
  expect(list.viewer).toBe('local_guest');
  expect(list.total).toBeGreaterThanOrEqual(20);
  expect(Object.keys(list.titles)).toHaveLength(12);
  const offer=(await api('fund-hub?q=ma_fund')).rows[0];
  const {offerId,pricingVersion}=offer;
  expect((await api('fund-hub?id='+offerId)).versions.length).toBeGreaterThan(0);
  const cmd={requestId:randomUUID(),offerId,pricingVersion};
  const zip=await api('fund-hub',cmd);
  expect(zip.data.length).toBeGreaterThan(500);
  expect((await api('fund-market',cmd)).fullId).toContain('@local_guest');
 }finally{app.sse.closeAll();await closeServer(app.server);await app.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});}
},90000);
