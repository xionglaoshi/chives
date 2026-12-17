import pg from 'pg'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {userInfo} from 'node:os'
import {repository,archive} from './repository.mjs'
import assert from 'node:assert/strict'
const user='chives-hub-stage',host='/var/lib/'+user
assert.equal(userInfo().username,user)
const pool=new pg.Pool({host,user,database:'postgres'})
try{
 const market=repository(pool,readFileSync(host+'/signing.pem'))
 const uid=async(handle,official)=> (await pool.query('insert into users(subject,handle,official) values($1,$2,$3) on conflict(subject) do update set subject=excluded.subject returning id',['staging-fixture-'+handle,handle,official])).rows[0].id
 const owner=await uid('chives',true),buyer=await uid('trialuser',false)
 const data=JSON.parse(readFileSync(0,'utf8'))
 for(const pkg of data)await market.put(owner,pkg,null,true)
 assert((await market.put(buyer,data[0],null,true)).pending)
 await market.put(buyer,data[0],null)
 await assert.rejects(market.put(buyer,{...data[0],release:'9.9.9'},null))
 const rows=await market.list()
 assert.equal(rows.length,20)
 const results=[]
 for(const row of rows){
  const request={requestId:randomUUID(),offerId:row.offerId,pricingVersion:row.pricingVersion}
  const clone=await market.acquire(buyer,request)
  assert.deepEqual(await market.acquire(buyer,request),clone)
  assert(archive(clone).length>200)
  results.push({request,...clone})
 }
 process.stdout.write(JSON.stringify({results,key:readFileSync(host+'/verify.pem','utf8')}))
}finally{await pool.end()}
