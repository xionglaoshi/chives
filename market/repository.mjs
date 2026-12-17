import {sign,createHash} from 'node:crypto'
import {zipSync,strToU8} from 'fflate'
const normalize=x=>Array.isArray(x)?x.map(normalize):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,normalize(x[k])])):x
export const digest=x=>createHash('sha256').update(JSON.stringify(normalize(x))).digest('hex')
const rights={use:true,modify:true,republish:false}
export function repository(pool,privateKey,validate){
 async function atomic(task){
  const db=await pool.connect()
  try{await db.query('BEGIN');const value=await task(db);await db.query('COMMIT');return value}
  catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}
 }
 function put(user,pkg,base,issue=false,auto=false){
  return atomic(db=>store(db,user,pkg,base,issue,auto))
 }
 async function store(db,user,pkg,base,issue=false,auto=false){
  if(!/^[a-z][a-z0-9_]{1,31}$/.test(pkg.id)||pkg.format!==2||pkg.id!==pkg.strategy.botId||pkg.name!==pkg.strategy.name)throw Error('invalid package')
  if(!/^\d+\.\d+\.\d+$/.test(pkg.release))throw Error('版本格式无效')
   const {rows:[owner]}=await db.query('select * from users where id=$1 and not disabled for update',[user])
   if(!owner||(issue&&!owner.publish_allowed))throw Error('发行未获授权')
   const {rows:[bot]}=await db.query('insert into bots(owner_id,slug) values($1,$2) on conflict(owner_id,slug) do update set slug=excluded.slug returning id,auto_publish',[user,pkg.id])
   const {rows:[head]}=await db.query('select digest,payload from versions where bot_id=$1 order by created_at desc limit 1',[bot.id])
   // Local tuning can preserve the original release string. Resolve it under the owner's lock.
   if(head&&!owner.official){
    const prior=head.payload.release
    if(digest({...pkg,release:prior})===head.digest)pkg=head.payload
    else {
     const parts=prior.split('.').map(BigInt)
     const next=pkg.release.split('.').map(BigInt)
     const diff=next.findIndex((n,i)=>n!==parts[i])
     if(diff<0||next[diff]<parts[diff]){
      parts[2]+=1n
      pkg={...pkg,release:parts.join('.')}
     }
    }
   }
   if(validate)validate(pkg)
   const hash=digest(pkg)
   if(head?.digest!==hash){
    if((head?.digest??null)!==base)throw Error('版本冲突')
    await db.query('insert into versions(bot_id,digest,parent_digest,payload,created_at) values($1,$2,$3,$4,clock_timestamp())',[bot.id,hash,base,pkg])
   }
   if(!owner.official){
    if(!issue&&(!bot.auto_publish||!owner.publish_allowed))return {hash}
    if(!issue&&head?.digest===hash)return {hash}
    const {rows:[review]}=await db.query(`insert into release_reviews(bot_id,digest,auto_publish)
     values($1,$2,$3) on conflict(bot_id,digest) do update set auto_publish=excluded.auto_publish returning approved_at`,
     [bot.id,hash,issue?auto:bot.auto_publish])
    if(!review.approved_at)return {hash,botId:bot.id,version:pkg.release,pending:true}
   }else if(!issue)return {hash}
   const source={id:pkg.id,publisherId:owner.handle,release:pkg.release,digest:hash}
   const {rows:[old]}=await db.query('select id,digest from releases where bot_id=$1 and version=$2',[bot.id,pkg.release])
   if(old){if(old.digest!==hash)throw Error('发行版本不可覆盖');return {hash,id:old.id}}
   const {rows:[{id}]}=await db.query('select gen_random_uuid() id')
   const s=[pkg.id,owner.handle,pkg.release,hash]
   const signature=sign(null,Buffer.from(JSON.stringify(['chives-fund-release-v1',bot.id,id,s,s])),privateKey).toString('base64')
   const summary={workId:bot.id,releaseId:id,offerId:id,pricingVersion:'free-v1',source,origin:source,
    name:pkg.name,summary:pkg.introduction.slice(0,100),amount:0,currency:'leekcoin',creatorBps:0,rights,expires:'2099-01-01T00:00:00Z'}
   await db.query('insert into releases(id,bot_id,digest,version,summary,signature) values($1,$2,$3,$4,$5,$6)',[id,bot.id,hash,pkg.release,summary,signature])
   return {hash,id}
 }
 async function list(q='',offset=0){
  const result=await pool.query(`select summary from (select distinct on(bot_id) bot_id,summary from releases r join bots b on b.id=r.bot_id join users u on u.id=b.owner_id
    where withdrawn_at is null and not u.disabled order by bot_id,published_at desc) visible
    where strpos(lower(summary::text),lower($1))>0 order by bot_id limit 100 offset $2`,[q,offset])
  return result.rows.map(x=>x.summary)
 }
 async function acquire(user,{requestId,offerId,pricingVersion}){
  return atomic(async db=>{
   const {rows:[row]}=await db.query(`select r.summary,r.signature,v.payload,u.handle from releases r join versions v using(bot_id,digest)
    join bots b on b.id=r.bot_id join users publisher on publisher.id=b.owner_id and not publisher.disabled
    join users u on u.id=$1 and not u.disabled where r.id=$2 and r.withdrawn_at is null for share`,[user,offerId])
   if(!row||pricingVersion!==row.summary.pricingVersion)throw Error('发行已失效')
   const r=await db.query(`insert into clones(request_id,owner_id,release_id) values($1,$2,$3)
   on conflict(request_id) do update set request_id=excluded.request_id where clones.owner_id=excluded.owner_id and clones.release_id=excluded.release_id`,[requestId,user,offerId])
   if(!r.rowCount)throw Error('重复请求冲突')
   const {workId,releaseId,source,origin}=row.summary
   return {approval:{orderId:requestId,entitlementId:requestId,requestId,ownerId:row.handle,workId,releaseId,offerId,pricingVersion,source,
     rights,amount:0,creatorAmount:0,platformAmount:0},release:{workId,releaseId,source,origin,package:row.payload,signature:row.signature}}
  })
 }
 async function installed(user,id){
  const result=await pool.query('update clones set installed_at=coalesce(installed_at,now()) where owner_id=$1 and request_id=$2',[user,id])
  return {accepted:result.rowCount===1}
 }
 async function approve(reviewer,botId,hash){
  return atomic(async db=>{
  // Match the owner's write lock order. A cancelled or superseded review cannot be promoted.
  await db.query('select u.id from users u join bots b on u.id=b.owner_id where b.id=$1 for update of u',[botId])
  const {rows:[candidate]}=await db.query(`select b.owner_id,v.payload,rr.auto_publish
    from release_reviews rr join versions v using(bot_id,digest) join bots b on b.id=rr.bot_id
    join users u on u.id=$1 and u.official and not u.disabled
    where rr.bot_id=$2 and rr.digest=$3 and rr.approved_at is null and v.digest=(select digest from versions where bot_id=b.id order by created_at desc limit 1)`,[reviewer,botId,hash])
  if(!candidate||digest(candidate.payload)!==hash)throw Error('审核版本不符')
  await db.query('update release_reviews set approved_at=now(),approved_by=$1 where bot_id=$2 and digest=$3',[reviewer,botId,hash])
  const result=await store(db,candidate.owner_id,candidate.payload,hash,true,candidate.auto_publish)
  await db.query('update bots set auto_publish=$1 where id=$2',[candidate.auto_publish,botId])
  return result
  })
 }
 async function submit(user,botId,hash,auto){
  return atomic(async db=>{
   const {rows:[actor]}=await db.query('select id from users where id=$1 and not disabled and not official for update',[user])
   if(!actor)throw Error('官方发行使用独立流程')
   const {rows:[head]}=await db.query(`select v.digest,v.payload from bots b join versions v on v.bot_id=b.id
    where b.owner_id=$1 and b.id=$2 order by v.created_at desc limit 1`,[user,botId])
   if(!head||head.digest!==hash)throw Error('私有版本已变化')
   const old=await db.query('select id from releases where bot_id=$1 and digest=$2',[botId,hash])
   if(old.rowCount)throw Error('请先同步新版本')
   return store(db,user,head.payload,hash,true,auto)
  })
 }
 async function cancel(user,botId,withdraw=false,expected){
  return atomic(async db=>{
   await db.query('select id from users where id=$1 for update',[user])
   const result=await db.query('update bots set auto_publish=false where id=$1 and owner_id=$2',[botId,user])
   if(!result.rowCount)throw Error('作品不属于该用户')
   await db.query('delete from release_reviews where bot_id=$1 and approved_at is null',[botId])
   if(withdraw){
    const {rows:[current]}=await db.query('select id from releases where bot_id=$1 and withdrawn_at is null order by published_at desc limit 1',[botId])
    if(!current||current.id!==expected)throw Error('发行版本已变化')
    await db.query('update bots set ledger_device=null,share_usage=false,usage_grant=null where id=$1',[botId])
    await db.query('update releases set withdrawn_at=now() where bot_id=$1 and withdrawn_at is null',[botId])
   }
   return {cancelled:true,withdrawn:withdraw}
  })
 }
 async function pending(reviewer,after=null,target=null){
   const [stamp,id]=after?after.split('_'):[null,null]
   const result=await pool.query(`select b.slug,u.handle,r.bot_id,r.digest,r.requested_at,
    (extract(epoch from r.requested_at)*1000000)::bigint::text||'_'||r.bot_id::text as cursor,v.payload->>'release' as version,v.payload as package
    from release_reviews r join bots b on b.id=r.bot_id join users u on b.owner_id=u.id
    join versions v using(bot_id,digest) where r.approved_at is null and not u.disabled
    and exists(select 1 from users where id=$1 and official and not disabled)
    and v.digest=(select digest from versions where bot_id=b.id order by created_at desc limit 1)
    and ($2::bigint is null or ((extract(epoch from r.requested_at)*1000000)::bigint,r.bot_id)>($2,$3::uuid))
    and ($4::uuid is null or b.id=$4)
    order by r.requested_at,r.bot_id limit $5`,[reviewer,stamp,id,target,after===null?100:11])
   return result.rows
 }
 return {put,store,submit,list,acquire,installed,approve,cancel,pending}
}
export function archive(clone){
 return zipSync({'release.json':strToU8(JSON.stringify(clone.release))})
}
