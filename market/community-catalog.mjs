import {signedRule} from './release-rules.mjs'
import {signalKey,usesOpening} from './eligibility.mjs'
import {digest} from './repository.mjs'

// Keep authors with identical strategy names separate. Only public, consented
// releases with pending settlements can enter the operator's scan queue.
// A sale may close the last shares today. Trace yesterday's positions to
// their original settlement dates, not today's end-of-day positions.
const required=single=>`with pending as (
 select a.id as account_id,b.id as bot_id,s.day from settlements s
 join accounts a on a.id=s.account_id join bots b on b.id=a.bot_id
 join users u on u.id=b.owner_id
 where ${single?'b.id=(select bot_id from releases where id=$1) and ':''}not s.verified and u.handle<>'chives' and not u.disabled and b.ledger_device is not null
), dates as (
 select bot_id,day from pending
 union
 select p.bot_id,entry.day from pending p
 cross join lateral (select evidence from settlements where account_id=p.account_id and day<p.day
  order by day desc limit 1) prev
 cross join lateral jsonb_array_elements(prev.evidence->'positions') position
 join settlements entry on entry.account_id=p.account_id and entry.day::text=position->>'bought' and entry.day<p.day
), needed as (
 select distinct active.id from dates d
 cross join lateral (
  select rr.id from releases rr where rr.bot_id=d.bot_id
  and rr.published_at<=(d.day+time '09:28') at time zone 'Asia/Shanghai'
  and (rr.withdrawn_at is null or rr.withdrawn_at>(d.day+time '09:28') at time zone 'Asia/Shanghai')
  order by rr.published_at desc,rr.id desc limit 1
 ) active
 union
 -- A clone's grant follows its installed release, independent of the
 -- publisher's own account. Never export the sample or its owner.
 select c.release_id from clone_consents g
 join clones c using(request_id)
 join devices d on d.id=g.device_id and d.owner_id=c.owner_id and d.revoked_at is null
 join users member on member.id=c.owner_id and not member.disabled
 join accounts a on a.sample_grant=g.grant_id
 join releases original on original.id=c.release_id
 join bots owner_bot on owner_bot.id=original.bot_id and owner_bot.owner_id<>c.owner_id
 join users publisher on publisher.id=owner_bot.owner_id and not publisher.disabled
 where ${single?'c.release_id=$1 and ':''}c.installed_at<=g.granted_at
 and exists(select 1 from settlements s where s.account_id=a.id and not s.verified)
 and (publisher.handle<>'chives' or exists(
  select 1 from releases newer where newer.bot_id=original.bot_id and newer.withdrawn_at is null
  and (newer.published_at,newer.id)>(original.published_at,original.id)))
) `
const eligible=`from needed n join releases r on r.id=n.id join bots b on b.id=r.bot_id
 join users u on u.id=b.owner_id join versions v on v.bot_id=b.id and v.digest=r.digest
 where r.withdrawn_at is null`
export async function communityCatalog(pool,key,id){
 if(id==='queue'){
  const {rows}=await pool.query(required(false)+'select r.id '+eligible+' order by r.published_at,r.id')
  return rows.map(r=>r.id)
 }
 const {rows:[row]}=await pool.query(required(true)+`select r.*,v.payload,b.slug,u.handle,
  (select max(day)::text from benchmark_archive where day<(r.published_at at time zone 'Asia/Shanghai')::date) as prior
  ${eligible} and r.id=$1`,[id])
 if(!row)throw Error('无公开授权的待核验版本')
 signedRule(row,key)
 const s=row.payload.strategy
 if(row.payload.format!==2||!(s.mechanical||s.composite||s.nativeParameters))throw Error('发行包缺少独立策略')
 const keys=[signalKey(s)]
 return {keys,opening:usesOpening(s)?keys:[],generation:digest(keys),specs:[s],prior:row.prior}
}
