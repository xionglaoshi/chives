import {z} from 'zod'
const update=z.strictObject({owner:z.string(),revision:z.int().nonnegative(),
 nickname:z.string().trim().normalize('NFKC').max(24).regex(/^[\p{Script=Han}A-Za-z0-9 _-]*$/u)
 .refine(s=>!/官方|管理员|chives/i.test(s.replace(/[ _-]/g,'')))})
export async function profile(pool,actor,body){
 const fields='handle as owner,nickname,profile_revision as revision,official'
 let result
 if(body===undefined){
  result=await pool.query('select '+fields+' from users where id=$1 and not disabled',[actor.id])
 }else{
  const {nickname,owner,revision}=update.parse(body)
  result=await pool.query(`update users set nickname=$1,profile_revision=profile_revision+1
   where id=$2 and handle=$3 and profile_revision=$4 and not disabled and not official returning ${fields}`,
   [nickname,actor.id,owner,revision])
 }
 if(!result.rowCount)throw Error('账号或资料版本已变化')
 return result.rows[0]
}
