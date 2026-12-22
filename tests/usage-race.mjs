/** Requires the built server. All ledgers are disposable. */
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {FundUsage} from '../apps/server/dist/settings/fund-usage.js';

const before=new Date('2026-12-30T15:59:59.999Z');
const after=new Date('2026-12-30T16:00:00.000Z');
const january=new Date('2026-12-31T16:00:00.000Z');
const ctx=(instanceId,n)=>({instanceId,revisionId:'rev',taskId:'call-'+n});
const budget=(dailyCalls,monthlyCalls,enabled=true)=>({dailyCalls,monthlyCalls,enabled});
if(!isMainThread){
 const {file,n,gate}=workerData;
 const db=new DatabaseSync(file);
 db.exec('PRAGMA busy_timeout=10000');
 const usage=new FundUsage(db);
 parentPort.postMessage('ready');
 Atomics.wait(gate,0,0);
 try{
  const id=usage.reserveModel(ctx(n<8?'a':'b',n),before);
  usage.finishModel(id);
  parentPort.postMessage('reserved');
 }catch(e){
  if(e.code!=='fund_usage_budget')throw e;
  parentPort.postMessage('limited');
 }finally{db.close();}
}else{
 const dir=mkdtempSync(join(tmpdir(),'chives-budget-'));
 const file=join(dir,'usage.sqlite');
 const db=new DatabaseSync(file);
 const workers=[];
 try{
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000');
  const usage=new FundUsage(db);
  usage.saveBudget('*',budget(5,6));
  usage.saveBudget('a',budget(2,null));
  usage.saveBudget('b',budget(3,null));
  const gate=new Int32Array(new SharedArrayBuffer(4));
  const ready=Array.from({length:16},(_,n)=>{
   const w=new Worker(new URL(import.meta.url),{workerData:{file,n,gate}});
   workers.push(w);
   return once(w,'message');
  });
  for(const [value] of await Promise.all(ready))assert.equal(value,'ready');
  const done=workers.map(w=>once(w,'message'));
  Atomics.store(gate,0,1);Atomics.notify(gate,0);
  const results=(await Promise.all(done)).flat();
  assert.equal(results.filter(x=>x==='reserved').length,5);
  assert.equal(results.filter(x=>x==='limited').length,11);
  assert.deepEqual(usage.modelCalls('a',before),{daily:2,monthly:2});
  assert.deepEqual(usage.modelCalls('b',before),{daily:3,monthly:3});
  assert.deepEqual(usage.modelCalls('*',after),{daily:0,monthly:5});
  const denied=(bot,time)=>assert.throws(()=>usage.reserveModel(ctx(bot,99),time),{code:'fund_usage_budget'});
  denied('c',before);
  usage.saveBudget('*',budget(5,6,false));
  denied('a',after);
  usage.saveBudget('*',budget(5,6));
  usage.saveBudget('a',budget(2,null,false));
  denied('a',after);
  usage.saveBudget('a',budget(0,null));
  denied('a',after);
  usage.saveBudget('a',budget(2,null));
  usage.reserveModel(ctx('a',17),after);
  denied('b',after);
  assert.deepEqual(usage.modelCalls('*',after),{daily:1,monthly:6});
  assert.deepEqual(usage.modelCalls('*',january),{daily:0,monthly:0});
  usage.reserveModel(ctx('b',18),january);
  assert.deepEqual(usage.modelCalls('*',january),{daily:1,monthly:1});
  console.log('16 concurrent attempts, 5 reserved, 11 denied. Pause, resume, zero, UTC+8 day and month passed.');
 }finally{
  await Promise.all(workers.map(w=>w.terminate()));
  db.close();rmSync(dir,{recursive:true,force:true});
 }
}
