// Offline, isolated restores only. The source is read in one read-only snapshot.
import pg from 'pg'
import {userInfo} from 'node:os'
import {pathToFileURL} from 'node:url'
import {purgeAccount} from './closure.mjs'

export async function guard(source,target){
 const name=async db=>(await db.query('select current_database() as db')).rows[0].db
 const dest=await name(target)
 if(!/^restore_[a-z0-9]+$/.test(dest)||dest===await name(source))throw Error('必须使用单独的恢复库')
 await source.query('begin isolation level repeatable read read only')
 try{
  await target.query('begin')
  await target.query('lock table users,devices,bots,releases in access exclusive mode nowait')
  const users=await target.query('select id,handle,subject,official,closed_at from users')
  let purged=0
  for(const u of users.rows){
   const {rows:[live]}=await source.query('select id,handle,subject,official,disabled,publish_allowed,closed_at,nickname,profile_revision from users where id=$1',[u.id])
   if(!live||live.handle!==u.handle||live.official!==u.official||(!live.closed_at&&live.subject!==u.subject))
    throw Error('无法核对恢复账号归属')
   if(live.closed_at){
    if(!u.closed_at){await purgeAccount(target,u.id,live.closed_at);purged++}
   }else{
    await target.query(`update users set disabled=$2,publish_allowed=$3,nickname=$4,profile_revision=$5 where id=$1`,
     [u.id,live.disabled,live.publish_allowed,live.nickname,live.profile_revision])
   }
  }
  const {rowCount:revoked}=await target.query(`update devices set revoked_at=coalesce(revoked_at,now()),
    token_hash=null,closure_hash=null,closure_until=null`)
  await target.query('update bots set auto_publish=false,ledger_device=null,share_usage=false,usage_grant=null')
  await target.query('delete from release_reviews where approved_at is null')
  // A restored work may retain its signed history only if the latest
  // release is the exact current head. Never promote an older version.
  const visible=await source.query(`select bot_id,id,digest,first_value(id) over
   (partition by bot_id order by published_at desc,id desc) as head from releases
   where withdrawn_at is null`)
  const {rowCount:hidden}=await target.query(`with live as (
   select * from jsonb_to_recordset($1::jsonb) as v(bot_id uuid,id uuid,digest text,head uuid)
  ), heads as (
   select distinct on(bot_id) bot_id,id,digest from releases where withdrawn_at is null
   order by bot_id,published_at desc,id desc
  ), allowed as (
   select v.id,v.bot_id,v.digest from live v join heads h on h.bot_id=v.bot_id and h.id=v.head
   join live current_release on current_release.bot_id=h.bot_id and current_release.id=h.id and current_release.digest=h.digest
  )
  update releases r set withdrawn_at=now() where withdrawn_at is null
   and not exists(select 1 from allowed v where v.bot_id=r.bot_id and v.id=r.id and v.digest=r.digest)`,[JSON.stringify(visible.rows)])
  await source.query('commit')
  await target.query('commit')
  return {purged,revoked,hidden,accounts:users.rowCount}
 }catch(e){await source.query('rollback');await target.query('rollback');throw e}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const user=userInfo().username
 if(!['chives-hub-stage','chives-hub-prod'].includes(user))throw Error('独立环境账号必需')
 const config={user,host:'/var/lib/'+user}
 const source=new pg.Client({...config,database:'postgres'})
 const target=new pg.Client({...config,database:process.argv[2]})
 try{
  await source.connect();await target.connect()
  console.log(JSON.stringify(await guard(source,target)))
 }finally{await source.end();await target.end()}
}
