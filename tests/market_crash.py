"""Kill the real uploader on both sides of the hub commit. Loopback and temporary stores only."""
import sqlite3
import subprocess
import sys
import tempfile
import threading
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from hub.server import Handler, Server

CLIENT = """
import {MarketSync} from './src/market-sync.ts';
import {packageFixture} from './test/hub-fixture.ts';
import assert from 'node:assert/strict';
import {fundPackageDigest} from './src/bots/fund-package.ts';
const [dir,url,mode,variant]=process.argv.slice(1);
const mixed=variant==='mixed';
assert.equal(new URL(url).hostname,'127.0.0.1');
const pkg=packageFixture();
const fills=[100,200,300].map((shares,i)=>({code:'600519.SH',name:'模拟测试',shares,price:10,
  date:'2026-12-08',side:'买入',cost:1,at:'09:3'+i+':00'}));
let n=mode==='restart'?3:1;
const networkFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{
  if(String(url).endsWith('/v1/events')){
    const data=JSON.parse(init.body);
    if(data.seq>1){
      assert.equal(data.tradeBase,data.seq-1);
      assert.equal(data.state.trades.length,1);
    }
  }
  return networkFetch(url,init);
};
const revision=i=>mixed&&i===2?{...pkg,guide:pkg.guide+'收盘后再确认成交量。'}:pkg;
const usage=i=>[{model:'demo',calls:i,measured:i,tokens:i*117}];
const research=i=>[{code:['600519.SH','000001.SZ','600036.SH'][i-1],name:'测试研究'+i}];
const source=()=>[{model:'demo',...(mixed?{modelTokens:n*117,modelUsage:usage(n)}:{}),fund:{identity:{id:pkg.id,name:pkg.name,ownerId:sync.uid},
  revisions:{active:()=>revision(n)}},account:{
    ...(mixed?{currentResearch:{phase:n===2?'opening':'close',stocks:research(n)}}:{}),report:()=>{
    const shares=fills.slice(0,n).reduce((sum,t)=>sum+t.shares,0);
    return {initial:10000,status:'running',curve:[],trades:fills.slice(0,n).reverse(),
      last:{cash:10000-shares*10-n,equity:10000-n,positions:n?[{code:'600519.SH',name:'模拟测试',
        shares,cost:10,close:10}]:[]}};
  }}}];
const sync=new MarketSync(dir,source,url);
const read=async path=>{
  const r=await fetch(url+path);
  assert.equal(r.status,200);
  return r.json();
};
try{
  if(mode==='start'){
    sync.capture();
    await sync.flush();
    assert.equal(sync.status().pending,0);
    n=2;sync.capture();
    n=3;sync.capture();
    await sync.flush();
    assert.fail('expected process termination before acknowledgement');
  }
  assert.equal(sync.status().pending,2);
  sync.start();
  // Observe the normal startup drain without triggering a manual sync.
  const deadline=Date.now()+12000;
  while(sync.status().pending&&Date.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(sync.status().pending,0,sync.status().problem);
  assert.deepEqual({...sync.status().bots[0]},{bot:pkg.id,seq:3,ack:3});
  const path='/v1/bots/'+sync.uid+'/'+pkg.id;
  const detail=await read(path);
  assert.deepEqual(detail.package,pkg);
  assert.deepEqual(detail.state.trades,fills);
  assert.equal(detail.state.cash,3997);
  assert.equal(detail.state.positions[0].shares,600);
  const history=await read(path+'/history');
  assert.deepEqual(history.items.map(x=>x.seq),[3,2,1]);
  assert.deepEqual(history.items.reverse().flatMap(x=>x.trades),fills);
  if(mixed){
    const versions=[1,2,3].map(i=>fundPackageDigest(revision(i)));
    assert.deepEqual(detail.versions.map(v=>v.version),versions);
    assert.notEqual(versions[0],versions[1]);
    assert.equal(versions[0],versions[2]);
    assert.deepEqual((await read(path+'/'+versions[1])).package,revision(2));
    for(const row of history.items){
      const i=row.seq;
      assert.equal(row.version,versions[i-1]);
      assert.deepEqual(row.modelUsage,usage(i));
      assert.equal(row.modelTokens,117*i);
      assert.equal(row.researchPhase,i===2?'opening':'close');
      assert.deepEqual(row.research,research(i));
      assert.equal(row.positions[0].shares,[100,300,600][i-1]);
      assert.deepEqual(row.trades,[fills[i-1]]);
    }
    for(const key of ['version','modelUsage','modelTokens','researchPhase','research','positions'])
      assert.deepEqual(detail.state[key],history.items.at(-1)[key]);
  }
  for(const endpoint of ['/v1/bots','/v1/rankings']){
    const listing=await read(endpoint);
    assert.equal(listing.cursor,3);
    assert.equal(listing.bots.length,1);
    assert.equal(listing.bots[0].uid,sync.uid);
    assert.equal(listing.bots[0].fills,3);
  }
}finally{await sync.close();}
"""


def check(stage,variant):
    blocked = threading.Event()
    release = threading.Event()
    disconnected = threading.Event()
    receipts = []

    class FaultHandler(Handler):
        def finish(self):
            try:
                super().finish()
            finally:
                if getattr(self, "interrupted", False):
                    disconnected.set()

        def interrupt(self):
            self.interrupted = True
            self.close_connection = True
            blocked.set()
            release.wait(15)

        def do_POST(self):
            if stage == "before" and self.path == "/v1/events" and len(receipts) == 1 and not blocked.is_set():
                return self.interrupt()
            super().do_POST()

        def reply(self, status, obj, cache=False):
            if self.path == "/v1/events" and status == 200:
                receipts.append((obj["ack"], obj["duplicate"], obj["cursor"]))
                if stage == "after" and obj["ack"] == 2 and not blocked.is_set():
                    return self.interrupt()
            super().reply(status, obj, cache)

    def serve(port, path):
        hub = Server(port, path)
        hub.RequestHandlerClass = FaultHandler
        thread = threading.Thread(target=hub.serve_forever, daemon=True)
        thread.start()
        return hub, thread

    with tempfile.TemporaryDirectory(prefix="Chives 断点 ") as folder:
        path = Path(folder)/"hub.db"
        hub, thread = serve(0, path)
        command = ["node", "--import", "tsx", "--input-type=module", "-e", CLIENT,
                   folder, f"http://127.0.0.1:{hub.server_port}"]
        cwd = ROOT/"apps/server"
        try:
            with subprocess.Popen([*command, "start", variant], cwd=cwd) as proc:
                try:
                    assert blocked.wait(12) and proc.poll() is None
                finally:
                    if proc.poll() is None:
                        proc.kill()
                    proc.wait(timeout=5)
                    release.set()
            assert disconnected.wait(5)
            outbox = Path(folder)/"secrets/market/outbox.sqlite"
            with closing(sqlite3.connect(outbox)) as db:
                assert db.execute("SELECT seq FROM pending ORDER BY seq").fetchall() == [(2,), (3,)]
                assert db.execute("SELECT seq,ack FROM targets").fetchall() == [(3,1)]
            port = hub.server_port
            hub.shutdown()
            thread.join()
            hub.server_close()
            with closing(sqlite3.connect(path)) as db:
                count = 2 if stage == "after" else 1
                assert db.execute("SELECT COUNT(*) FROM events").fetchone() == (count,)
                assert db.execute("SELECT seq FROM bots").fetchone() == (count,)
            hub, thread = serve(port, path)
            subprocess.run([*command, "restart", variant], cwd=cwd, check=True, timeout=30)
            expected = [(1,False,1),(2,False,2)]
            if stage == "after":
                expected.append((2,True,2))
            assert receipts == [*expected,(3,False,3)], receipts
            print(stage, variant, receipts, flush=True)
        finally:
            release.set()
            hub.shutdown()
            thread.join()
            hub.server_close()


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    for point in ("before", "after"):
        for variant in ("trades","mixed"):
            check(point,variant)
