import {checkBudgets,checkSpend} from './budget.mjs'
// Inputs are certified orders and time-stamped depth from the independent
// archive. Neither participant fills nor a supplied "matched" flag are used.
export function reconstruct(date,record,engine){
 const start=Date.parse(date+'T09:30:00+08:00')
 if(!Number.isFinite(start)||!Array.isArray(record.orders))throw Error('缺少独立委托档案')
 const used=new Set()
 let last=start
 return record.orders.map(order=>{
  const {code,side,at,receipt,quote:q,held,available,cash,budget,signal,bought,referenceClose}=order
  const sell=side==='卖出',time=Date.parse(at)
  const lot=engine.lot(code)
  if(!lot||!receipt||used.has(receipt)||(!sell&&side!=='买入')||!Number.isFinite(time)||time<last||time>=start+300000
    ||!/^\d{4}-\d{2}-\d{2}$/.test(signal)||signal>=date||(!sell&&signal!==record.prior))throw Error('委托时序或标的无效')
  used.add(receipt)
  last=time
  if(!Number.isSafeInteger(held)||held<0||!Number.isSafeInteger(available)||available<0||available>held
     ||!Number.isFinite(cash)||cash<0||(!sell&&(!Number.isFinite(budget)||budget<=0||held))
     ||(sell&&(!available||!bought||bought>=date)))throw Error('委托资金或可卖持仓不符')
  const stamp=Date.parse(q?.quote_time)
  if(!q||q.code!==code||!Number.isFinite(stamp)||stamp<start||stamp>time||time-stamp>60000||
     ![q.price,q.prev_close,q.limit_up,q.limit_down,q.volume_shares].every(x=>Number.isFinite(x)&&x>0)||
     q.limit_up<=q.limit_down||q.price<q.limit_down||q.price>q.limit_up||
     (sell? q.price<=q.limit_down:q.price>=q.limit_up)||!engine.verifiedBook(q)||
     (sell&&(!Number.isFinite(referenceClose)||Math.abs(q.prev_close-referenceClose)>.011)))throw Error('独立盘口或价格限制不符')
  const {fill}=engine.matchOpening(q,lot,sell,held,Math.min(cash,budget??0),available)
  if(!fill||sell&&cash+fill.gross<fill.fees)throw Error('独立盘口无法成交')
  return {receipt,code,side,at,time,matched:true,shares:fill.shares,price:fill.averagePrice,
    fee:Math.round(fill.fees*100),remaining:sell?held-fill.shares:fill.shares,
    status:fill.unfilledShares?'部分成交':'已成交'}
 })
}

// Walk the trusted market tape, without accepting a participant's positions
// or cash as the starting point for the next fill. Cash dividends settle
// after the opening auction. Stock distributions change shares before it.
export function replayOrders(sessions,engine){
 const holdings=new Map(),locks=new Map(),receipts=new Set(),result=[]
 let balance=100000000,previous
 for(const session of sessions){
  const {date,orders,actions,terms=[]}=session
  if(!Array.isArray(orders)||!Array.isArray(actions)||!session.actionsChecked)throw Error('缺少独立委托或权益档案')
  if(previous&&(date<=previous.date||orders.length&&session.prior!==previous.date))throw Error('委托前一交易日不符')
  // Sell proceeds and dividends credited later cannot fund a prior allocation.
  checkBudgets(orders,balance,holdings)
  for(const e of actions){
   if(e.stage!=='shares-pending'&&e.stage!=='shares-credited')continue
   const position=holdings.get(e.code)
   if(!position||!Number.isSafeInteger(e.shares)||e.shares<=0)throw Error('独立持仓不具备送转权益')
   const lock=locks.get(e.id)
   if(lock){
    if(e.stage!=='shares-credited'||lock.code!==e.code||lock.shares!==e.shares)throw Error('送转解锁不符')
    position.locked-=e.shares
    locks.delete(e.id)
   }else{
    position.shares+=e.shares
    if(e.stage==='shares-pending'){position.locked+=e.shares;locks.set(e.id,e)}
   }
  }
  const executions=[]
  for(const order of orders){
   const {code,side,receipt}=order
   const position=holdings.get(code)
   const held=position?.shares??0,available=held-(position?.locked??0)
   const state={held,available,cash:balance/100,bought:position?.bought}
   if(side==='卖出'){
    const close=previous?.closes[code]
    if(!(close>0))throw Error('缺少独立前收')
    const action=terms.find(t=>t.code===code&&t.exDate===date)
    const price=action?(close-(action.cashForReference??action.cashPerShare))/(1+(action.stockForReference??action.stockPerShare??0)):close
    state.referenceClose=Math.round((price+Number.EPSILON)*100)/100
   }
   for(const [key,value] of Object.entries(state)){
    if(order[key]!==undefined&&order[key]!==value)throw Error('委托前状态不符 '+key)
   }
   if(receipts.has(receipt))throw Error('委托回执重复')
   const [fill]=reconstruct(date,{prior:session.prior,orders:[{...order,...state}]},engine)
   if(executions.length&&fill.time<executions.at(-1).time)throw Error('委托顺序不符')
   checkSpend(order,fill)
   receipts.add(receipt)
   balance+=(side==='卖出'?1:-1)*Math.round(fill.price*fill.shares*100)-fill.fee
   if(!Number.isSafeInteger(balance)||balance<0)throw Error('委托资金不足')
   if(side==='买入')holdings.set(code,{shares:fill.shares,locked:0,bought:date})
   else if(!fill.remaining)holdings.delete(code)
   else position.shares=fill.remaining
   executions.push(fill)
  }
  for(const event of actions)if(event.stage==='paid')balance+=event.amount
  if([...holdings.keys()].some(code=>!(session.closes[code]>0)))throw Error('缺少独立持仓估值')
  result.push({...session,executions,closingCash:balance})
  previous=session
 }
 return result
}
