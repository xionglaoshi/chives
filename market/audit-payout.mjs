// Read-only, local developer check. No account files or holdings are sent to the hub.
// apps/server/node_modules/.bin/tsx market/audit-payout.mjs BOT_ID SYMBOL EX_DATE EXPECTED_CENTS
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {CompanyActionStore,applyCashActions,accountEquity} from '../apps/server/src/strategies/company-actions.ts'
import {audit,project} from './ledger.mjs'

const [bot,code,date,expected]=process.argv.slice(2)
assert(/^[a-z0-9_-]+_fund$/.test(bot)&&/^\d{6}\.(SH|SZ|BJ)$/.test(code)&&/^\d{4}-\d{2}-\d{2}$/.test(date))
const cents=Number(expected)
assert(Number.isSafeInteger(cents)&&cents>0)
const source=new URL('../bots/'+bot+'/fund/account.json',import.meta.url)
const original=readFileSync(source)
const {days}=JSON.parse(original).state
const store=new CompanyActionStore(fileURLToPath(new URL('../public-data/mechanical-cache/corporate-actions/',import.meta.url)))
const {actions,issues}=store.assess(date,new Date(Math.min(Date.now(),Date.parse(date+'T23:59:59+08:00'))),[code])
assert.deepEqual(issues,[])
const terms=actions.find(a=>a.code===code&&a.exDate===date)
assert(terms&&terms.type==='cash-dividend'&&terms.paymentDate===date,'需要同日除息派现公告')
const history=days.filter(d=>d.date<date),record=history.at(-1)
assert.equal(record.date,terms.recordDate)
const held=record.positions.find(p=>p.code===code)
assert.equal(Math.round(held.shares*terms.cashPerShare*100),cents)
const entry={date,positions:structuredClone(record.positions),cash:record.cash,gaps:[],trades:[],
 receivables:structuredClone(record.receivables??[]),corporateActions:[]}
const prior=audit(history.map(project)).at(-1)
assert.equal(prior.due,0,'此隔离用例要求无其他待收款')
const price=entry.positions.find(p=>p.code===code)
price.close=Number((price.close-terms.cashPerShare).toFixed(2))
function replay(settlement){
 applyCashActions(entry,history,[terms],settlement)
 entry.equity=accountEquity(entry)
 const result=audit([...history,entry].map(project)).at(-1)
 assert.equal(result.assets,prior.assets)
 assert.equal(result.due,settlement?0:cents)
 assert.equal(result.cash,prior.cash+(settlement?cents:0))
 assert.equal(result.dividends,settlement?cents/100:0)
 return result
}
for(const phase of [false,true]){
 const once=replay(phase)
 assert.deepEqual(replay(phase),once)
}
assert.deepEqual(entry.corporateActions.map(x=>x.stage),['confirmed','paid'])
assert.equal(terms.id,code+'@'+date)
console.log('REPLAY PASS',terms.source,'record shares',held.shares,'cash cents',cents,'duplicate confirmation and payment rejected, neutral ex-price NAV')
const actual=days.find(d=>d.date===date)
if(actual){
 const verified=audit(days.map(project)).find(d=>d.date===date)
 const events=verified.actions.filter(e=>e.id===terms.id)
 assert.deepEqual(events.map(e=>[e.stage,e.amount,e.shares,e.code]),['confirmed','paid'].map(stage=>[stage,cents,held.shares,code]))
 assert(!actual.receivables?.some(e=>e.action.id===terms.id))
 console.log('SETTLED PASS',date,'cash cents',cents)
}else{
 console.log('PENDING actual settlement',date)
 process.exitCode=2
}
assert.deepEqual(readFileSync(source),original)
