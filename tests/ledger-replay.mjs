// Executed separately in each checkout by ledger_parity.py. No live profiles or network.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WaveFund} from './src/strategies/fund.ts';
import {fixtureBook} from './test/fund-fixtures.ts';

const base=process.argv[1],rows=JSON.parse(readFileSync(0,'utf8')),codes=Object.keys(rows).sort();
// Exit sessions are part of the fixed strategy, independent of JSON key order.
const exits={'600036.SH':3,'000001.SZ':4,'600519.SH':5};
const dates=rows[codes[0]].bars.map(b=>b.time);
assert.deepEqual(dates,[...new Set(dates)].sort());
const daily=join(base,'daily.sqlite'),db=new DatabaseSync(daily);
try{
 db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
 for(const code of codes){
  assert.deepEqual(rows[code].bars.map(b=>b.time),dates);
  for(const bar of rows[code].bars)db.prepare('INSERT INTO bars VALUES(?,?,?,1,?)').run(code,bar.time,bar.close,bar.volume_shares);
 }
}finally{db.close();}
const at=(i,time)=>new Date(dates[i]+'T'+time+':00+08:00');
const board=async date=>{
 const i=dates.indexOf(date);
 return {date,generated:at(i,'15:15').toISOString(),version:'v1',picks:[],
  coverage:{expected:codes.length,valid:codes.length,status:'complete'},
  stocks:codes.map(code=>({code,name:rows[code].name,round:1,
   events:i===0?['启动']:i===exits[code]?['主升浪移出']:[],price:rows[code].bars[i].close,change:0,gap:0,volumeRatio:1}))};
};
const output=[];
for(const budget of [200000,300000]){
 const open=()=>new WaveFund('',join(base,String(budget)),'wave_fund','zhushenglang',false);
 let account=open();
 account.change('clone',at(0,'09:00'));
 const states=[];
 for(const [i,date] of dates.entries()){
  for(const time of i?['09:31','09:32','15:30']:['15:30']){
   const instant=at(i,time);
   await account.tick(()=>instant,dates,board,daily,async symbols=>symbols.map(code=>{
    const {bars}=rows[code],bar=bars[i],prev=bars[i-1].close;
    return {code,price:bar.open,prev_close:prev,limit_up:Math.round(prev*110)/100,limit_down:Math.round(prev*90)/100,
     quote_time:instant.toISOString(),volume_shares:bar.volume_shares,order_book:fixtureBook(bar.open)};
   }),async input=>input.candidates.map(({code})=>({code,budget,reason:'固定测试仓位'})));
   const {last,curve,trades}=account.report();
   assert.equal(last.date,date);
   assert(last.equity>0);
   states.push({date,time,cash:last.cash,equity:last.equity,positions:last.positions,
    pending:last.pending.map(({code,side,signal,budget,reason})=>({code,side,signal,budget,reason})),fills:trades.length});
   if(time==='15:30'){
    account=open();
    assert.deepEqual(account.report().curve,curve);
    assert.deepEqual(account.report().trades,trades);
   }
  }
 }
 const {last,curve,trades}=account.report();
 assert.equal(curve.length,dates.length);
 assert.equal(last.positions.length,0);
 assert.equal(last.cash,last.equity);
 assert.equal(trades.length,6);
 for(const code of codes){
  const pair=trades.filter(t=>t.code===code);
  assert.equal(pair.length,2);
  assert.deepEqual(pair.map(t=>t.side).sort(),['买入','卖出']);
  assert(pair[0].shares>0&&pair[0].shares===pair[1].shares);
  for(const t of pair)assert(t.price>0&&Number.isFinite(t.cost));
 }
 output.push({budget,states,curve,trades:trades.map(({code,date,at,side,price,cost,shares,status,signal})=>
  ({code,date,at,side,price,cost,shares,status,signal}))});
}
console.log(JSON.stringify(output));
