import {randomBytes,createHash} from 'node:crypto'
import {z} from 'zod'
const request=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('preview'),owner:z.string()}),
 z.strictObject({action:z.literal('close'),owner:z.string(),confirmation:z.string(),challenge:z.string().length(43)})
])
export async function closeAccount(pool,actor,raw){
 const input=request.parse(raw)
 const db=await pool.connect()
 try{
  await db.query('begin')
  const {rows:[user]}=await db.query(`select id,profile_revision from users where id=$1 and handle=$2
   and not disabled and not official and closed_at is null for update`,[actor.id,input.owner])
  if(!user)throw Error('账号不可注销')
  const {rows:[device]}=await db.query(`select closure_hash,closure_until>now() valid from devices where id=$1
   and owner_id=$2 and revoked_at is null and expires_at>now() and registered_at>=now()-interval '10 minutes' for update`,
   [actor.device,user.id])
  if(!device)throw Error('请重新登录')
  const ids=[user.id]
  const {rows:bots}=await db.query('select id from bots where owner_id=$1 order by id for update',ids)
  const {rows:[counts]}=await db.query(`select
   (select count(*)::int from versions v join bots b on b.id=v.bot_id where b.owner_id=$1) versions,
   (select count(*)::int from releases r join bots b on b.id=r.bot_id where b.owner_id=$1 and withdrawn_at is null) releases,
   (select count(*)::int from settlements s join accounts a on a.id=s.account_id join bots b on b.id=a.bot_id where b.owner_id=$1) days`,ids)
  const challenge=input.action==='preview'?randomBytes(32).toString('base64url'):input.challenge
  const hash=createHash('sha256').update(JSON.stringify([user,actor.device,bots,counts,challenge])).digest('hex')
  if(input.action==='preview'){
   await db.query("update devices set closure_hash=$1,closure_until=now()+interval '3 minutes' where id=$2",[hash,actor.device])
   await db.query('commit')
   return {...counts,bots:bots.length,challenge}
  }
  if(input.confirmation!=='注销 '+input.owner||!device.valid||hash!==device.closure_hash)throw Error('请重新确认注销范围')
  await purgeAccount(db,user.id)
  await db.query('commit')
  return {closed:true}
 }catch(e){await db.query('rollback');throw e}finally{db.release()}
}

// Caller must own the transaction and have verified the account identity.
export async function purgeAccount(db,id,closedAt=null){
  const ids=[id]
  const account=await db.query('select id from users where id=$1 and not official for update',ids)
  if(account.rowCount!==1)throw Error('不能清理此账号')
  const owned='select id from bots where owner_id=$1'
  for(const table of ['settlements','executions'])
   await db.query('delete from '+table+' where account_id in (select id from accounts where bot_id in ('+owned+'))',ids)
  for(const table of ['accounts','rankings','usage_reports','optimizations','release_reviews'])
   await db.query('delete from '+table+' where bot_id in ('+owned+')',ids)
  // Preserve other users’ installation references without keeping any downloadable content.
  await db.query('delete from clones where owner_id=$1',ids)
  await db.query('delete from receipts where owner_id=$1',ids)
  await db.query(`update releases set withdrawn_at=coalesce(withdrawn_at,now()),summary='{}',signature=''
   where bot_id in (${owned})`,ids)
  await db.query(`delete from versions v where bot_id in (${owned}) and not exists
   (select 1 from releases r where r.bot_id=v.bot_id and r.digest=v.digest)`,ids)
  await db.query(`update versions set payload='{}',parent_digest=null where bot_id in (${owned})`,ids)
  await db.query(`delete from bots b where owner_id=$1 and not exists(select 1 from releases r where r.bot_id=b.id)`,ids)
  await db.query(`update bots set ledger_device=null,auto_publish=false,share_usage=false,usage_grant=null where owner_id=$1`,ids)
  await db.query('delete from devices where owner_id=$1',ids)
  await db.query(`update users set subject='closed:'||id::text,disabled=true,publish_allowed=false,
   nickname='',closed_at=coalesce($2::timestamptz,now()) where id=$1`,[id,closedAt])
}
