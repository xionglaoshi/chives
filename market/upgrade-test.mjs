// Run only in the isolated candidate environment. Never use the stage signing key.
import pg from 'pg'
import {userInfo} from 'node:os'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {repository} from './repository.mjs'
const user='chives-hub-stage',host='/var/lib/'+user
assert.equal(userInfo().username,user)
const admin=new pg.Client({host,user,database:'postgres'})
const database='upgrade_'+randomUUID().replaceAll('-','')
const pairs=JSON.parse(readFileSync(0,'utf8'))
assert.equal(pairs.length,20)
await admin.connect()
await admin.query('create database '+database)
const pool=new pg.Pool({host,user,database,max:1})
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 const {privateKey,publicKey}=generateKeyPairSync('ed25519')
 const market=repository(pool,privateKey)
 const {rows:[buyer,owner]}=await pool.query("insert into users(subject,handle,official) values('trial','trialuser',false),('official','chives',true) returning *")
 const results=[]
 for(const [base,next] of pairs){
  const first=await market.put(owner.id,base,null,true)
  const last=await market.put(owner.id,next,first.hash,true)
  assert.notEqual(first.id,last.id)
  const acquire=offerId=>market.acquire(buyer.id,{requestId:randomUUID(),offerId,pricingVersion:'free-v1'})
  results.push([await acquire(first.id),await acquire(last.id)])
 }
 assert.equal((await market.list()).length,20)
 process.stdout.write(JSON.stringify({results,key:publicKey.export({type:'spki',format:'pem'})}))
}finally{
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
