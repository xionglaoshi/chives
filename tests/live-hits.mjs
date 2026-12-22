// Run through tests/live_hits.py. No live account, credentials or external hub.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {callGateway} from './src/dashboard/gateway.ts';
import {RadarQuotes} from './src/watches/quotes.ts';
import {MarketSync} from './src/market-sync.ts';
import {packageFixture} from './test/hub-fixture.ts';

const [dir,gateway,port]=process.argv.slice(1);
for(const value of [gateway,port])assert.match(value,/^[1-9]\d{0,4}$/);
const endpoint='http://127.0.0.1:'+port;
const query=(tool,args)=>callGateway({baseUrl:'http://127.0.0.1:'+gateway},tool,args);
const calendar=JSON.parse(readFileSync('../../runtime/trade_calendar.json','utf8'));
const day=new Date(Date.now()+28800000).toISOString().slice(0,10);
const prior=calendar[calendar.indexOf(day)-1];
assert(prior,'No trading day');
const pool=await query('market_limit_pool',{kind:'zt',date:day,limit:12});
assert(!pool.stale&&pool.data.date===day&&pool.data.rows.length);
const candidates=pool.data.rows.filter(x=>x.price>0&&x.name&&x.code).slice(0,5);
assert(candidates.length>=2);
const control=candidates.pop();
const positions=candidates.map(({code,name,price})=>({code,name,shares:100,bought:prior,cost:price*100,close:price}));
const trades=positions.map(({code,name,close})=>({code,name,price:close,date:prior,at:'09:31:00',shares:100,side:'买入',cost:0}));
const initial=1000000,cash=initial-positions.reduce((sum,x)=>sum+x.cost,0);
const account={report:()=>({initial,status:'running',curve:[],trades,last:{cash,equity:initial,positions}})};
const pkg=packageFixture();
const source=()=>[{account,model:'fixture',fund:{identity:{id:pkg.id,name:pkg.name,ownerId:sync.uid},revisions:{active:()=>pkg}}}];
const connect=()=>new MarketSync(dir,source,endpoint);
let sync=connect();
const path='/v1/bots/'+sync.uid+'/'+pkg.id;
const read=async()=>{
 await sync.flush();
 assert.equal(sync.status().pending,0);
 const result=await fetch(endpoint+path,{redirect:'error'});
 assert(result.ok);
 return result.json();
};
try{
 sync.capture();
 const before=await read();
 assert.deepEqual(before.state.hits,[]);
 const started=Date.now();
 const radar=new RadarQuotes(codes=>query('market_quote',{codes}),()=>new Date(),(at,quotes)=>{
   const forward=quotes.filter(q=>Date.parse(q.quote_time)>started);
   sync.observe(at,forward);
   sync.observe(at,forward);
 });
 const codes=[...positions.map(x=>x.code),control.code];
 let expected=[];
 for(let attempt=0;attempt<4;attempt++){
   await sleep(attempt?9500:3500);
   const fresh=await radar.get(codes);
   expected=fresh.filter(q=>Date.parse(q.quote_time)>started&&q.limit_up>0&&q.price===q.limit_up&&q.code!==control.code);
   if(expected.length)break;
 }
 assert(expected.length,'No fresh post-registration limit quotes');
 const current=await read();
 assert.equal(current.summary.seq,before.summary.seq+1);
 assert.deepEqual(current.state.trades,before.state.trades);
 assert.deepEqual(current.state.hits.map(x=>x.code).sort(),expected.map(x=>x.code).sort());
 for(const q of expected){
   const hit=current.state.hits.find(x=>x.code===q.code);
   assert.equal(hit.date,day);
   assert.equal(hit.at,new Date(q.quote_time).toISOString());
   console.log(q.code,q.price,q.limit_up,q.quote_time,hit.at);
 }
 await sync.close();
 sync=connect();
 sync.capture();
 const restored=await read();
 assert.deepEqual(restored,current);
 console.log('PASS: synthetic positions, live quotes, duplicate delivery, restart, anonymous read',expected.length);
}finally{await sync.close();}
