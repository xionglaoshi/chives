import {z} from 'zod'
export async function samples(pool,actor){
 const {rows}=await pool.query(`select c.request_id,r.version,b.slug,u.handle,
  g.grant_id is not null enabled,coalesce(g.device_id=$2,false) as local
  from clones c join releases r on r.id=c.release_id join bots b on b.id=r.bot_id
  join users u on u.id=b.owner_id left join clone_consents g on g.request_id=c.request_id
  where c.owner_id=$1 and c.installed_at is not null and b.owner_id<>c.owner_id
  and (g.grant_id is not null or (not u.disabled and r.withdrawn_at is null))
  order by c.installed_at desc,c.request_id`,[actor.id,actor.device])
 return rows
}
export async function consent(pool,actor,body){
 const {requestId,enabled}=z.strictObject({requestId:z.uuid(),enabled:z.boolean()}).parse(body)
 const result=enabled?await pool.query(`insert into clone_consents(request_id,device_id)
  select c.request_id,d.id from clones c join releases r on r.id=c.release_id
  join bots b on b.id=r.bot_id join users u on u.id=b.owner_id
  join devices d on d.owner_id=c.owner_id and d.id=$3 and d.revoked_at is null and d.expires_at>now()
  where c.owner_id=$1 and c.request_id=$2 and c.installed_at is not null and r.withdrawn_at is null
  and b.owner_id<>c.owner_id and not u.disabled
  on conflict(request_id) do update set device_id=excluded.device_id
  where clone_consents.device_id=excluded.device_id returning grant_id`,[actor.id,requestId,actor.device])
 :await pool.query(`delete from clone_consents g using clones c
  where g.request_id=c.request_id and c.owner_id=$1 and c.request_id=$2`,[actor.id,requestId])
 if(!result.rowCount)throw Error('安装或授权状态已变更')
 return {enabled}
}
// Only the independent verifier may write clone_verified_days. No client-provided ROI.
export async function cohort(pool,release){
 const {rows:[row]}=await pool.query(`with dates as (
  select day from benchmark_archive order by day desc limit 20
 ), eligible as (
  select c.owner_id,g.grant_id,g.granted_at,r.digest
  from clones c join clone_consents g on c.request_id=g.request_id
  join devices d on d.id=g.device_id and d.owner_id=c.owner_id and d.revoked_at is null
  join users u on u.id=c.owner_id and not u.disabled
  join releases r on r.id=c.release_id join bots b on b.id=r.bot_id
  where r.id=$1 and r.withdrawn_at is null and c.owner_id<>b.owner_id and c.installed_at<=g.granted_at
  and g.granted_at<=((select min(day) from dates)+time '09:28') at time zone 'Asia/Shanghai'
 ), daily as (
  select e.owner_id,e.granted_at,v.*,lag(closing_assets) over(partition by v.grant_id order by day) as prior
  from eligible e join clone_verified_days v on v.grant_id=e.grant_id and v.release_digest=e.digest
  join dates using(day)
 ), returns as (
  select owner_id,granted_at,grant_id,(array_agg(closing_assets order by day desc))[1]::numeric/
   (array_agg(opening_assets order by day))[1]-1 as rate from daily
  group by owner_id,granted_at,grant_id having count(*)=20 and bool_and(prior is null or prior=opening_assets)
 ), members as (
  select distinct on(owner_id) owner_id,rate from returns
  order by owner_id,granted_at,grant_id
 ) select count(*)::int as samples,avg(rate)::float8 as average,
 (select min(day)::text from dates) as start,(select max(day)::text from dates) as end
 from members having count(*)>=3`,[release])
 return row??null
}
