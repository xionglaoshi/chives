import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {hostOptions,cancellation} from '../apps/server/dist/harness/host-process.js';

const grandchild="process.on('SIGTERM',()=>{});console.log(process.pid);setInterval(()=>{},1000)";
const script="require('node:child_process').spawn(process.execPath,['-e',"+JSON.stringify(grandchild)+"],{stdio:'inherit'});setInterval(()=>{},1000)";
const sibling=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],hostOptions);
const child=spawn(process.execPath,['-e',script],hostOptions);
const abort=cancellation(child);
const timeout=setTimeout(()=>{abort();sibling.kill();process.exitCode=1;},7000);
try{
  const [line]=await once(child.stdout,'data');
  const pid=Number(line.toString().trim());
  assert.ok(pid>1);
  const closed=once(child,'close');
  abort();abort();
  await closed;
  abort();
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  assert.equal(process.kill(sibling.pid,0),true);
  console.log('child and stubborn descendant stopped, sibling alive');
}finally{
  clearTimeout(timeout);
  sibling.kill();abort();
}

if(process.platform!=='win32'){
  const {HostDriver}=await import('../apps/server/dist/harness/host.js');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const tmp=mkdtempSync(join(tmpdir(),'chives-cancel-'));
  const original=process.env.PATH;
  try{
    const driver=new HostDriver(process.cwd(),tmp,'http://127.0.0.1:1');
    driver.select('codex');
    process.env.PATH=tmp;
    process.env.CHIVES_MACHINE_SEED='private-fixture';
    writeFileSync(join(tmp,'codex'),'#!'+process.execPath+'\n'+
      "if(process.env.CHIVES_MACHINE_SEED)process.exit(12);console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'ready'}}));setInterval(()=>{},1000)",{mode:0o700});
    const controller=new AbortController();
    let receipts=0;
    const timer=setTimeout(()=>controller.abort(),5000);
    let ready=false;
    try{
      await assert.rejects(driver.run('test','fixture',{signal:controller.signal,onReceipt:()=>receipts++},
        event=>{if(event.type==='draft_delta'){ready=true;controller.abort();}}),/任务已取消/);
      assert.ok(ready);assert.equal(receipts,1);
      console.log('HostDriver cancelled after output, one receipt');
    }finally{clearTimeout(timer);await driver.shutdown();}
  }finally{process.env.PATH=original;rmSync(tmp,{recursive:true,force:true});}
}
