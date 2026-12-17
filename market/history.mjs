import {createHash} from 'node:crypto'
function stable(x){
 if(Array.isArray(x))return x.map(stable)
 if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])]))
 return x
}
export const strategyHash=s=>createHash('sha256').update(JSON.stringify(stable(s))).digest('hex')
function summary(run){
 if(!run?.complete||run.requestedDays!==run.settledDays||run.settledDays<2)throw Error('回测未完整结算')
 const {annualized,cumulativeReturn,maximumDrawdown,completedSales,winRate}=run.metrics
 return {annualized,cumulativeReturn,maximumDrawdown,completedSales,winRate}
}
// Revision history contains only activated versions. No draft, conversation or research prose leaves the device.
export function activeStudy(revisions){
 const entry=revisions?.history?.().at(-1)
 if(!entry?.receipt||!entry.effectiveDay)return
 const replay=revisions.readReplay(entry.id,entry.receipt)
 if(replay.status!=='verified')return
 const {baseline,proposal}=replay.comparison
 if(!baseline||!proposal||baseline.requestedDays!==proposal.requestedDays||
   [baseline,proposal].some(r=>r.from!==replay.from||r.through!==replay.through))return
 const draft=revisions.get(entry.id)
 if(strategyHash(draft.package.strategy)!==strategyHash(revisions.active().strategy))return
 return {id:entry.id,receipt:entry.receipt,effectiveDay:entry.effectiveDay,
  strategy:strategyHash(draft.package.strategy),from:replay.from,through:replay.through,
  sessions:proposal.requestedDays,before:summary(baseline),after:summary(proposal)}
}
export function changes(old,next){
 if(!old)return []
 const result=[]
 function visit(key,a,b){
  if(JSON.stringify(stable(a))===JSON.stringify(stable(b)))return
  if([a,b].some(v=>v&&typeof v==='object')){
   for(const child of new Set([...Object.keys(a??{}),...Object.keys(b??{})]))
    visit(key+'.'+child,a?.[child],b?.[child])
  }else result.push({key,before:a??null,after:b??null})
 }
 for(const key of ['executor','cadence','nativeParameters','mechanical','composite'])visit(key,old[key],next[key])
 return result
}
