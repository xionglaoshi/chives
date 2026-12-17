import {replayOrders} from './matching.mjs'
import {audit} from './ledger.mjs'
import {metrics} from './rank.mjs'
// Reference evidence must come from the independent market-data and timestamp services.
// Never accept it as part of a participant's submission.
function marketWindow(days,sessions){
 const start=sessions.findIndex(s=>!s.prelaunch)
 if(start<0||sessions.slice(start).some(s=>s.prelaunch))throw Error('缺少连续的发行后交易日')
 const base=start?days[start-1].assets:100000000
 if(!(base>0))throw Error('发行前资产无效')
 return {start,base}
}
export function verifySeries(submitted,reference){
 const calendar=reference.sessions
 if(!submitted.length||calendar.length!==submitted.length)throw Error('区间不完整')
 const checked=audit(submitted)
 const {start,base}=marketWindow(checked,calendar)
 const published=[]
 const hits=new Set(),open=new Set(),uncertain=new Set()
 let high=1,drawdown=0,limitsPending=false,hasBuy=false
 for(const [index,d] of checked.entries()){
  const market=calendar[index]
  if(d.date!==market.date||!Number.isFinite(market.benchmark)||!(market.benchmark>0)
    ||(d.benchmark!=null&&(!Number.isFinite(d.benchmark)||Math.abs(d.benchmark-market.benchmark)>.00500001))
    ||!market.rules.includes(d.version))throw Error('基准或版本未核验')
  d.benchmark=market.benchmark
  if(!market.actionsChecked||market.actions.length!==d.actions.length||market.executions.length!==d.trades.filter(t=>t.shares>0).length)throw Error('缺少独立成交或公司行动证据')
  for(const [i,e] of d.actions.entries()){
   const ref=market.actions[i]
   if(['id','code','stage','shares','amount'].some(k=>e[k]!==ref[k]))throw Error('权益不符')
  }
  const events=[]
  for(const [i,t] of d.trades.filter(t=>t.shares>0).entries()){
   const ref=market.executions[i]
   if(!ref.receipt||!ref.matched||['code','side','at','price','shares','fee','status'].some(k=>ref[k]!==t[k]))throw Error('成交不符')
   if(t.shares>0)events.push({time:ref.time,buy:t.side==='买入',code:t.code,remaining:ref.remaining})
  }
  for(const p of d.positions)if(market.closes[p.code]!==p.close)throw Error('估值不符')
  if(index<start)continue
  const nav=d.assets/base
  published.push({...d,nav})
  if(index>=checked.length-5){
   const bought=events.some(e=>e.buy)
   hasBuy||=bought
   if((open.size||bought)&&market.limitsPending)limitsPending=true
   for(const code of market.unresolved??[]){
    if(open.has(code)||events.some(e=>e.buy&&e.code===code))uncertain.add(code)
   }
   events.push(...market.limitHits.map(({code,time})=>({code,time,hit:true})))
   // Require strict ordering: close first, then hits, then new entries at equal times.
   const order=e=>e.hit?1:e.buy?2:0
   events.sort((a,b)=>a.time-b.time||order(a)-order(b))
   for(const e of events){
    if(!Number.isFinite(e.time))throw Error('无时序')
    if(e.hit){if(open.has(e.code))hits.add(e.code)}
    else if(e.buy)open.add(e.code)
    else if(e.remaining===0)open.delete(e.code)
   }
  }
  high=Math.max(high,nav)
  drawdown=Math.max(drawdown,1-nav/high)
 }
 return {...metrics(published,calendar.at(-1).date),history:(published.at(-1).assets-base)/100,drawdown,limits:published.length>=5&&hasBuy&&!limitsPending&&[...uncertain].every(code=>hits.has(code))?hits.size:null}
}
// Only server arrival times count. A late offline replay may be kept but cannot establish timely execution.
export function verifyReceipts(days,receipts){
 const pending=new Map()
 for(const {evidence:e,received_at} of receipts){
  const key=e.date+'#'+e.index
  const delay=+new Date(received_at)-Date.parse(e.trade.at)
  if(!Number.isFinite(delay)||delay<0||delay>120000||pending.has(key))throw Error('成交留证时间异常或重复')
  pending.set(key,e.trade)
 }
 for(const d of days)for(const [i,t] of d.trades.entries()){
  if(!t.shares)continue
  const key=d.date+'#'+i,ref=pending.get(key)
  if(!ref||['code','side','at','price','shares','fee','status','ruleVersion'].some(k=>ref[k]!==t[k]))throw Error('未留证或成交被改写')
  pending.delete(key)
 }
 if(pending.size)throw Error('结算遗漏已留证成交')
}
export async function saveVerified(db,account,reference,engine){
 await db.query('begin')
 try{
  const {rows:[{bot_id,sample_grant}]}=await db.query('select bot_id,sample_grant from accounts where id=$1 for update',[account])
  const {rows}=await db.query('select evidence,verified from settlements where account_id=$1 order by day for update',[account])
  const receipts=await db.query("select evidence,received_at from executions where account_id=$1 and evidence->>'date'<=$2",[account,reference.sessions.at(-1).date])
  verifyReceipts(rows.map(x=>x.evidence),receipts.rows)
  const sessions=replayOrders(reference.sessions,engine)
  if(rows.length!==sessions.length||sessions.some((s,i)=>s.closingCash!==rows[i].evidence.cash))throw Error('独立委托资金不符')
  reference.checkExits?.(sessions)
  const values=verifySeries(rows.map(x=>x.evidence),{sessions})
  const date=reference.sessions.at(-1).date
  const {start,base}=marketWindow(rows.map(x=>x.evidence),sessions)
  const annotations=sessions.map(({date,benchmark,releaseDigest},i)=>({date,benchmark,prelaunch:i<start,
   nav:i<start?null:rows[i].evidence.assets/base,release:releaseDigest??null}))
  if(reference.supplemental){
   if(sample_grant||!Number.isSafeInteger(values.limits)||rows.some(({verified,evidence:e},i)=>
    !verified||e.verifiedNav!==annotations[i].nav||e.verifiedBenchmark!==annotations[i].benchmark||
    e.verifiedRelease!==annotations[i].release||e.prelaunch!==annotations[i].prelaunch))throw Error('补证与已核验记录不符')
   const prior=await db.query('select board,score from rankings where bot_id=$1 and as_of=$2 for update',[bot_id,date])
   if(!prior.rows.some(r=>r.board==='nav')||prior.rows.some(r=>Number(r.score)!==values[r.board]))throw Error('补证与已有榜单冲突')
   await db.query(`insert into rankings(board,as_of,bot_id,score,clones) values('limits',$1,$2,$3,0)
    on conflict do nothing`,[date,bot_id,values.limits])
   await db.query('commit')
   return
  }
  await db.query(`update settlements s set verified=true,
   evidence=s.evidence||jsonb_build_object('verifiedBenchmark',b.benchmark,'prelaunch',b.prelaunch,
    'verifiedNav',b.nav,'verifiedRelease',b.release)
   from jsonb_to_recordset($2::jsonb) as b(date date,benchmark numeric,prelaunch boolean,nav numeric,release text)
   where s.account_id=$1 and s.day=b.date`,[account,JSON.stringify(annotations)])
  if(sample_grant){
   const daily=annotations.map((a,i)=>({...a,opening:i?rows[i-1].evidence.assets:100000000,closing:rows[i].evidence.assets}))
   const saved=await db.query(`insert into clone_verified_days(grant_id,day,release_digest,opening_assets,closing_assets)
    select g.grant_id,x.date,r.digest,x.opening,x.closing from clone_consents g join clones c using(request_id)
    join releases r on r.id=c.release_id cross join jsonb_to_recordset($2::jsonb) x(date date,release text,opening bigint,closing bigint)
    where g.grant_id=$1 and r.digest=x.release and r.withdrawn_at is null
    on conflict(grant_id,day) do update set closing_assets=excluded.closing_assets
    where clone_verified_days.opening_assets=excluded.opening_assets and clone_verified_days.closing_assets=excluded.closing_assets
    and clone_verified_days.release_digest=excluded.release_digest`,[sample_grant,JSON.stringify(daily)])
   if(saved.rowCount!==daily.length)throw Error('样本核验不完整')
   await db.query('commit')
   return
  }
  await db.query('delete from rankings where bot_id=$1 and as_of=$2',[bot_id,date])
  for(const [board,score] of Object.entries(values)){
   if(Number.isFinite(score))await db.query('insert into rankings(board,as_of,bot_id,score,clones) values($1,$2,$3,$4,0)',[board,date,bot_id,score])
  }
  await db.query('commit')
 }catch(e){await db.query('rollback');throw e}
}
