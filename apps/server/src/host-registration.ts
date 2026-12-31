import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { isLocalFundId } from './bots/fund-paths.js';

const notice=z.strictObject({owner:z.string().min(1),id:z.string().refine(isLocalFundId),instance:z.uuid()});
const inbox=(data:string)=>join(data,'host-creation-sessions','registration');

// This is a wake-up for the existing account manager. It contains no strategy,
// credentials, approvals or order data. Only a verified installed instance can be loaded.
export function queueHostFund(data:string,owner:string,id:string,instance:string){
  const entry=notice.parse({owner,id,instance});
  const dir=inbox(data);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const path=join(dir,instance+'.json');
  writeFileSync(path+'.tmp',JSON.stringify(entry),{mode:0o600});
  renameSync(path+'.tmp',path);
}
export function awaitingRegistration(data:string,instance:string){
  return existsSync(join(inbox(data),z.uuid().parse(instance)+'.json'));
}
export async function receiveHostFunds(data:string,owner:string,register:(id:string,instance:string)=>Promise<boolean>){
  const dir=inbox(data);
  if(!existsSync(dir))return;
  for(const f of readdirSync(dir)){
    if(!f.endsWith('.json'))continue;
    const path=join(dir,f);
    try{
      const entry=notice.parse(JSON.parse(readFileSync(path,'utf8')));
      if(entry.owner!==owner||f!==entry.instance+'.json')continue;
      if(await register(entry.id,entry.instance))rmSync(path,{force:true});
    }catch(error){
      console.warn('[host-fund] 等待核对已安装账户',error instanceof Error?error.message:'登记失败');
    }
  }
}
