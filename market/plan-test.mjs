import test from 'node:test'
import assert from 'node:assert/strict'
import {makeSeal,coversPlan,commitment} from './seals.mjs'
import {createHash} from 'node:crypto'
const date='2026-12-16',signal='2026-12-15'
const buy={code:'600001.SH',side:'买入',signal,budget:1100}
const sell={code:'600002.SH',side:'卖出',signal}
function ids(s,orders){
 return orders.map(o=>commitment(date,o,s.nonces[createHash('sha256').update(JSON.stringify(
  [o.code,o.side,o.signal,o.budget??null,null])).digest('hex')]))
}
test('整批盘前摘要校验顺序、漏单、重复、日期和填充',()=>{
 const s=makeSeal({days:[{pending:[buy,sell]}]},date)
 const ordered=ids(s,[sell,buy])
 assert(coversPlan(date,s.commitments,ordered))
 for(const wrong of [[],ordered.slice(1),ordered.slice().reverse(),[...ordered,ordered[0]]])
  assert(!coversPlan(date,s.commitments,wrong))
 assert(!coversPlan(signal,s.commitments,ordered))
 const changed=s.commitments.slice()
 changed[changed.findIndex(x=>!ordered.includes(x))]='a'.repeat(64)
 assert(!coversPlan(date,changed,ordered))
})
test('撤单重算及去重遵循交易引擎，空计划必须有独立摘要',()=>{
 const s=makeSeal({revision:1,days:[{pending:[buy,sell]}],opening:{date,revision:1,cancelledBuys:[buy.code],orders:[sell]}},date)
 assert(coversPlan(date,s.commitments,ids(s,[sell])))
 assert(!coversPlan(date,s.commitments,[]))
 const empty=makeSeal({days:[]},date)
 assert(coversPlan(date,empty.commitments,[]))
 assert.equal(empty.commitments.length,64)
})
