// Run after restore-guard, only against the disposable staging restore.
import assert from 'node:assert/strict'
import {createPublicKey,randomUUID} from 'node:crypto'
import {userInfo} from 'node:os'
import {unzipSync,strFromU8} from 'fflate'
import pg from 'pg'
import {repository,archive} from './repository.mjs'
import {signedRule} from './release-rules.mjs'

const user='chives-hub-stage'
const [, ,database,expected]=process.argv
assert.equal(userInfo().username,user)
assert.match(database??'',/^restore_[0-9]+$/)
const pem=Buffer.from(process.env.CHIVES_RESTORE_PUBLIC_KEY??'','base64').toString()
assert.match(pem,/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/)
const key=createPublicKey(pem)
assert.equal(key.asymmetricKeyType,'ed25519')
const pool=new pg.Pool({user,host:'/var/lib/'+user,database,max:1})
try{
 const db=await pool.query('select current_database() as name')
 assert.equal(db.rows[0].name,database)
 const {rows}=await pool.query(`select r.*,v.payload,b.slug,u.handle,u.official
  from releases r join versions v using(bot_id,digest) join bots b on b.id=r.bot_id
  join users u on u.id=b.owner_id where not u.disabled and r.withdrawn_at is null`)
 const official=new Set(rows.filter(x=>x.official&&x.handle==='chives').map(x=>x.slug))
 assert.equal(official.size,Number(expected))
 assert(official.size>0)
 const handle='restore_'+randomUUID().replaceAll('-','')
 const {rows:[buyer]}=await pool.query('insert into users(subject,handle) values($1,$1) returning id',[handle])
 const catalog=repository(pool)
 for(const row of rows){
  signedRule(row,key)
  const source={id:row.slug,publisherId:row.handle,release:row.version,digest:row.digest}
  const request={requestId:randomUUID(),offerId:row.id,pricingVersion:'free-v1'}
  const result=await catalog.acquire(buyer.id,request)
  assert.deepEqual(await catalog.acquire(buyer.id,request),result)
  const zip=unzipSync(archive(result))
  assert.deepEqual(Object.keys(zip),['release.json'])
  const recovered=JSON.parse(strFromU8(zip['release.json']))
  assert.deepEqual(recovered,{workId:row.bot_id,releaseId:row.id,signature:row.signature,
    source,origin:source,package:row.payload})
  assert.equal(result.approval.ownerId,handle)
  assert.equal(result.approval.amount,0)
  assert.equal(result.approval.rights.use,true)
  assert.equal(result.approval.rights.modify,true)
  assert.equal((await catalog.installed(buyer.id,request.requestId)).accepted,true)
  assert.equal((await catalog.installed(buyer.id,request.requestId)).accepted,true)
 }
 const counts=await pool.query('select count(*)::int as total,count(installed_at)::int as confirmed from clones where owner_id=$1',[buyer.id])
 assert.deepEqual(counts.rows[0],{total:rows.length,confirmed:rows.length})
 assert.throws(()=>signedRule({...rows[0],signature:''},key),/签名/)
 assert.throws(()=>signedRule({...rows[0],payload:{...rows[0].payload,name:'altered-'+randomUUID()}},key),/签名/)
 console.log(JSON.stringify({official:official.size,verified:rows.length,...counts.rows[0],tamperingRejected:true}))
}finally{await pool.end()}
