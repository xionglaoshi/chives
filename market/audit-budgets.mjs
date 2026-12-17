// Local audit only. Do not export any inputs, prompts, proposed budgets or receipts.
import {isDeepStrictEqual} from 'node:util'
import {readFileSync} from 'node:fs'
import {cents,checkSpend,checkBudgets} from './budget.mjs'
const read=file=>JSON.parse(readFileSync(new URL('../'+file,import.meta.url),'utf8'))
const totals={accounts:0,decisions:0,batches:0,rejectedBatches:0,buys:0,linked:0,legacyOrders:0,timeout:0,invalidFormat:0,errors:0}
function allocations(d){
 const accepted=new Map(),seen=new Set()
 let left=cents(d.initialCash)
 for(const batch of d.batches){
  totals.batches++
  if(cents(batch.input.cash)!==left)throw Error('批次可用现金不符')
  if(batch.failure){
   totals.rejectedBatches++
   if(batch.failure.startsWith('模型决策超时'))totals.timeout++
   if(batch.failure==='模型返回的分配格式无效')totals.invalidFormat++
   if(batch.accepted.length)throw Error('失败批次有预算')
   continue
  }
  const pool=new Set(batch.input.candidates.map(x=>x.code))
  if(pool.size!==batch.accepted.length||pool.size!==batch.proposed?.length)throw Error('批次候选数量不符')
  for(const [i,pick] of batch.accepted.entries()){
   const raw=batch.proposed[i]
   if(!pool.delete(pick.code)||seen.has(pick.code)||raw.code!==pick.code||!Number.isFinite(raw.budget)||raw.budget<0||
      Math.round((raw.budget+Number.EPSILON)*100)!==cents(pick.budget))throw Error('采纳金额或标的不符')
   seen.add(pick.code)
   left-=cents(pick.budget)
   if(left<0)throw Error('分配超额')
   if(pick.budget>0)accepted.set(pick.code,pick.budget)
  }
 }
 if(cents(d.plannedCash)!==cents(d.initialCash)-left)throw Error('计划总额不符')
 return accepted
}
for(const {botId} of read('config/fund-strategies.json')){
 const {days}=read('bots/'+botId+'/fund/account.json').state
 totals.accounts++
 const plans=new Map()
 for(const [i,day] of days.entries()){
  try{
   for(const d of [...day.earlierOpeningDecisions??[],day.decision].filter(Boolean)){
    if(plans.has(d.id))throw Error('重复分配记录')
    totals.decisions++
    plans.set(d.id,{date:d.signalDate,target:d.targetDay,picks:allocations(d)})
   }
   const prior=days[i-1]
   const buys=day.trades.filter(t=>t.shares>0&&t.side==='买入')
   totals.buys+=buys.length
   checkBudgets(buys,prior?cents(prior.cash):100000000,new Set(prior?.positions.map(p=>p.code)))
   for(const t of buys){
    checkSpend(t,{price:t.price,shares:t.shares,fee:cents(t.cost)})
    if(!t.decisionId&&prior?.date===t.signal&&prior.snapshot){
     const same=row=>row.code===t.code&&isDeepStrictEqual(row.evidence??null,t.evidence??null)
     if(prior.pending.some(o=>same(o)&&o.side===t.side&&o.signal===t.signal&&o.budget===t.budget&&o.reason===t.reason)&&
       prior.evidence.some(same)){
      totals.legacyOrders++
      continue
     }
    }
    const plan=plans.get(t.decisionId)
    if(!plan||plan.date!==t.signal||plan.target&&plan.target!==day.date||plan.picks.get(t.code)!==t.budget)
     throw Error('买入与预算记录无法关联')
    plan.picks.delete(t.code)
    totals.linked++
   }
  }catch(error){totals.errors++;console.log(botId,day.date,error.message)}
 }
}
console.log(totals)
if(totals.errors||!totals.buys||totals.linked+totals.legacyOrders!==totals.buys)process.exitCode=1
