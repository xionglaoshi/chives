import {verifyExits} from './exit-replay.mjs'
import {versionedSignals,requireEligible} from './eligibility.mjs'
import {createPublicKey} from 'node:crypto'
import {releasedRules} from './release-rules.mjs'
import {receiptOrders,comparePlan} from './seals.mjs'
import {orderBooks} from './opening-books.mjs'
import {noticeEvents,archiveDistributions,checkDistributions,distributionHistory} from './distributions.mjs'
import pg from 'pg'
import {readFileSync,readdirSync} from 'node:fs'
import {userInfo} from 'node:os'
import {pathToFileURL} from 'node:url'
import {archiveBenchmark,independentPrices,fetchBars} from './reference.mjs'
import {saveVerified} from './verify.mjs'

// Daily highs prove a miss only. Positive evidence needs the actual observation time.
export async function limitEvidence(pool,date,highs,codes){
 const result={limitHits:[],unresolved:[]}
 if(!codes.length)return result
 const {rows}=await pool.query(`select code,stamp,quote,conflicting from opening_books
  where code=any($1::text[]) and stamp>=$2 and stamp<$3
  and observed_at between stamp and stamp+interval '60 seconds' order by stamp`,
  [codes,date+'T09:30:00+08:00',date+'T09:35:00+08:00'])
 for(const code of codes){
  const books=rows.filter(r=>r.code===code),cap=books[0]?.quote?.limit_up,high=highs[code]
  const valid=Number.isFinite(cap)&&cap>0&&Number.isFinite(high)&&high>0&&high<=cap&&
   books.every(({quote:q,stamp,conflicting})=>!conflicting&&q?.code===code&&Date.parse(q.quote_time)===+stamp&&
    q.limit_up===cap&&Number.isFinite(q.price)&&q.price>0&&q.price<=high)
  if(valid&&high<cap)continue
  result.unresolved.push(code)
  if(valid)for(const {quote,stamp} of books)if(quote.price===cap)result.limitHits.push({code,time:+stamp})
 }
 return result
}

export async function verifyAccounts(pool,snapshot,independent,load=fetchBars,engine,distributions,key,signals=()=>undefined,operatingRules,lateEvidence=[]){
 const {rows}=await pool.query(`select a.id,not exists(select 1 from settlements s where s.account_id=a.id and not s.verified) as supplemental
  from accounts a join bots b on b.id=a.bot_id
  join users u on u.id=b.owner_id where not u.disabled and b.ledger_device is not null
  and exists(select 1 from releases r where r.bot_id=b.id and r.withdrawn_at is null)
  and (exists(select 1 from settlements s where s.account_id=a.id and not s.verified)
   or (a.id=any($1::uuid[]) and exists(
    select 1 from settlements s where s.account_id=a.id and s.verified and s.evidence->>'prelaunch'='false'
    having count(*)>=5 and not exists(select 1 from rankings r where r.bot_id=a.bot_id
     and r.board='limits' and r.as_of=max(s.day)))))
  union all select a.id,false from accounts a join clone_consents g on g.grant_id=a.sample_grant
  join devices d on d.id=g.device_id join users u on u.id=d.owner_id
  where d.revoked_at is null and not u.disabled
  and exists(select 1 from settlements s where s.account_id=a.id and not s.verified)
  order by id`,[lateEvidence])
 const priorByDate=new Map(snapshot.points.map(([date],i)=>[date,snapshot.points[i-1]?.[0]]))
 const results=[],cache=new Map(),notices=new Map()
 const resolve=async row=>{
  const key=JSON.stringify([row.code,row.record,row.ex,row.notice,row.cash,row.stock])
  if(!notices.has(key)){
   const {archiveNotice}=await import('./notices.mjs')
   notices.set(key,archiveNotice(pool,row,snapshot.points.at(-1)[0]))
  }
  return notices.get(key)
 }
 const bars=async(code,first,last)=>{
  const key=[code,first,last].join('/')
  if(!cache.has(key))cache.set(key,load(code,first,last))
  return cache.get(key)
 }
 for(const {id,supplemental} of rows){
  try{
   const history=await pool.query('select evidence from settlements where account_id=$1 order by day',[id])
   const days=history.rows.map(r=>r.evidence)
   const expected=checkDistributions(days,distributions??[])
   const terms=[]
   const actions=await noticeEvents(days,expected,async row=>{
    const term=await resolve(row)
    terms.push(term)
    return term
   })
   const prices=await independentPrices(days,snapshot,bars)
   const evidence=await independent(id)
   if(supplemental&&!evidence)throw Error('补证缺少完整涨停时序')
   const automatic=evidence===null
   if(!automatic&&(evidence.account!==id||!Array.isArray(evidence.sessions)||evidence.sessions.length!==days.length))throw Error('独立凭证范围不符')
   const match=await releasedRules(pool,id,key)
   const sessions=[],recentBuys=new Set()
   for(const [i,price] of prices.entries()){
    let record
    if(automatic){
     record={date:price.date,prior:priorByDate.get(price.date),limitHits:[],unresolved:[]}
     if(i>=prices.length-5){
      for(const t of days[i].trades)if(t.side==='买入'&&t.shares>0)recentBuys.add(t.code)
      Object.assign(record,await limitEvidence(pool,price.date,price.highs,Object.keys(price.highs).filter(c=>recentBuys.has(c))))
     }
    }else record=evidence.sessions[i]
    if(record.date!==price.date)throw Error('凭证日期不符')
    for(const hit of record.limitHits??[]){
     if(typeof hit.code!=='string'||!hit.code||!Number.isSafeInteger(hit.time)||
      (hit.time>Date.parse(price.date+'T11:30:00+08:00')&&hit.time<Date.parse(price.date+'T13:00:00+08:00'))||
      hit.time<Date.parse(price.date+'T09:25:00+08:00')||hit.time>Date.parse(price.date+'T15:00:00+08:00'))throw Error('涨停时序不属于当日交易时段')
    }
    const binding=match(days[i],automatic?null:record)
    if(record.orderSource!==undefined&&record.orderSource!=='sealed-v1')throw Error('未知委托来源')
    const sourceOrders=automatic?await receiptOrders(pool,id,price.date,true):record.orderSource==='sealed-v1'
     ?comparePlan(await receiptOrders(pool,id,price.date),record.expectedFills,binding)
     :record.orders
    const orders=await orderBooks(pool,sourceOrders)
    requireEligible(binding,orders,price.date,signals)
    sessions.push({...record,...price,...binding,orders,terms:terms.filter(t=>t.exDate===price.date),actionsChecked:true,actions:actions[i]})
   }
   const db=await pool.connect()
   try{await saveVerified(db,id,{sessions,supplemental,checkExits:rows=>verifyExits(rows,signals,operatingRules)},engine)}finally{db.release()}
   results.push({id,verified:true,days:days.length,...automatic?{source:'sealed-complete'}:{}})
  }catch(e){results.push({id,verified:false,reason:e.code==='ENOENT'?'等待独立凭证':e.message})}
 }
 return results
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const user=userInfo().username
 if(!['chives-hub-stage','chives-hub-prod'].includes(user))throw Error('核验仅允许独立服务账号')
 const pool=new pg.Pool({user,host:'/var/lib/'+user,database:'postgres',max:2})
 try{
  const snapshot=await archiveBenchmark(pool,JSON.parse(readFileSync('/var/lib/chives-market/csi300.json','utf8')))
  const archive=await archiveDistributions(pool,snapshot)
  console.log(JSON.stringify({distributions:archive}))
  const sources=await distributionHistory(pool,snapshot.points[0][0],archive.last)
  const engine=await import('./fund-execution.mjs')
  let late=[]
  try{late=readdirSync('/etc/'+user+'/evidence').filter(f=>/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/.test(f)).map(f=>f.slice(0,-5))}
  catch(e){if(e.code!=='ENOENT')throw e}
  const results=await verifyAccounts(pool,snapshot,id=>{
   try{
    const evidence=JSON.parse(readFileSync('/etc/'+user+'/evidence/'+id+'.json','utf8'))
    if(!evidence)throw Error('独立凭证为空')
    return evidence
   }
   catch(e){if(e.code==='ENOENT')return null;throw e}
  },fetchBars,engine,sources,createPublicKey(readFileSync('/var/lib/'+user+'/signing.pem')),versionedSignals('/etc/'+user+'/signals'),await import('./operating-rules.mjs'),late)
  console.log(JSON.stringify({asOf:snapshot.points.at(-1)[0],results}))
  if(results.some(x=>!x.verified))process.exitCode=2
 }finally{await pool.end()}
}
