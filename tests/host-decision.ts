/** Opt in to one real local Agent request. Synthetic zero-cash account, no market writes. */
import {strict as assert} from 'node:assert';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {HostDriver} from '../apps/server/src/harness/host.js';
import {planWithFundModel} from '../apps/server/src/strategies/fund-model.js';
import {FundUsage} from '../apps/server/src/settings/fund-usage.js';

const port=Number(process.argv[2]);
assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&process.argv[3]==='--allow-one-model-call');
const dir=mkdtempSync(join(tmpdir(),'chivesmcp-host-'));
const db=new DatabaseSync(':memory:');
const host=new HostDriver(resolve(import.meta.dirname,'..'),dir,'http://127.0.0.1:'+port);
try{
 assert.ok(host.ready);
 const usage=new FundUsage(db);
 const charge={instanceId:'fixture',revisionId:'v1',taskId:'fixture'};
 usage.saveBudget(charge.instanceId,{enabled:true,dailyCalls:1,monthlyCalls:1});
 let request='',receipt='',tokens:number|null=null;
 const spec={id:'zhushenglang',botId:'synthetic',name:'验收组',persona:'仅验收返回格式',rules:'不能使用实盘'} as const;
 const result=await planWithFundModel({host} as any,host.name,spec as any,
  {date:'2025-04-03',cash:0,positions:[],candidates:[],batch:{index:1,total:1},reserved:[]},
  {phase:'close',signal:new AbortController().signal,
   onRequest:(_model,_prompt,hash)=>{request=hash;},
   onReceipt:r=>{assert.ok(receipt);usage.finishModel(receipt,r);tokens=r.tokens;}},
  ()=>{receipt=usage.reserveModel(charge,new Date());});
 assert.ok(request.length===64&&receipt);
 assert.deepEqual(result,[]);
 assert.throws(()=>usage.reserveModel(charge,new Date()),/预算/);
 console.log({agent:host.name,phase:'close',tokens,decisions:result.length,extraCall:'rejected'});
}finally{
 await host.shutdown();
 db.close();
 rmSync(dir,{recursive:true,force:true});
}
