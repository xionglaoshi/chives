import test from 'node:test'
import assert from 'node:assert/strict'
import {checkBudgets,checkSpend} from './budget.mjs'
import {replayOrders} from './matching.mjs'
const buy={side:'买入',code:'600001.SH',budget:1005.01}
const other={...buy,code:'600002.SH',budget:994.99}
test('预算逐笔精确到分，合计以盘前现金为限',()=>{
 assert.equal(checkBudgets([buy,other],200000,new Set()),200000)
 for(const budget of [0,-1,995,994.991,Infinity,NaN,'1',null]){
  assert.throws(()=>checkBudgets([buy,{...other,budget}],200000,new Set()))
 }
})
test('卖出不能垫付预算，禁止重复买入和卖完当日买回',()=>{
 const sell={...buy,side:'卖出'}
 assert.throws(()=>checkBudgets([sell,other],99498,new Set([buy.code])),/现金/)
 assert.throws(()=>checkBudgets([buy,buy],300000,new Set()),/重复/)
 assert.throws(()=>checkBudgets([sell,buy],300000,new Set([buy.code])),/持仓/)
})
test('撮合前核算整批预算，部分成交不释放订单额度',()=>{
 const day={date:'2026-12-16',actions:[],actionsChecked:true,orders:[{...buy,budget:999500},other]}
 assert.throws(()=>replayOrders([day],{}),/现金/)
 const fill={price:10,shares:100,fee:501}
 checkSpend(buy,fill)
 checkSpend(buy,{...fill,shares:50})
 assert.throws(()=>checkSpend(buy,{...fill,fee:502}),/含费/)
})
