import {communityCatalog} from './community-catalog.mjs'
// Executed only by the operator under the environment's service identity.
import {createPublicKey} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {userInfo} from 'node:os'
import pg from 'pg'
import {signedRule} from './release-rules.mjs'
import {signalKey,usesOpening} from './eligibility.mjs'
import {digest} from './repository.mjs'
const user=userInfo().username
if(!/^chives-hub-(stage|prod)$/.test(user))throw Error('仅限归档服务')
const host='/var/lib/'+user
const key=createPublicKey(readFileSync(host+'/signing.pem'))
const pool=new pg.Pool({host,user,database:'postgres',max:1})
try{
 if(process.argv[2])console.log(JSON.stringify(await communityCatalog(pool,key,process.argv[2])))
 else{
 const {rows}=await pool.query(`select distinct on (b.id) r.*,v.payload,b.slug,u.handle
  from releases r join versions v using(bot_id,digest) join bots b on b.id=r.bot_id
  join users u on u.id=b.owner_id where u.handle='chives' and not u.disabled and r.withdrawn_at is null
  order by b.id,r.published_at desc,r.id desc`)
 const specs=rows.map(row=>{
  signedRule(row,key)
  if(row.payload.format!==2||!row.payload.strategy.nativeParameters)throw Error('官方执行参数不完整')
  return row.payload.strategy
 }).sort((a,b)=>a.id.localeCompare(b.id,'en'))
 const keys=specs.map(signalKey)
 const wave=specs.find(s=>s.executor==='zhushenglang')
 if(!wave||new Set(keys).size!==keys.length||new Set(specs.map(s=>s.id)).size!==keys.length)throw Error('官方归档目录不完整')
 console.log(JSON.stringify({keys,wave:signalKey(wave),opening:specs.filter(usesOpening).map(signalKey),generation:digest(keys),specs}))
 }
}finally{await pool.end()}
