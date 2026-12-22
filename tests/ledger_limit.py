"""Exercise full sync, append, overflow isolation and restart against a local hub."""
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from hub.server import Server

CLIENT="""
import {MarketSync} from './src/market-sync.ts';
import {packageFixture} from './test/hub-fixture.ts';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const [dir,url,mode]=process.argv.slice(1);
const initial=mode==='full'?100000:99999;
const remote=url==='https://150.158.11.154/chivesmcp-validation';
if(remote){
  assert.equal(process.env.CHIVESMCP_HOME,dir);
  assert.ok(process.env.CHIVESMCP_VALIDATION_TOKEN);
}else assert.equal(new URL(url).hostname,'127.0.0.1');
const fill=i=>({code:'600519.SH',name:'模拟测试',shares:i+1,price:1000,
  date:'2025-04-03',side:i%2?'卖出':'买入',cost:1,at:'09:31:00'});
const trades=Array.from({length:initial},(_,i)=>fill(i)).reverse();
const pkg=packageFixture();
const next=structuredClone(pkg);
next.strategy.botId=next.id='second_fund';
const entry=(p,list)=>({model:'demo',fund:{identity:{id:p.id,name:p.name,ownerId:sync.uid},
  revisions:{active:()=>p}},account:{report:()=>({initial:10000,status:'running',curve:[],trades:list})}});
let second=false;
const source=()=>[entry(pkg,trades),...(second?[entry(next,[fill(0)])]:[])];
const network=globalThis.fetch;
let compact=0;
globalThis.fetch=async(uri,init)=>{
  if(String(uri).endsWith('/v1/events')&&typeof init.body!=='string'){
    const raw=gunzipSync(init.body);
    const event=JSON.parse(raw);
    assert.equal(event.tradeRows.length,initial);
    assert.deepEqual(event.state.trades,[]);
    assert.ok(raw.length<8000000 && init.body.length<1500000);
    compact++;
    console.log('first sync',raw.length,'bytes, gzip',init.body.length);
  }
  const start=performance.now();
  const response=await network(uri,init);
  console.log(init.method??'GET',response.status,Math.round(performance.now()-start),'ms to headers',
    response.headers.get('content-encoding')??'identity');
  if(String(uri).includes('known=1&fills=99999')){
    const wire=await response.clone().text();
    const delta=JSON.parse(wire);
    assert.equal(delta.appendTo,1);
    assert.equal(delta.state.trades.length,1);
    assert.ok(!delta.package && Buffer.byteLength(wire)<2000);
    console.log('incremental response bytes',Buffer.byteLength(wire));
  }
  return response;
};
let sync=new MarketSync(dir,source,url);
const path='/v1/bots/'+sync.uid+'/'+pkg.id;
try{
  sync.capture();await sync.flush();
  assert.equal(sync.status().pending,0,sync.status().problem);
  assert.equal(compact,1);
  let knownVersion;
  if(initial<100000){
    const seed=await sync.browserRead(path,true,null,null);
    assert.equal(seed.state.trades.length,initial);
    assert.equal(seed.summary.seq,1);
    knownVersion=seed.summary.version;
  }
  await sync.close();
  sync=new MarketSync(dir,source,url);
  if(initial<100000)trades.unshift(fill(99999));
  sync.start();await sync.flush();
  assert.equal(sync.status().pending,0,sync.status().problem);
  const before=performance.now();
  if(initial<100000){
    const delta=await sync.browserRead(path,true,'1',String(initial),knownVersion);
    assert.equal(delta.appendTo,1);
    assert.ok(!delta.package);
    assert.deepEqual(delta.state.trades,[fill(99999)]);
    assert.equal(delta.offline,undefined);
    console.log('incremental browser ms',Math.round(performance.now()-before));
  }
  const detail=await sync.read(path,initial===100000);
  console.log(initial===100000?'cold detail ms':'updated cache including refresh ms',Math.round(performance.now()-before));
  assert.ok(!detail.offline);
  assert.equal(detail.summary.seq,initial===100000?1:2);
  assert.equal(detail.state.trades.length,100000);
  for(let i=0;i<100000;i++)assert.deepEqual(detail.state.trades[i],fill(i));
  const warm=performance.now();
  const last=await sync.agentRead(path,null);
  console.log('cached agent page ms',Math.round(performance.now()-warm));
  const refreshed=await sync.read(path,true);
  assert.ok(!refreshed.offline);
  assert.equal(refreshed.summary.cursor,detail.summary.cursor);
  assert.equal(last.tradePage.total,100000);
  assert.deepEqual(last.state.trades.at(-1),fill(99999));
  trades.unshift(fill(100000));
  second=true;
  sync.capture();await sync.flush();
  assert.equal(sync.status().pending,1);
  assert.match(sync.status().problem,/413/);
  const bots=(await (await network(url+'/v1/bots',{headers:remote?
    {'X-Chives-Validation':process.env.CHIVESMCP_VALIDATION_TOKEN}:{}})).json()).bots;
  assert.equal(bots.length,2);
  assert.equal(bots.find(b=>b.bot===next.id).fills,1);
  assert.equal(bots.find(b=>b.bot===pkg.id).fills,100000);
  console.log('100000 matched, overflow retained, second ledger published');
}finally{await sync.close();}
"""

def exercise(mode):
    with tempfile.TemporaryDirectory() as folder, Server(0,Path(folder)/"hub.db") as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            subprocess.run(["node","--import","tsx","--input-type=module","-e",CLIENT,
                            folder,f"http://127.0.0.1:{hub.server_port}",mode],
                           cwd=ROOT/"apps/server",check=True,timeout=100)
        finally:
            hub.shutdown()
            thread.join()


if __name__=="__main__":
    for mode in ("full","append"):
        exercise(mode)
