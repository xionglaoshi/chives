// Local parity test only. This reuses participant snapshots and supplies no independent proof.
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {project} from './ledger.mjs'
import {replayOrders} from './matching.mjs'
const engine=await import(pathToFileURL(resolve(process.argv[2])).href)
const read=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url)))
const totals={accounts:0,buy:0,sell:0,partial:0,failed:0}
for(const {botId} of read('config/fund-strategies.json')){
 const {days}=read('bots/'+botId+'/fund/account.json').state
 totals.accounts++
 const tape=days.map((day,i)=>({
  date:day.date,prior:days[i-1]?.date,actionsChecked:true,actions:project(day).actions,
  terms:(day.corporateActions??[]).map(x=>x.action),
  closes:Object.fromEntries(day.positions.map(p=>[p.code,p.close])),
  orders:day.trades.filter(t=>t.shares>0).map((t,index)=>({code:t.code,side:t.side,at:t.at,
    receipt:day.date+'#'+index,quote:t.quote,budget:t.budget,signal:t.signal}))
 }))
 try{
  const sessions=replayOrders(tape,engine)
  for(const [i,session] of sessions.entries()){
   const day=days[i],trades=day.trades.filter(t=>t.shares>0)
   assert.equal(session.closingCash,Math.round(day.cash*100),day.date+' 现金差异')
   assert.equal(session.executions.length,trades.length)
   for(const [index,fill] of session.executions.entries()){
    const t=trades[index]
    if(fill.shares!==t.shares||fill.price!==t.price||fill.fee!==Math.round(t.cost*100)||fill.status!==t.status)throw Error('成交差异 '+day.date)
    if(t.side==='买入')totals.buy++;else totals.sell++
    if(t.status==='部分成交')totals.partial++
   }
  }
 }catch(e){totals.failed++;console.error(botId,e.message)}
}
console.log(totals)
if(totals.failed)process.exitCode=1
