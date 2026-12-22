import {expect,it,vi} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hubClient} from '../src/bots/hub-client.js';
it('续期不阻塞账本，失败五分钟后重试，成功六小时内不重复',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'renew-')),file=join(dir,'profile');
 const renewal='b'.repeat(43);
 let attempts=0;
 const now=vi.spyOn(Date,'now').mockReturnValue(1000);
 try{
  writeFileSync(file,JSON.stringify({ownerId:'demo',origin:'https://hub.example.org',token:'a'.repeat(43),renewal,
   publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}));
  vi.stubGlobal('fetch',vi.fn(async(url:URL,opt:RequestInit)=>{
   if(url.pathname==='/v1/extend'){
    attempts++;
    expect(JSON.parse(String(opt.body))).toEqual({renewal});
    return attempts===1?Response.json({},{status:503}):Response.json({expiresAt:'2026-12-18T00:00:00Z'});
   }
   expect(opt.body).toBeUndefined();
   return Response.json([]);
  }));
  const client=hubClient(file);
  const run=()=>client.syncOptions(()=>true);
  await Promise.all([run(),run()]);
  expect(attempts).toBe(1);
  now.mockReturnValue(301001);
  await run();
  expect(attempts).toBe(2);
  now.mockReturnValue(900000);
  await run();
  expect(attempts).toBe(2);
  now.mockReturnValue(22000000);
  await run();
  expect(attempts).toBe(3);
 }finally{now.mockRestore();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});}
});
