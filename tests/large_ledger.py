"""Real Node outbox and Python market, isolated from the official service."""
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from hub.server import Server

CLIENT = """
import {MarketSync} from './src/market-sync.ts';
import {packageFixture} from './test/hub-fixture.ts';
import assert from 'node:assert/strict';
const [dir,url]=process.argv.slice(1);
const pkg=packageFixture();
const networkFetch=globalThis.fetch;
let posts=0;
globalThis.fetch=async(url,init)=>{
  if(String(url).endsWith('/v1/events')){
    posts++;
    if(posts===2){
      assert.equal(typeof init.body,'string');
      const sent=JSON.parse(init.body);
      assert.equal(sent.tradeBase,30000);
      assert.equal(sent.state.trades.length,1);
      assert.ok(Buffer.byteLength(init.body)<1500);
      console.log('append upload bytes',Buffer.byteLength(init.body));
    }
  }
  return networkFetch(url,init);
};
const trades=Array.from({length:30000},(_,i)=>({code:'600519.SH',name:'模拟测试',shares:i+1,price:1000,
  date:'2025-04-03',side:'买入',cost:1,at:'09:31:00'}));
const source=()=>[{model:'demo',fund:{identity:{id:pkg.id,name:pkg.name,ownerId:sync.uid},
  revisions:{active:()=>pkg}},account:{report:()=>({initial:10000,status:'running',curve:[],trades})}}];
const sync=new MarketSync(dir,source,url);
try{
  for(const seq of [1,2]){
    if(seq===2)trades.unshift({...trades[0],shares:30001});
    sync.capture();
    await sync.flush();
    assert.equal(sync.status().pending,0,sync.status().problem);
    const response=await fetch(url+'/v1/bots/'+sync.uid+'/'+pkg.id);
    assert.equal(response.status,200);
    const {state,summary}=await response.json();
    assert.equal(summary.seq,seq);
    assert.deepEqual(state.trades,[...trades].reverse());
    const path='/v1/bots/'+sync.uid+'/'+pkg.id;
    const cached=await sync.browserRead(path,true,null,null);
    assert.deepEqual(cached.state.trades,state.trades);
    assert.deepEqual(cached.package,pkg);
    const page=await sync.agentRead(path,null);
    assert.equal(page.tradePage.total,state.trades.length);
    assert.deepEqual(page.state.trades,state.trades.slice(-50));
    const size=Buffer.byteLength(JSON.stringify(page));
    assert.ok(size<Buffer.byteLength(JSON.stringify(cached))/50);
    const start=performance.now();
    for(let i=0;i<10;i++){
      const older=await sync.agentRead(path,page.tradePage.next-i*50);
      const bytes=Buffer.byteLength(JSON.stringify(older));
      assert.ok(bytes<10000 && !older.package);
      if(!i)console.log('older page bytes',bytes);
      assert.deepEqual(older.state.trades,state.trades.slice(-100-i*50,-50-i*50));
    }
    console.log('agent page bytes',size,'mean ms',(performance.now()-start)/10);
    assert.equal((await sync.browserRead(path,false,null,null)).state.trades.length,state.trades.length);
    const report=await sync.agentRead(path+'/history?before=2',29951);
    assert.deepEqual(report.items[0].trades,state.trades.slice(29900,29950));
    assert.equal(report.items[0].tradePage.total,30000);
    await assert.rejects(sync.agentRead(path,99999),RangeError);
    assert.ok(!cached.offline && !('appendTo' in cached));
    const ping=await fetch(url+'/v1/bots/'+sync.uid+'/'+pkg.id+'?known='+summary.cursor);
    const body=await ping.text();
    assert.equal(JSON.parse(body).unchanged,summary.cursor);
    assert.ok(body.length<180);
    if(seq===2){
      const local=await sync.browserRead(path,true,'1','30000',summary.version);
      assert.ok(!local.package);
      assert.deepEqual((await sync.browserRead(path,true,'1','30000','prior')).package,pkg);
      assert.equal(local.appendTo,1);
      assert.deepEqual(local.state.trades,[trades[0]]);
      assert.equal((await sync.browserRead(path,true,'1','13')).state.trades.length,30001);
      console.log('local delta bytes',Buffer.byteLength(JSON.stringify(local)));
      const extra=await fetch(url+'/v1/bots/'+sync.uid+'/'+pkg.id+'?known=1&fills=30000&version='+summary.version);
      const wire=await extra.text();
      const delta=JSON.parse(wire);
      assert.equal(delta.appendTo,1);
      assert.equal(delta.state.trades.length,1);
      assert.ok(!delta.package && wire.length<2500);
      console.log('new trade bytes',Buffer.byteLength(wire),'full bytes',Buffer.byteLength(JSON.stringify(cached)));
      const changed=await fetch(url+'/v1/bots/'+sync.uid+'/'+pkg.id+'?known=1');
      assert.equal((await changed.json()).state.trades.length,30001);
    }
    console.log('verified',summary.seq,state.trades.length,'refresh bytes',body.length);
  }
  assert.equal(posts,2);
}finally{await sync.close();}
"""

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        with Server(0, Path(directory)/"market.sqlite") as hub:
            thread = threading.Thread(target=hub.serve_forever, daemon=True)
            thread.start()
            try:
                subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e",
                                CLIENT, directory, f"http://127.0.0.1:{hub.server_port}"],
                               cwd=ROOT/"apps/server", check=True, timeout=60)
            finally:
                hub.shutdown()
                thread.join()
