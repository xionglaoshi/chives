// Local operator interface only. No HTTP route or credentials in output.
import pg from 'pg'
import {userInfo} from 'node:os'
import {pathToFileURL} from 'node:url'
import {z} from 'zod'
export async function manage(pool,input){
 const {handle,action,reason}=z.strictObject({
  handle:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  action:z.enum(['status','suspend','resume','freeze','unfreeze']),
  reason:z.string().trim().min(3).max(200).optional()
 }).parse(input)
 const db=await pool.connect()
 try{
  await db.query('begin')
  const {rows:[u]}=await db.query('select id,handle,official,disabled,publish_allowed,closed_at from users where handle=$1 for update',[handle])
  if(!u)throw Error('用户不存在')
  if(action!=='status'){
   if(u.closed_at||u.official||!reason)throw Error('禁止修改官方账号或缺少操作原因')
   const field=['freeze','unfreeze'].includes(action)?'publish_allowed':'disabled'
   const target=action==='unfreeze'||action==='suspend'
   if(u[field]!==target){
    await db.query('update users set '+field+'=$1 where id=$2',[target,u.id])
    u[field]=target
    if(action==='suspend')await db.query('update devices set revoked_at=now() where owner_id=$1 and revoked_at is null',[u.id])
    if(action==='freeze'||action==='suspend'){
     await db.query('update bots set auto_publish=false where owner_id=$1',[u.id])
     await db.query('delete from release_reviews r using bots b where r.bot_id=b.id and b.owner_id=$1 and r.approved_at is null',[u.id])
    }
    await db.query('insert into account_audit(account_id,operation,reason) values($1,$2,$3)',[u.id,action,reason])
   }
  }
  const {rows:events}=await db.query('select operation,reason,actor,recorded_at from account_audit where account_id=$1 order by id desc limit 20',[u.id])
  await db.query('commit')
  return {...u,events}
 }catch(e){await db.query('rollback');throw e}finally{db.release()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const user=userInfo().username
 if(!['chives-hub-stage','chives-hub-prod'].includes(user))throw Error('仅限独立服务账号')
 const [action,handle,reason]=process.argv.slice(2)
 const pool=new pg.Pool({host:'/var/lib/'+user,user,database:'postgres',max:1})
 try{console.log(JSON.stringify(await manage(pool,{action,handle,reason})))}finally{await pool.end()}
}
