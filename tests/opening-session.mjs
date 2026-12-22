// Run through opening_session.py. Fixed test signals, live bars and actual gateway timestamps.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {callGateway} from './src/dashboard/gateway.ts';
import {RadarQuotes} from './src/watches/quotes.ts';
import {WaveFund,auditFundSession,openingQuoteReceipts,localTime} from './src/strategies/fund.ts';
import {originalOpeningSource} from './src/strategies/fund-execution.ts';
import {captureOpeningEvidence,readOpeningEvidence} from './src/strategies/opening-evidence.ts';
import {MarketSync} from './src/market-sync.ts';
import {fixtureBook} from './test/fund-fixtures.ts';
import {packageFixture} from './test/hub-fixture.ts';

const [dir,gateway,port,mode]=process.argv.slice(1);
for(const value of [gateway,port])assert.match(value,/^[1-9]\d{0,4}$/);
const endpoint='http://127.0.0.1:'+port;
const calendar=JSON.parse(readFileSync('../../runtime/trade_calendar.json','utf8'));
const day=localTime(new Date()).slice(0,10),index=calendar.indexOf(day);
assert(index>0,'Today must be an exchange session');
const prev=calendar[index-1],dates=[prev,day];
const start=Date.parse(day+'T09:30:00+08:00'),end=start+300000;
const seeded=['intraday','sample'].includes(mode),close=start+330*60_000;
if(seeded)assert(Date.now()>=end&&Date.now()<close,'Intraday observation requires a live session');
else assert(Date.now()<end,'Opening window has ended');
const query=(tool,args)=>callGateway({baseUrl:'http://127.0.0.1:'+gateway,timeoutMs:6000},tool,args);
const daily=join(dir,'daily.sqlite'),db=new DatabaseSync(daily);
const names={'600036.SH':'招商银行','000001.SZ':'平安银行','600519.SH':'贵州茅台'};
const stocks=[];
try{
 db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
 for(const [code,name] of Object.entries(names)){
  const result=await query('market_bars',{code,interval:'1d',adjust:'none',start:prev,end:prev,limit:1});
  const bar=result.data.bars[0];
  assert(!result.stale&&result.data.code===code&&bar.time===prev&&bar.close>0&&bar.volume_shares>0);
  db.prepare('INSERT INTO bars VALUES(?,?,?,1,?)').run(code,prev,bar.close,bar.volume_shares);
  stocks.push({code,name,round:1,events:['启动'],price:bar.close,change:0,gap:0,volumeRatio:1});
 }
}finally{db.close();}
const board=async date=>date===prev?{date,generated:date,version:'v1',picks:[],
 coverage:{expected:stocks.length,valid:stocks.length,status:'complete'},stocks}:undefined;
const plannedAt=new Date(prev+'T16:00:00+08:00');
const archived=join(dir,'evidence');
const radar=new RadarQuotes(codes=>query('market_quote',{codes}),()=>new Date(),
 (at,quotes)=>captureOpeningEvidence(archived,at,originalOpeningSource,quotes));
const quotes=(codes,opening)=>opening?radar.getOpening(opening.orders,codes,opening.milliseconds):radar.get(codes);
const players=[];
try{
 for(const [i,budget] of [180000,240000].entries()){
  const folder=join(dir,'owner'+i),pkg=packageFixture();
  const reopen=()=>new WaveFund('',folder,pkg.id,'zhushenglang',true);
  let account=reopen();
  account.change('clone',new Date(prev+'T09:00:00+08:00'));
  await account.tick(()=>plannedAt,dates,board,daily,async()=>[],async input=>
   input.candidates.map(x=>({code:x.code,budget,reason:'固定测试信号'})));
  assert.equal(account.report().last?.pending.length,stocks.length,JSON.stringify(account.report()).slice(0,600));
  account=reopen();
  const sync=new MarketSync(folder,()=>[{account,model:'fixed-test-plan',
   fund:{identity:{id:pkg.id,name:pkg.name,ownerId:sync.uid},revisions:{active:()=>pkg}}}],endpoint);
  players.push({sync,get account(){return account;},restart(){account=reopen();},reopen,pkg});
  sync.capture();await sync.flush();assert.equal(sync.status().pending,0);
 }
 assert.notEqual(players[0].sync.uid,players[1].sync.uid);
 console.log('Prepared',prev,stocks.map(x=>[x.code,x.price]),'two isolated owners, fixed test plans');
 if(Date.now()<start){
  const before=await radar.get(Object.keys(names),'trade');
  if(Date.now()<start)assert.equal(before.length,0);
  console.log('Pre-open prints excluded from execution');
 }
 if(mode==='observe'||mode==='session'){
  console.log('Observing',day,'09:30–09:35 Beijing');
  while(Date.now()<start)await sleep(Math.min(60000,start-Date.now()));
  assert(Date.now()<end,'Opening observation missed, no replay allowed');
  const run=account=>account.tick(()=>new Date(),dates,board,daily,quotes,async()=>assert.fail('unexpected replan'));
  while(Date.now()<end){
   await Promise.all(players.map(async({account,sync})=>{
    await run(account);sync.capture();await sync.flush();
   }));
   console.log(localTime(new Date()),players.map(p=>p.account.report().trades.filter(t=>t.shares>0).length));
   if(players.every(p=>p.account.report().trades.filter(t=>t.shares>0).length===stocks.length))break;
   await sleep(8500);
  }
  const records=readOpeningEvidence(archived,day);
  assert(records?.length,'No verified opening print');
  for(const {sync,account,reopen,pkg} of players){
   const audit=auditFundSession(join(account.directory,'account.json'),day,openingQuoteReceipts(day,records));
   assert(audit.complete&&audit.confirmedFills===stocks.length&&audit.accounting.complete,JSON.stringify(audit));
   assert.equal(sync.status().pending,0);
   const report=account.report(),restarted=reopen();
   await run(restarted);
   assert.deepEqual(restarted.report().trades,report.trades);
   const {state}=await sync.read('/v1/bots/'+sync.uid+'/'+pkg.id,true);
   assert.equal(state.cash,report.last.cash);
   console.log('Confirmed',day,report.last.cash,report.trades.map(t=>[t.code,t.price,t.shares,t.at]));
   assert.deepEqual(state.positions,report.last.positions.map(({code,name,shares,cost,close})=>({code,name,shares,cost,close})));
   assert.deepEqual(state.trades,report.trades.filter(t=>t.shares>0).reverse().map(({code,name,side,shares,price,cost,date,at})=>({code,name,side,shares,price,cost,date,at})));
   console.log('Verified live quote receipts, accounting, restart and anonymous read',audit.confirmedFills,
    records.flatMap(row=>row.quotes.map(q=>[q.code,q.quote_time])));
  }
 }
 if(seeded){
  console.log('Synthetic opening at prior closes, no live opening claim');
  for(const {account} of players){
   await account.tick(()=>new Date(start),dates,board,daily,async codes=>codes.map(code=>{
    const price=stocks.find(s=>s.code===code).price;
    return {code,price,prev_close:price,quote_time:new Date(start).toISOString(),
     limit_up:+(price*1.1).toFixed(2),limit_down:+(price*.9).toFixed(2),
     volume_shares:3000000,order_book:fixtureBook(price)};
   }),async()=>assert.fail('unexpected replan'));
   assert.equal(account.report().last.positions.length,stocks.length);
  }
 }
 if(seeded||mode==='session'){
  const trades=players.map(p=>p.account.report().trades);
  const phases=new Set();
  let morning,settled=false,lastCycle=0;
  const gaps=[];
  const counts={morning:0,break:0,afternoon:0,settlement:0};
  const prices=new Map();
  const live=async codes=>{
   const ticks=await quotes(codes);
   for(const tick of ticks)prices.set(tick.code,tick);
   return ticks;
  };
  while(Date.now()<close+30*60_000){
   const stamp=localTime(new Date()),time=stamp.slice(11);
   const phase=time<'11:31'?'morning':time<'13:00'?'break':time<'15:00'?'afternoon':'settlement';
   const now=Date.now();
   if(lastCycle&&now-lastCycle>95000)gaps.push([stamp,now-lastCycle]);
   lastCycle=now;
   counts[phase]++;
   prices.clear();
   if(phase==='break'&&!phases.has(phase)){
    morning=players.map(p=>p.account.report().last);
    for(const p of players)p.restart();
   }
   if(phase==='settlement'&&!settled){
    const bars=await Promise.all(stocks.map(async({code})=>{
     const result=await query('market_bars',{code,interval:'1d',adjust:'none',start:day,end:day,limit:1});
     const bar=result.data.bars[0];
     return !result.stale&&result.data.code===code&&bar?.time===day&&bar.close>0&&bar.volume_shares>0?bar:null;
    })).catch(()=>[]);
    if(bars.length!==stocks.length||bars.includes(null)){
     console.log(stamp,'waiting for closing bars');await sleep(60000);continue;
    }
    const db=new DatabaseSync(daily);
    try{bars.forEach((bar,i)=>{
     stocks[i].price=bar.close;
     db.prepare('INSERT INTO bars VALUES(?,?,?,1,?)').run(stocks[i].code,day,bar.close,bar.volume_shares);
    });}finally{db.close();}
    settled=true;
   }
   const load=async d=>d===day&&settled?{...await board(prev),date:day,generated:new Date().toISOString()}:board(d);
   await Promise.all(players.map(async({account,sync,pkg},i)=>{
    await account.tick(()=>new Date(),dates,load,daily,live,async()=>[]);
    sync.capture();await sync.flush();assert.equal(sync.status().pending,0);
    const {state}=await sync.read('/v1/bots/'+sync.uid+'/'+pkg.id,true);
    const report=account.report(),last=report.last;
    assert.deepEqual(report.trades,trades[i]);
    assert.equal(state.trades.length,stocks.length);
    assert.equal(state.cash,last.cash);
    assert.equal(state.equity,last.equity);
    assert.deepEqual(state.positions,last.positions.map(({code,name,shares,cost,close})=>({code,name,shares,cost,close})));
    if(phase==='break')assert.deepEqual(last,morning[i]);
    if(settled){
     assert.equal(report.curve.at(-1).date,day);
     assert.equal(state.curve.at(-1).date,day);
     assert(last.equity>0);
     for(const p of last.positions)assert.equal(p.close,stocks.find(s=>s.code===p.code).price);
    }
   }));
   if(phase==='break'||settled||players.every(({account})=>{
    const last=account.report().last;
    return last.equity>0&&last.positions.every(p=>prices.get(p.code)?.price===p.close);
   }))phases.add(phase);
   console.log(stamp,phase,players.map(p=>p.account.report().last.equity),JSON.stringify([...prices.values()].map(q=>[q.code,q.quote_time,q.price])));
   if(mode==='sample'){assert(phases.has(phase)&&prices.size===stocks.length);break;}
   if(settled){
    for(const p of players)assert.deepEqual(p.reopen().report().last,p.account.report().last);
    console.log('cycles',counts,'gaps over 95 seconds',gaps);
    assert.deepEqual(gaps,[]);
    assert.deepEqual([...phases],['morning','break','afternoon','settlement']);
    console.log('PASS',day,[...phases],seeded?'seeded positions':'live opening');break;
   }
   await sleep(60000-(Date.now()-1000)%60000);
  }
  if(mode!=='sample')assert(settled,'Closing data missing');
 }
}finally{for(const player of players)await player.sync.close();}
