import test from 'node:test'
import assert from 'node:assert/strict'
import * as rules from '../apps/server/src/strategies/operating-rules.ts'
import {verifyExits,checkExit} from './exit-replay.mjs'

const code='600001.SH',source='2026-12-10',bought='2026-12-11',signal='2026-12-14'
const entry={policy:{executor:'spring'},key:'original',code,bought,source,price:10}
const load=(key,date)=>({key,date,target:null,codes:[code],observations:{
 [code]:{events:[],evidence:date===source?{anchor:9,target:12,factor:1}:{adjusted:8,factor:1}}
}})
const history=()=>[
 {date:bought,signalKey:entry.key,exitPolicy:entry.policy,rules:['original'],orders:[{signal:source}],
 executions:[{code,side:'买入',price:10}]},
 {date:signal,orders:[],executions:[]},
 {date:'2026-12-15',signalKey:'new',exitPolicy:{executor:'ma'},rules:['new'],orders:[{signal,ruleVersion:'original'}],
 executions:[{code,side:'卖出',remaining:10}]},
 {date:'2026-12-16',orders:[{signal,ruleVersion:'original'}],executions:[{code,side:'卖出',remaining:0}]}
]
test('旧版入场、部分卖出和延期成交仍按原信号退出',()=>{
 verifyExits(history(),load,rules)
 const rows=history()
 rows[2].orders[0].ruleVersion='new'
 assert.throws(()=>verifyExits(rows,load,rules),/版本/)
 rows[2].orders[0].ruleVersion='original'
 rows[2].executions[0].remaining=0
 assert.throws(()=>verifyExits(rows,load,rules),/持仓/)
})
test('不接受缺档、除权后不可比支撑、虚构卖点及未来信号',()=>{
 assert.throws(()=>verifyExits(history(),()=>undefined,rules),/档案/)
 for(const evidence of [{adjusted:8,factor:2},{adjusted:10,factor:1}]){
  assert.throws(()=>verifyExits(history(),(key,date)=>{
   const row=load(key,date)
   if(date===signal)row.observations[code].evidence=evidence
   return row
  },rules),/退出规则/)
 }
 const rows=history()
 rows[2].orders[0].signal=rows[2].date
 assert.throws(()=>verifyExits(rows,load,rules),/持仓/)
})
test('持有期限按交易日计算，复合规则可设置独立期限',()=>{
 const run=maximum=>checkExit({...entry,policy:{executor:'composite',maximum}},signal,[bought,signal],load,rules)
 assert.equal(run(2),'达到策略持仓期限')
 assert.throws(()=>run(3),/退出规则/)
})
test('盘前财报更正仅用原信号下一交易日，延期成交不得引用后续公告',()=>{
 const calendar=[bought,signal,'2026-12-15','2026-12-16']
 const run=target=>checkExit({...entry,policy:{executor:'earnings',opening:true}},signal,calendar,(key,date,session)=>{
  const row=load(key,date)
  if(session){
   row.target=session
   row.cutoff=session+'T09:27:59+08:00'
   row.observations[code].evidence=date===source?{reportPeriod:'Q3'}:session===target?
    {earningsCorrections:{Q3:{id:'change',publishedAt:'2026-12-14T18:30:00+08:00',sue:-1}}}:{}
  }
  return row
 },rules)
 assert.match(run(calendar[2]),/更正/)
 assert.throws(()=>run(calendar[3]),/退出规则/)
})
