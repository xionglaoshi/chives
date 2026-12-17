import {z} from 'zod'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {audit,redactSkipped} from './ledger.mjs'
const input=z.strictObject({sample:z.uuid().optional(),id:z.string(),owner:z.string(),bot:z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
 kind:z.enum(['version','settlement','execution','seal','optimization','usage']),requestId:z.uuid(),key:z.iso.date(),digest:z.hash('sha256'),body:z.record(z.string(),z.unknown())})
const outcome=z.strictObject({annualized:z.number().min(-1),cumulativeReturn:z.number().min(-1),
 maximumDrawdown:z.number().min(0).max(1),completedSales:z.int().nonnegative(),winRate:z.number().min(0).max(1).nullable()
}).refine(x=>x.completedSales===0?x.winRate===null:x.winRate!==null&&Math.abs(x.winRate*x.completedSales-Math.round(x.winRate*x.completedSales))<1e-6)
const study=z.strictObject({id:z.uuid(),receipt:z.hash('sha256'),strategy:z.hash('sha256'),effectiveDay:z.iso.date(),
 from:z.iso.date(),through:z.iso.date(),sessions:z.int().min(2),before:outcome,after:outcome})
 .refine(x=>x.from<x.through&&x.through<=x.effectiveDay&&x.sessions<=(Date.parse(x.through)-Date.parse(x.from))/86400000+1
  &&[x.before,x.after].every(r=>Math.abs((1+r.cumulativeReturn)**(252/x.sessions)-1-r.annualized)<1e-6))
const position=z.strictObject({code:z.string(),shares:z.int().positive(),cost:z.number(),close:z.number(),bought:z.string(),ruleVersion:z.string().optional()})
const trade=z.strictObject({code:z.string(),side:z.string(),shares:z.int(),price:z.number().nullable(),fee:z.int(),at:z.string(),status:z.string(),ruleVersion:z.string().optional()})
const action=z.strictObject({id:z.string(),code:z.string(),stage:z.string(),amount:z.int(),shares:z.int()})
const day=z.strictObject({date:z.iso.date(),cash:z.int(),assets:z.int().nullable(),due:z.int(),benchmark:z.number().optional(),version:z.string().optional(),
 incomplete:z.boolean(),positions:z.array(position),trades:z.array(trade),actions:z.array(action)})
function sameSettlement({nav,exposure,dividends,rebalance,verifiedBenchmark,prelaunch,verifiedNav,verifiedRelease,...original},record){
 original.trades=original.trades.map(redactSkipped)
 return isDeepStrictEqual(original,record)
}
export async function receive(pool,market,actor,raw){
 const item=input.parse(raw)
 if(actor.handle!==item.owner||createHash('sha256').update(JSON.stringify(item.body)).digest('hex')!==item.digest)throw Error('身份或摘要不符')
 const db=await pool.connect()
 try{
  await db.query('begin')
  await db.query('select pg_advisory_xact_lock(hashtext($1))',[actor.id+item.bot])
  if(item.sample){
   if(!['execution','settlement','seal'].includes(item.kind))throw Error('样本仅接收模拟账本')
   const access=await db.query(`select g.grant_id from clone_consents g join clones c using(request_id)
    join releases r on r.id=c.release_id join devices d on d.id=g.device_id
    where g.grant_id=$1 and c.owner_id=$2 and g.device_id=$3 and d.revoked_at is null
    and d.expires_at>now() and r.withdrawn_at is null for update of g`,[item.sample,actor.id,actor.device])
   if(!access.rowCount)throw Error('样本未授权')
  }else if(item.kind!=='version'){
   const access=await db.query('select id from bots where owner_id=$1 and slug=$2 and ledger_device=$3 for update',
    [actor.id,item.bot,actor.device])
   if(!access.rowCount)throw Error('本设备未获账本授权')
  }
  async function ledger(){
   if(item.sample){
    const {rows:[account]}=await db.query(`insert into accounts(sample_grant,sample_slug)
     values($1,$2) on conflict(sample_grant) do update set sample_slug=excluded.sample_slug
     where accounts.sample_slug=excluded.sample_slug returning id`,[item.sample,item.bot])
    if(!account)throw Error('样本账户不匹配')
    return account
   }
   const {rows:[acct]}=await db.query(`insert into accounts(bot_id)
    select id from bots where owner_id=$1 and slug=$2 on conflict(bot_id) do update set bot_id=excluded.bot_id returning id`,[actor.id,item.bot])
   return acct
  }
  const scope=createHash('sha256').update(JSON.stringify([actor.device,item.bot,item.kind,item.key,...(item.sample?[item.sample]:[])])).digest('hex')
  const prior=await db.query('select * from receipts where owner_id=$1 and request_id=$2',[actor.id,item.requestId])
  if(prior.rowCount){
   if(prior.rows[0].scope_hash!==scope)throw Error('同步请求与原回执不符')
   if(prior.rows[0].digest!==item.digest){
    if(item.sample||item.kind!=='settlement')throw Error('同步请求与原回执不符')
    const previous=await db.query(`select s.evidence from settlements s join accounts a on a.id=s.account_id
     join bots b on b.id=a.bot_id where b.owner_id=$1 and b.slug=$2 and s.day=$3`,[actor.id,item.bot,item.key])
    if(!previous.rowCount||!sameSettlement(previous.rows[0].evidence,day.parse(item.body)))throw Error('同步请求与原回执不符')
    prior.rows[0].response.digest=item.digest
   }
   await db.query('commit')
   return prior.rows[0].response
  }
  const result={accepted:true,digest:item.digest,requestId:item.requestId}
  if(item.kind==='version'){
   if(item.bot!==item.body.pkg.id||actor.handle==='chives')throw Error()
   const version=await market.store(db,actor.id,item.body.pkg,item.body.base)
   result.head=version.hash
   if(version.pending)result.review=version
  }else if(item.kind==='usage'){
   const n=z.int().nonnegative()
   const {grant,...report}=z.strictObject({grant:z.uuid(),from:z.iso.date(),through:z.iso.date(),calls:n,measured:n,tokens:n.nullable(),quotes:n,scans:n}).parse(item.body)
   if(report.through!==item.key||Date.parse(report.through)-Date.parse(report.from)!==29*86400000||
    report.through>=new Date(Date.now()+28800000).toISOString().slice(0,10)||
    report.measured>report.calls||(report.measured===0)!==(report.tokens===null))throw Error('用量区间或覆盖率不符')
   const updated=await db.query(`insert into usage_reports(bot_id,through_day,summary)
    select id,$3,$4 from bots where owner_id=$1 and slug=$2 and share_usage and usage_grant=$5
    on conflict(bot_id) do update set through_day=excluded.through_day,summary=excluded.summary
    where usage_reports.through_day<=excluded.through_day returning bot_id`,[actor.id,item.bot,item.key,report,grant])
   if(!updated.rowCount)throw Error('未授权或过期用量')
  }else if(item.kind==='optimization'){
   const verified=study.parse(item.body)
   if(verified.effectiveDay!==item.key)throw Error('生效日期不符')
   const stored=await db.query(`insert into optimizations(bot_id,proposal_id,result)
    select id,$3,$4 from bots where owner_id=$1 and slug=$2
    on conflict(bot_id,proposal_id) do update set result=optimizations.result
    where optimizations.result=excluded.result returning proposal_id`,[actor.id,item.bot,verified.id,verified])
   if(!stored.rowCount)throw Error('优化回执不可覆盖')
  }else if(item.kind==='seal'){
   const {commitments}=z.strictObject({commitments:z.array(z.hash('sha256')).length(64)}).parse(item.body)
   if(new Set(commitments).size!==64)throw Error('重复摘要')
   const acct=await ledger()
   const saved=await db.query(`insert into opening_seals(account_id,day,device_id,commitments,received_at)
    select $1,$2::date,$3,$4,stamp from (select clock_timestamp() as stamp) t
    where (stamp at time zone 'Asia/Shanghai') >= $2::date+time '09:28'
      and (stamp at time zone 'Asia/Shanghai') < $2::date+time '09:30'
    on conflict do nothing returning received_at`,[acct.id,item.key,actor.device,JSON.stringify(commitments)])
   if(!saved.rowCount)throw Error('盘前留证已锁定或超时')
   result.receivedAt=saved.rows[0].received_at.toISOString()
  }else if(item.kind==='execution'){
   const row=z.strictObject({date:z.iso.date(),index:z.int().min(0).max(9999),
    proof:z.strictObject({nonce:z.hash('sha256'),signal:z.iso.date(),budget:z.number().positive().nullable(),
     quoteTime:z.iso.datetime({offset:true})}).optional(),trade:trade.extend({
    at:z.iso.datetime({offset:true}),shares:z.int().positive(),price:z.number().positive(),fee:z.int().nonnegative(),
    side:z.enum(['买入','卖出']),code:z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/),
   })}).parse(item.body)
   if(row.date!==item.key||new Date(Date.parse(row.trade.at)+28800000).toISOString().slice(0,10)!==row.date)throw Error('成交日期不符')
   const acct=await ledger()
   if(row.proof){
    const other=await db.query('select 1 from opening_seals where account_id=$1 and day=$2 and device_id<>$3',[acct.id,row.date,actor.device])
    if(other.rowCount)throw Error('委托与成交设备不符')
   }
   const conflict=await db.query(`select 1 from settlements where account_id=$1 and day=$2
    and (evidence->'trades'->$3::int) is distinct from $4::jsonb`,[acct.id,row.date,row.index,row.trade])
   if(conflict.rowCount)throw Error('成交与已结算明细冲突')
   const saved=await db.query(`insert into executions(account_id,event_id,evidence,received_at)
    values($1,md5($2)::uuid,$3,clock_timestamp())
    on conflict(account_id,event_id) do update set evidence=executions.evidence
    where executions.evidence=excluded.evidence returning received_at`,[acct.id,row.date+'#'+row.index,row])
   if(!saved.rowCount)throw Error('同序号成交已留证，不可修改')
   result.receivedAt=saved.rows[0].received_at.toISOString()
  }else{
   const record=day.parse(item.body)
   record.trades=record.trades.map(redactSkipped)
   if(record.date!==item.key)throw Error()
   const acct=await ledger()
   const prev=await db.query('select evidence,digest,day::text from settlements where account_id=$1 order by day',[acct.id])
   const old=prev.rows.find(x=>x.day===record.date)
   if(old&&old.digest!==item.digest&&!sameSettlement(old.evidence,record))throw Error('结算冲突')
   if(!old){
    const conflict=await db.query(`select 1 from executions where account_id=$1 and evidence->>'date'=$2
     and ($3::jsonb->((evidence->>'index')::int)) is distinct from (evidence->'trade') limit 1`,
     [acct.id,record.date,JSON.stringify(record.trades)])
    if(conflict.rowCount)throw Error('结算遗漏或篡改已留证成交')
    const checked=audit([...prev.rows.map(x=>x.evidence),record]).at(-1)
    await db.query('insert into settlements(account_id,day,digest,evidence) values($1,$2,$3,$4)',[acct.id,record.date,item.digest,checked])
   }
  }
  await db.query('insert into receipts(owner_id,request_id,digest,response,scope_hash) values($1,$2,$3,$4,$5)',[actor.id,item.requestId,item.digest,result,scope])
  await db.query('commit')
  return result
 }catch(e){await db.query('rollback');throw e}finally{db.release()}
}
