import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const random=()=>randomBytes(32).toString('hex')
const fields=t=>[t.code,t.side,t.signal,t.budget??null,t.ruleVersion??null]
export const commitment=(date,t,nonce)=>hash(['opening-v1',date,...fields(t),nonce])
function pathFor(dir,id,date){return join(dir,'opening-'+hash([id,date])+'.json')}
// Bind the full ordered plan and all padding to a single slot. No count or security
// identifiers are added to the wire format. A subset cannot open the same marker.
const planDigest=(date,ids,padded)=>hash(['opening-plan-v2',date,ids,[...padded].sort()])
export function coversPlan(date,commitments,ids){
 if(commitments?.length!==64||new Set(commitments).size!==64||new Set(ids).size!==ids.length||
    ids.some(id=>!commitments.includes(id)))return false
 return commitments.some((marker,i)=>!ids.includes(marker)&&
  marker===planDigest(date,ids,commitments.filter((_,j)=>i!==j)))
}
export function makeSeal(account,date){
 const prev=account.days.at(-1),extra=account.opening
 const opening=extra?.date===date&&extra.revision===account.revision?extra:undefined
 const cancelled=new Set(opening?.cancelledBuys)
 const orders=(prev?.pending??[]).filter(o=>o.side!=='买入'||!cancelled.has(o.code))
 for(const order of opening?.orders??[])if(!orders.some(o=>o.code===order.code))orders.push(order)
 orders.sort((a,b)=>Number(b.side==='卖出')-Number(a.side==='卖出'))
 if(orders.length>64)throw Error('开盘委托超出留证容量')
 const nonces={},commitments=[]
 for(const order of orders){
  const key=hash(fields(order))
  if(nonces[key])throw Error('同一委托重复')
  const nonce=random()
  nonces[key]=nonce
  commitments.push(commitment(date,order,nonce))
 }
 const ids=commitments.slice()
 while(commitments.length<63)commitments.push(random())
 if(commitments.length===63)commitments.push(planDigest(date,ids,commitments))
 return {nonces,commitments:commitments.sort(),requestId:randomUUID()}
}
export async function sendSeal(account,owner,bot,dir,now,send){
 const local=new Date(+now+28800000).toISOString(),date=local.slice(0,10)
 if(local.slice(11,16)!=='09:28'&&local.slice(11,16)!=='09:29')return
 if([0,6].includes(new Date(date).getUTCDay()))return
 const path=pathFor(dir,account.id,date)
 if(!existsSync(path))writeFileSync(path,JSON.stringify(makeSeal(account,date)),{mode:0o600,flag:'wx',flush:true})
 const {commitments,requestId}=JSON.parse(readFileSync(path,'utf8'))
 const body={commitments},digest=hash(body)
 const reply=await send({owner,bot,kind:'seal',key:date,id:requestId,requestId,digest,body})
 if(!reply.accepted||reply.requestId!==requestId||reply.digest!==digest)throw Error('开盘留证未确认')
}
export function reveal(dir,id,date,t){
 if(!(t.shares>0)||!t.quote?.quote_time)return
 const path=pathFor(dir,id,date)
 if(!existsSync(path))return
 const nonce=JSON.parse(readFileSync(path,'utf8')).nonces[hash(fields(t))]
 if(!nonce)return
 return {nonce,signal:t.signal,budget:t.budget??null,quoteTime:t.quote.quote_time}
}
export async function receiptOrders(pool,account,date,complete=false){
 const {rows}=await pool.query(`select e.evidence,e.event_id,e.received_at,s.commitments,s.received_at as sealed
  from executions e left join opening_seals s on s.account_id=e.account_id and s.day=$2::text::date
  where e.account_id=$1 and e.evidence->>'date'=$2::text order by (e.evidence->>'index')::int`,[account,date])
 const used=new Set(),start=Date.parse(date+'T09:30:00+08:00')
 const orders=rows.map(({evidence:{trade,proof},event_id,received_at,commitments,sealed})=>{
  const lag=+received_at-Date.parse(trade.at)
  if(!proof||!commitments||+sealed>=start||+sealed<start-120000||lag<0||lag>120000)throw Error('缺少盘前留证或成交超时')
  const digest=commitment(date,{...trade,signal:proof.signal,budget:proof.budget},proof.nonce)
  if(used.has(digest)||!commitments.includes(digest))throw Error('委托摘要不符或重复')
  used.add(digest)
  return {code:trade.code,side:trade.side,ruleVersion:trade.ruleVersion,at:trade.at,signal:proof.signal,budget:proof.budget,quoteTime:proof.quoteTime,receipt:event_id}
 })
 if(complete){
  const {rows:[seal]}=await pool.query('select commitments,received_at from opening_seals where account_id=$1 and day=$2',[account,date])
  if(!seal||!(+seal.received_at>=start-120000&&+seal.received_at<start)||
     !coversPlan(date,seal.commitments,[...used]))throw Error('盘前整批委托无法完整核验')
 }
 return orders
}

// The trusted replay supplies only executable orders, in matching order.
// A commitment authenticates timing, not selection or completeness.
export function comparePlan(sealed,expected,binding){
 if(!Array.isArray(expected)||expected.length!==sealed.length)throw Error('缺少独立复算清单或成交笔数不符')
 for(const [i,order] of sealed.entries()){
  const plan=expected[i]
  // Initial native orders omit the per-order version until the first transition.
  // Verify the original commitment first. Only the signed session can fill this gap.
  const active=binding?.releaseDigest&&binding.rules?.length===1?binding.rules[0]:undefined
  const actual=fields({...order,ruleVersion:order.ruleVersion??active})
  if(!plan||!plan.ruleVersion||(active&&plan.side==='买入'&&plan.ruleVersion!==active)||
    fields(plan).some((v,k)=>v!==actual[k]))
   throw Error('盘前委托与独立策略复算不符')
 }
 return sealed
}
