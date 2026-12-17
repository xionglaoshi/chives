// Projection is intentionally independent of model prompts, plans and the private account file.
const cents=n=>Math.round(n*100)
const check=(ok,message)=>{if(!ok)throw Error(message)}
const sum=xs=>xs.reduce((a,b)=>a+b,0)
export function projectTrade({code,side,shares,price,cost,at,status,ruleVersion}){
 return {code,side,shares,price,fee:cents(cost),at,status,ruleVersion}
}
export function redactSkipped(t){
 return t.shares===0?{code:'',side:'',shares:0,price:null,fee:0,at:'',status:'未成交'}:t
}
export function project(day){
 return {date:day.date, cash:cents(day.cash), assets:day.equity==null?null:cents(day.equity),
  benchmark:day.benchmark,version:day.closeReview?.version, incomplete:!!day.gaps.length,
  positions:day.positions.map(({code,shares,cost,close,bought,ruleVersion})=>({code,shares,cost,close,bought,ruleVersion})),
  // Keep execution indices stable without exposing an unfilled selection.
  trades:day.trades.map(t=>redactSkipped(projectTrade(t))),
  actions:(day.corporateActions??[]).map(({action,stage,amount,shares})=>({id:action.id,code:action.code,stage,amount:cents(amount),shares})),
  due:sum((day.receivables??[]).map(x=>cents(x.amount)))}
}
export function audit(days){
 let cash=100000000, shares=new Map(), last='', due=new Map(),paid=new Set(),stock=new Map()
 const lots=new Map(),locked=new Map()
 return days.map(d=>{
  check(d.date>last&&!d.incomplete&&Number.isSafeInteger(d.assets),'日期或估值缺失 '+d.date)
  last=d.date
  const before=Object.fromEntries(shares)
  for(const e of d.actions){
   if(e.stage==='confirmed'){
    check(!paid.has(e.id)&&!due.has(e.id)&&e.amount>0,'重复权益')
    due.set(e.id,e.amount)
   }else if(e.stage==='paid'){
    check(due.get(e.id)===e.amount,'红利未确认')
    cash+=e.amount; paid.add(e.id); due.delete(e.id)
   }else if(['shares-credited','shares-pending'].includes(e.stage)){
    const previous=stock.get(e.id)
    check(Number.isSafeInteger(e.shares)&&e.shares>0&&shares.has(e.code)&&e.amount===0,'送转股份错误')
    if(previous){
     check(previous.stage==='shares-pending'&&e.stage==='shares-credited'&&
      previous.code===e.code&&previous.shares===e.shares,'送转解锁不符')
     locked.set(e.code,locked.get(e.code)-e.shares)
    }else{
     shares.set(e.code,shares.get(e.code)+e.shares)
     if(e.stage==='shares-pending')locked.set(e.code,(locked.get(e.code)??0)+e.shares)
    }
    stock.set(e.id,e)
   }else throw Error('未知权益事件')
  }
  for(const t of d.trades){
   if(t.shares===0)continue
   check(['买入','卖出'].includes(t.side)&&Number.isSafeInteger(t.shares)&&t.shares>0&&t.price>0&&Number.isSafeInteger(t.fee)&&t.fee>=0,'成交字段错误')
   const quantity=t.shares*(t.side==='买入'?1:-1)
   const gross=cents(t.shares*t.price)
   check(Number.isSafeInteger(gross)&&gross>0,'成交金额错误')
   cash-=Math.sign(quantity)*gross+t.fee
   check(Number.isSafeInteger(cash)&&cash>=0,'成交时资金不足')
   const lot=lots.get(t.code)
   if(quantity>0){
    check(!lot,'重复建仓')
    lots.set(t.code,{cost:(gross+t.fee)/100,bought:d.date})
   }else{
    const held=shares.get(t.code)
    check(lot&&lot.bought<d.date&&t.shares<=held-(locked.get(t.code)??0),'可卖股份不足')
    if(held===t.shares)lots.delete(t.code)
    else lot.cost=Math.round((lot.cost*(held-t.shares)/held+Number.EPSILON)*100)/100
   }
   const left=(shares.get(t.code)||0)+quantity
   check(left>=0,'超卖')
   if(left)shares.set(t.code,left);else shares.delete(t.code)
  }
  check(shares.size===d.positions.length&&new Set(d.positions.map(p=>p.code)).size===shares.size&&
   d.positions.every(p=>shares.get(p.code)===p.shares&&p.close>0),'持仓不符 '+last)
  for(const p of d.positions){
   const lot=lots.get(p.code)
   check(lot&&p.bought===lot.bought&&p.cost===lot.cost,'持仓成本或买入日期不符 '+last)
  }
  check(cash===d.cash&&cash>=0&&sum([...due.values()])===d.due,'资金不符 '+last)
  const value=sum(d.positions.map(p=>cents(p.shares*p.close)))
  check(value+cash+d.due===d.assets,'资产不符 '+last)
  return {...d,nav:d.assets/100000000,exposure:value/d.assets,
   dividends:sum(d.actions.filter(e=>e.stage==='paid').map(e=>e.amount))/100,
   rebalance:d.trades.some(t=>t.shares>0)?{before,after:Object.fromEntries(shares)}:null}
 })
}
