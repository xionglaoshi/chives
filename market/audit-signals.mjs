// Read-only comparison. Output aggregates only. Never copy private accounts to the hub.
import {readFileSync} from 'node:fs'
import {archivedSignals,requireEligible,signalKey} from './eligibility.mjs'
import {executionVersion} from './release-rules.mjs'
const [date,dir]=process.argv.slice(2)
if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!dir)throw Error('需要结算日期和独立信号目录')
const load=archivedSignals(dir)
const read=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url),'utf8'))
let checked=0,failed=0,missing=0,withoutTradeVersion=0
for(const spec of read('config/fund-strategies.json')){
 const day=read('bots/'+spec.botId+'/fund/account.json').state.days.find(d=>d.date===date)
 if(!day){missing++;console.log(spec.id,'缺日结');continue}
 const buys=day.trades.filter(t=>t.shares>0&&t.side==='买入')
 let pass=0
 for(const trade of buys){
  checked++
  if(!trade.ruleVersion)withoutTradeVersion++
  if((trade.ruleVersion??day.closeReview?.version)!==executionVersion(spec)){failed++;continue}
  try{
   requireEligible({signalKey:signalKey(spec),rules:[executionVersion(spec)]},[trade],date,load)
   pass++
  }catch{failed++}
 }
 console.log(spec.id,pass,buys.length)
}
console.log({date,checked,failed,missing,withoutTradeVersion})
if(missing||failed||!checked)process.exitCode=1
