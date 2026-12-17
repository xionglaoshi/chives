// Aggregate-only, read-only historical rule audit. Local trades are not certified fills.
import {readFileSync} from 'node:fs'
import {checkExit,exitPolicy} from './exit-replay.mjs'
import {archivedSignals,signalKey} from './eligibility.mjs'
import {executionVersion} from './release-rules.mjs'
import * as rules from '../apps/server/src/strategies/operating-rules.ts'
const [date,dir]=process.argv.slice(2)
if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!dir)throw Error('需要结算日和信号目录')
const read=file=>JSON.parse(readFileSync(new URL('../'+file,import.meta.url),'utf8'))
const load=archivedSignals(dir)
let checked=0,failed=0,missing=0
for(const spec of read('config/fund-strategies.json')){
 const days=read('bots/'+spec.botId+'/fund/account.json').state.days
 const calendar=days.map(d=>d.date),i=calendar.indexOf(date)
 if(i<1){missing++;continue}
 for(const sell of days[i].trades.filter(t=>t.side==='卖出'&&t.shares>0)){
  checked++
  try{
   const code=sell.code,bought=days[i-1].positions.find(p=>p.code===code)?.bought
   const first=days[calendar.indexOf(bought)]
   const buy=first?.trades.find(t=>t.code===code&&t.side==='买入'&&t.shares>0)
   if(!buy||(buy.ruleVersion??first.closeReview?.version)!==executionVersion(spec))throw Error('入场版本无法确认')
   const reason=checkExit({key:signalKey(spec),policy:exitPolicy(spec),code,bought,price:buy.price,source:buy.signal},
    sell.signal,calendar,load,rules)
   console.log(spec.id,reason)
  }catch(error){failed++;console.log(spec.id,error.message)}
 }
}
console.log({checked,failed,missing})
if(!checked||failed||missing)process.exitCode=1
