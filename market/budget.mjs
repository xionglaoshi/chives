// Monetary values in the order are yuan. The independent cash ledger uses fen.
export function cents(value){
 const amount=Math.round((value+Number.EPSILON)*100)
 if(!Number.isFinite(value)||value<0||!Number.isSafeInteger(amount)||amount/100!==value)
  throw Error('预算金额必须精确到分')
 return amount
}
export function checkBudgets(orders,cash,held){
 if(!Number.isSafeInteger(cash)||cash<0)throw Error('开盘现金无效')
 const used=new Set()
 let remaining=cash
 for(const order of orders){
  if(order.side!=='买入')continue
  if(used.has(order.code)||held.has(order.code))throw Error('重复买入或已持仓')
  used.add(order.code)
  const amount=cents(order.budget)
  if(!amount||amount>remaining)throw Error('预算合计超过盘前可用现金或金额为零')
  remaining-=amount
 }
 return cash-remaining
}
export function checkSpend(order,fill){
 if(order.side!=='买入')return
 const gross=Math.round(fill.price*fill.shares*100)
 if(!Number.isSafeInteger(gross)||gross<=0||!Number.isSafeInteger(fill.fee)||fill.fee<0||
   gross+fill.fee>cents(order.budget))throw Error('买入含费金额超过委托预算或成交金额无效')
}
