// Disposable keys and a fresh database only. No signing.pem or production connection.
import {generateKeyPairSync,randomBytes,randomUUID,createPrivateKey,createPublicKey} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {userInfo} from 'node:os'
import assert from 'node:assert/strict'
import pg from 'pg'
import {repository} from './repository.mjs'
import {signedRule} from './release-rules.mjs'

const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const config={user,host:'/var/lib/'+user}
function unlock(bytes,passphrase,pin){
 const key=createPrivateKey({key:bytes,format:'pem',passphrase})
 if(key.asymmetricKeyType!=='ed25519'||!createPublicKey(key).equals(pin))throw Error('签名公钥不匹配')
 return key
}
if(process.argv[2]==='restore'){
  const {database,old,first,publisher,buyer,password,cipher,publicPem}=JSON.parse(readFileSync(0,'utf8'))
  assert.match(database,/^keydrill_[0-9a-f]{32}$/)
  const pin=createPublicKey(publicPem)
  const other=generateKeyPairSync('ed25519').publicKey
  const backup=Buffer.from(cipher,'base64')
  const restored=unlock(backup,password,pin)
  const pool=new pg.Pool({...config,database,max:1})
  try{
  const market=repository(pool,restored)
  const next=await market.put(publisher.id,{...first,release:'1.0.1'},old.hash,true)
  const {rows}=await pool.query(`select r.*,b.slug,u.handle,v.payload,v.parent_digest from releases r
   join versions v using(bot_id,digest) join bots b on b.id=r.bot_id join users u on u.id=b.owner_id order by version`)
  assert.deepEqual(rows.map(x=>x.id),[old.id,next.id])
  assert.equal(rows[1].parent_digest,old.hash)
  for(const row of rows){
   signedRule(row,pin)
   assert.throws(()=>signedRule(row,other),/签名/)
   const receipt=await market.acquire(buyer.id,{offerId:row.id,pricingVersion:'free-v1',requestId:randomUUID()})
   assert.equal(receipt.release.signature,row.signature)
   assert.deepEqual(receipt.release.package,row.payload)
  }
  }finally{await pool.end();backup.fill(0)}
}else{
const database='keydrill_'+randomUUID().replaceAll('-','')
const admin=new pg.Client({...config,database:'postgres'})
const password=randomBytes(48).toString('base64url')
const encrypted=spawnSync('/usr/bin/openssl',['genpkey','-algorithm','ED25519','-aes-256-cbc','-pass','stdin'],
 {input:password+'\n'})
assert.equal(encrypted.status,0)
const backup=encrypted.stdout
assert(backup.toString().startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----'))
const original=createPrivateKey({key:backup,passphrase:password})
const pin=createPublicKey(original)
const other=generateKeyPairSync('ed25519').publicKey
assert.throws(()=>unlock(backup,randomBytes(32),pin))
assert.throws(()=>unlock(backup.subarray(0,backup.length>>1),password,pin))
assert.throws(()=>unlock(backup,password,other),/公钥不匹配/)
await admin.connect()
try{
 await admin.query('create database '+database)
 const pool=new pg.Pool({...config,database,max:1})
 try{
  await pool.query(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
  const {rows:[publisher,buyer]}=await pool.query(`insert into users(subject,handle,official)
    values ('keydrill-author','chives',true),('keydrill-reader','reader',false) returning id`)
  const first={id:'restore_test',name:'恢复测试',introduction:'仅验证签发和领取',release:'1.0.0',format:2,
   strategy:{id:'restore_test',botId:'restore_test',name:'恢复测试',cadence:'daily'}}
  const old=await repository(pool,original).put(publisher.id,first,null,true)
  const child=spawnSync(process.execPath,[process.argv[1],'restore'],{
   input:JSON.stringify({database,old,first,publisher,buyer,password,cipher:backup.toString('base64'),
    publicPem:pin.export({format:'pem',type:'spki'})}),timeout:30000,env:{PATH:'/usr/bin:/bin'}
  })
  assert.equal(child.status,0,'独立恢复进程未通过')
 }finally{await pool.end();await admin.query('drop database '+database)}
 assert.equal((await admin.query('select 1 from pg_database where datname=$1',[database])).rowCount,0)
 console.log('PASS independent process, disposable key, wrong passphrase, truncated backup, wrong pin, v1.0.0 -> v1.0.1 signatures, acquisition, cleanup')
}finally{await admin.end();backup.fill(0)}
}
