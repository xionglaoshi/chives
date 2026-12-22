import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {it,expect} from 'vitest';
import {stageLedger} from '../src/bots/hub-client.js';

it('仅允许已绑定的原始官方账户通过指定本机转发同步',()=>{
 const dir=mkdtempSync(join(tmpdir(),'stage-ledger-'));
 try{
  const config={origin:'http://127.0.0.1:18647',privateSync:false,ownerId:'chives',token:'a'.repeat(43),publicKey:generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'})};
  const save=(fields:object)=>writeFileSync(join(dir,'profile.json'),JSON.stringify({...config,...fields}));
  save({});
  writeFileSync(join(dir,'bindings.json'),JSON.stringify({ma:createHash('sha256').update('["chives","ma","original"]').digest('hex')}));
  const {allowed}=stageLedger(dir);
  const original={legacy:true,ownerId:'chives',accountId:'original'};
  expect(allowed('ma',original)).toBe(true);
  expect(allowed('other',original)).toBe(false);
  for(const change of [{accountId:'new'},{legacy:false},{ownerId:'other'},{market:{}},{parent:{}}])
   expect(allowed('ma',{...original,...change})).toBe(false);
  for(const change of [{origin:'http://127.0.0.1:18649'},{privateSync:true},{ownerId:'other'}]){
   save(change);
   expect(()=>stageLedger(dir)).toThrow('预发布账本设备配置无效');
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
