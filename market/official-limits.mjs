// Only count an observed hit strictly after a purchase and before a full exit.
export function officialLimits(window){
 if(window.length!==5)return null
 const open=new Set(),hits=new Set(),unknown=new Set()
 let bought=false
 for(const {trades,positions,limits} of window){
  const events=[]
  for(const trade of trades){
   if(!trade.shares)continue
   const time=Date.parse(trade.at)
   if(!Number.isFinite(time))return null
   events.push({time,code:trade.code,buy:trade.side==='买入',shares:trade.shares})
  }
  if(!limits)return null
  for(const code of limits.unresolved)if(open.has(code)||events.some(t=>t.buy&&t.code===code))unknown.add(code)
  const shares=new Map(positions.map(p=>[p.code,p.shares]))
  for(const e of events.slice().reverse()){
   const remaining=shares.get(e.code)??0
   e.exit=!e.buy&&!remaining
   shares.set(e.code,remaining+(e.buy?-1:1)*e.shares)
  }
  const order=e=>e.hit?1:e.buy?2:0
  events.push(...limits.limitHits.map(h=>({...h,hit:true})))
  events.sort((a,b)=>a.time-b.time||order(a)-order(b))
  for(const e of events){
   if(e.hit){if(open.has(e.code))hits.add(e.code)}
   else if(e.buy){bought=true;open.add(e.code)}
   else if(e.exit)open.delete(e.code)
  }
 }
 return bought&&[...unknown].every(code=>hits.has(code))?hits.size:null
}
