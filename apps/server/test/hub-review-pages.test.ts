import {expect,it,vi} from 'vitest';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hubClient} from '../src/bots/hub-client.js';
import {fundPackageDigest} from '../src/bots/fund-package.js';
import {packageFixture} from './hub-fixture.js';

it('末页批准按作品重新校验，内容被换掉时不提交',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'review-')),file=join(dir,'profile');
 try{
  writeFileSync(file,JSON.stringify({ownerId:'chives',origin:'https://hub.example.org',token:'a'.repeat(43),
   publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}));
  const pkg=packageFixture(),digest=fundPackageDigest(pkg);
  const rows=Array.from({length:11},()=>{
   const bot_id=randomUUID();
   return {bot_id,digest,package:pkg,slug:pkg.id,version:pkg.release,handle:'test',cursor:'1_'+bot_id};
  });
  const last=rows[10]!;
  let approvals=0,changed=false;
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{
   if(url.pathname==='/v1/approve'){approvals++;return Response.json({});}
   if(url.pathname!=='/v1/reviews')return Response.json([]);
   if(url.searchParams.get('botId')===last.bot_id)return Response.json(changed?[{...last,package:{...pkg,name:'已改动'}}]:[last]);
   return Response.json(url.searchParams.get('after')===rows[9]!.cursor?[last]:rows);
  }));
  const client=hubClient(file),first=await client.publications();
  expect(first.reviews).toHaveLength(10);
  expect(first.nextReview).toBe(rows[9]!.cursor);
  const next=await client.publications(first.nextReview);
  expect(next.reviews.map(r=>r.bot_id)).toEqual([last.bot_id]);
  expect(next.nextReview).toBeUndefined();
  const command={action:'approve',botId:last.bot_id,digest};
  await client.manage(command);
  changed=true;
  await expect(client.manage(command)).rejects.toThrow('未通过包校验');
  expect(approvals).toBe(1);
 }finally{vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});}
});
