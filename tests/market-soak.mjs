import {MarketSync} from './src/market-sync.ts';
import {packageFixture} from './test/hub-fixture.ts';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

const [dir,port,rounds,pace]=process.argv.slice(2);
assert.match(port,/^[1-9]\d{0,4}$/);
const hub='http://127.0.0.1:'+port;
const pkg=packageFixture(),view=new MarketSync(join(dir,'reader'),()=>[],hub);
let seq=0;
const clients=[],start=performance.now();
function owner(i){
 const book={initial:1000000,status:'running',curve:[],trades:[],last:null};
 const shares=100+i;
 const name='样本'+i,code='600036.SH';
 const account={report:()=>book};
 const connect=()=>new MarketSync(join(dir,'owner'+i),()=>[{
   model:'fixture'+i,modelTokens:seq*10,fund:{identity:{id:pkg.id,name:pkg.name,ownerId:sync.uid},
    revisions:{active:()=>pkg}},account}],hub);
 let sync=connect();
 return {
  get sync(){return sync;},
  async reset(){
    const uid=sync.uid;
    await sync.close();
    sync=connect();
    assert.equal(sync.uid,uid);
    assert.equal(sync.status().pending,1);
  },
  prepare(){
    const side=seq%2?'买入':'卖出';
    const at=new Date(Date.UTC(2026,11,18,9,30,seq)).toISOString().slice(11,19);
    book.trades.unshift({code,name,shares,price:10,cost:1,side,date:'2026-12-18',at});
    book.last={cash:book.initial-seq-(seq%2)*shares*10,equity:book.initial-seq,
      positions:seq%2?[{code,name,shares,cost:10,close:10}]:[]};
    sync.capture();
  },
  async verify(){
    const path='/v1/bots/'+sync.uid+'/'+pkg.id;
    const data=await view.read(path,true);
    assert(!data.offline);
    assert.equal(data.summary.seq,seq);
    assert.equal(data.state.modelTokens,seq*10);
    assert.equal(data.state.cash,book.last.cash);
    assert.deepEqual(data.state.positions,book.last.positions);
    assert.deepEqual(data.state.trades,[...book.trades].reverse());
  }
 };
}
async function parallel(fn){
 let next=0;
 await Promise.all(Array.from({length:12},async()=>{
  while(next<clients.length)await fn(clients[next++]);
 }));
}
try{
 for(let i=0;i<100;i++)clients.push(owner(i));
 const ids=new Set(clients.map(c=>c.sync.uid));
 assert.equal(ids.size,100);
 for(seq=1;seq<=Number(rounds);seq++){
   await sleep(Math.max(0,start+(seq-1)*Number(pace)*1000-performance.now()));
   const t=performance.now();
   for(const c of clients)c.prepare();
   await Promise.all(clients.map(c=>c.sync.flush()));
   const failed=clients.filter(c=>c.sync.status().pending);
   assert.equal(failed.length,[2,3].includes(seq%10)?100:0);
   if(failed.length){
     assert(failed.every(c=>c.sync.status().problem.includes('503')));
     await failed[seq%100].reset();
     await parallel(c=>c.sync.flush());
   }
   for(const c of clients){
    const status=c.sync.status();
    assert.equal(status.pending,0,status.problem);
    assert.equal(status.bots[0].ack,seq);
   }
   const read=performance.now();
   const pages=await Promise.all([view.listing.page(undefined,undefined,true),view.read('/v1/rankings',true)]);
   for(const page of pages){
    assert(!page.offline);
    assert.equal(page.cursor,seq*100);
    assert.equal(page.bots.length,100);
    assert.deepEqual(new Set(page.bots.map(b=>b.uid)),ids);
   }
   const detail=performance.now();
   await parallel(c=>c.verify());
   const end=performance.now();
   console.log(JSON.stringify({seq,elapsed:Math.round((end-start)/1000),retry:failed.length,
    writeMs:Math.round(read-t),listMs:Math.round(detail-read),detailMs:Math.round(end-detail),
    nodeMiB:Math.round(process.memoryUsage().rss/1048576)}));
 }
}finally{
 await Promise.allSettled([view.close(),...clients.map(c=>c.sync.close())]);
}
