import test from 'node:test'
import assert from 'node:assert/strict'
import {officialLimits} from './official-limits.mjs'
test('官方涨停榜尊重成交顺序、缺失证据和清仓',()=>{
 const rows=Array.from({length:5},()=>({trades:[],positions:[],limits:{unresolved:[],limitHits:[]}}))
 const d=rows[4],code='000001.SZ'
 assert.equal(officialLimits(rows),null)
 d.trades=[{code,side:'买入',shares:100,at:new Date(1000).toISOString()},{code,side:'卖出',shares:100,at:new Date(3000).toISOString()}]
 assert.equal(officialLimits(rows),0)
 d.limits.unresolved.push(code)
 d.limits.limitHits=[1000,3000,4000].map(time=>({time,code}))
 assert.equal(officialLimits(rows),null)
 d.limits.limitHits.push({time:2000,code},{time:2001,code})
 assert.equal(officialLimits(rows),1)
 assert.equal(officialLimits(rows.slice(1)),null)
})
