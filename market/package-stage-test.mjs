import {validatePackage} from './validate-package.mjs'
import {repository,digest} from './repository.mjs'
import {userInfo} from 'node:os'
import assert from 'node:assert/strict'
import pg from 'pg'
const user=userInfo().username
assert.equal(user,'chives-hub-stage')
const db=new pg.Client({host:'/var/lib/'+user,user,database:'postgres'})
await db.connect()
try{
 await db.query('BEGIN READ ONLY')
 const {rows}=await db.query('select v.payload,v.digest from versions v join bots b on v.bot_id=b.id join users u on b.owner_id=u.id where u.official')
 assert(new Set(rows.map(x=>x.payload.id)).size>=20)
 for(const {payload:p,digest:hash} of rows){
  validatePackage(p)
  assert.equal(digest(p),hash)
  for(const bad of [{...p,guide:''},{...p,extra:true},{...p,strategy:{botId:p.id,name:p.name}}])
   assert.throws(()=>validatePackage(bad),/策略包/)
 }
 // Replay approval up to validation. Any unexpected write fails the test.
 const original=rows[0].payload
 const bad={...original,guide:''}
 const pool={connect:async()=>({release(){},async query(sql){
  if(['BEGIN','ROLLBACK'].includes(sql)||sql.startsWith('select u.id'))return {}
  if(sql.includes('from release_reviews rr'))return {rows:[{payload:bad,owner_id:'author'}]}
  if(sql.startsWith('update release_reviews'))return {}
  if(sql.startsWith('select * from users'))return {rows:[{publish_allowed:true}]}
  if(sql.startsWith('insert into bots'))return {rows:[{id:'test'}]}
  if(sql.startsWith('select digest,payload'))return {rows:[{payload:bad,digest:digest(bad)}]}
  throw Error('unexpected SQL')
 }})}
 await assert.rejects(repository(pool,null,validatePackage).approve('reviewer','test',digest(bad)),/策略包/)
 console.log('official versions',rows.length,'invalid rejected',rows.length*3)
}finally{await db.end()}
