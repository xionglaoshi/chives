import {usesOpening,openingCutoff} from './eligibility.mjs'
// Use the signed rule that opened the position, even after a later release.
export function exitPolicy(strategy){
 return {executor:strategy.executor??strategy.id,opening:usesOpening(strategy),
  maximum:strategy.composite?.maxHoldingSessions??strategy.mechanical?.maxHoldingSessions}
}
export function checkExit(entry,signal,calendar,load,rules){
 const {policy,key,code,bought,price,source}=entry
 const start=calendar.indexOf(bought),end=calendar.indexOf(signal)
 if(start<0||end<start||!policy||!(price>0))throw Error('缺少独立入场或持仓日历')
 function board(day,target){
  const row=load(key,day,target)
  if(!row?.observations||row.key!==key||row.date!==day||row.target!==(target??null)&&row.target!==null)
   throw Error('缺少独立退出档案 '+day)
  return row
 }
 const opening=board(source,bought)
 if(policy.opening&&(opening.target!==bought||opening.cutoff!==openingCutoff(bought)))throw Error('缺少入场盘前档案')
 if(!opening.codes.includes(code))throw Error('入场标的不在独立候选中')
 const position={code,bought,entryPrice:price,entry:opening.observations[code]?.evidence}
 const {executor,maximum}=policy
 if(policy.opening){
  // A delayed sale retains its original signal, not the filing state on its eventual fill day.
  const next=calendar[end+1]
  const morning=next&&load(key,signal,next)
  if(morning?.target===next&&morning?.date===signal&&morning?.key===key&&morning.cutoff===openingCutoff(next)){
   const reason=rules.exitReason(executor,morning.observations[code],position,0,maximum)
   if(reason)return reason
  }
 }
 const current=board(signal).observations[code]
 if(executor==='zhushenglang'){
  if(current?.events.includes('主升浪移出'))return '主升浪移出'
 }else{
  let annual
  if(executor==='fscore'){
   for(let i=start;i<=end;i++){
    const day=calendar[i]
    if(Date.parse(day)-Date.parse(position.fscoreReviewedAt??bought)<365*86400000)continue
    annual=rules.reviewFscorePosition(day,board(day).observations[code],position)
    if(annual)position.fscoreReviewedAt=day
   }
  }
  const reason=rules.exitReason(executor,current,position,end-start+1,maximum)
  if(reason)return reason
  if(annual==='退出'&&position.fscoreReviewedAt===signal)return '持仓一年复核未达入选条件'
 }
 throw Error('卖出未通过独立退出规则')
}
export function verifyExits(sessions,load,rules){
 const calendar=sessions.map(s=>s.date),book=new Map()
 for(const day of sessions){
  for(const [i,fill] of day.executions.entries()){
   const order=day.orders[i],code=fill.code
   if(fill.side==='买入'){
    if(book.has(code))throw Error('重复入场')
    book.set(code,{code,bought:day.date,price:fill.price,source:order.signal,
     policy:day.exitPolicy,key:day.signalKey,version:day.rules[0]})
   }else{
    const entry=book.get(code)
    if(!entry||order.signal>=day.date)throw Error('缺少卖出前持仓')
    if(!day.prelaunch){
     if(order.ruleVersion&&order.ruleVersion!==entry.version)throw Error('退出策略版本不符')
     checkExit(entry,order.signal,calendar,load,rules)
    }
    if(!fill.remaining)book.delete(code)
   }
  }
 }
}
