import pg from 'pg'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {userInfo} from 'node:os'
import assert from 'node:assert/strict'
import {guard} from './restore-guard.mjs'
import {closeAccount} from './closure.mjs'
const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const config={host:'/var/lib/'+user,user}
const admin=new pg.Client({...config,database:'postgres'})
const dbs=[]
await admin.connect()
try{
 for(const prefix of ['fixture','restore']){
  const database=prefix+'_'+randomUUID().replaceAll('-','')
  await admin.query('create database '+database)
  const db=new pg.Client({...config,database})
  dbs.push({database,db})
  await db.connect()
  await db.query(readFileSync('../schema.sql','utf8'))
 }
 const [source,target]=dbs.map(x=>x.db)
 const id=randomUUID(),device=randomUUID(),other=randomUUID()
 for(const db of [source,target]){
  await db.query("insert into users(id,subject,handle) values($1,'old','old'),($2,'kept','kept')",[id,other])
  await db.query("insert into devices(id,owner_id,token_hash,expires_at) values($1,$2,'t',now()+interval '1 day'),(gen_random_uuid(),$3,'u',now()+interval '1 day')",[device,id,other])
  await db.query(`insert into bots(owner_id,slug,auto_publish,ledger_device) select owner_id,'demo',true,id from devices;
    insert into versions(bot_id,digest,payload) select id,repeat('a',64),'{"test":1}' from bots;
    insert into releases(bot_id,digest,version,summary,signature) select id,repeat('a',64),'1.0.0','{}','test' from bots`)
 }
 const pool={connect:async()=>({query:source.query.bind(source),release(){}})}
 const {challenge}=await closeAccount(pool,{id,device},{action:'preview',owner:'old'})
 await closeAccount(pool,{id,device},{action:'close',owner:'old',confirmation:'注销 old',challenge})
 await source.query('update users set disabled=true,publish_allowed=false where id=$1',[other])
 await assert.rejects(guard(target,source))
 await target.query("update users set handle='changed' where id=$1",[other])
 await assert.rejects(guard(source,target),/归属/)
 assert.equal((await target.query('select * from devices')).rowCount,2)
 await target.query("update users set handle='kept' where id=$1",[other])
 assert.deepEqual(await guard(source,target),{purged:1,revoked:1,hidden:1,accounts:2})
 assert.equal((await target.query("select * from users where subject='old' or not disabled or publish_allowed")).rowCount,0)
 assert.equal((await target.query("select * from versions where payload<>'{}'")).rowCount,1)
 assert.equal((await target.query("select * from releases where withdrawn_at is null")).rowCount,0)
 assert.equal((await target.query("select * from devices where token_hash is not null or revoked_at is null")).rowCount,0)
 assert.equal((await source.query("select * from devices where token_hash='u'")).rowCount,1)
 // Preserve signed prior versions when the current head also exists.
 const work=randomUUID(),prior=randomUUID(),latest=randomUUID()
 for(const db of [source,target]){
  await db.query("insert into bots(id,owner_id,slug) values($1,$2,'history')",[work,other])
  await db.query("insert into versions(bot_id,digest,payload) values($1,repeat('b',64),'{}'),($1,repeat('c',64),'{}')",[work])
  await db.query(`insert into releases(id,bot_id,digest,version,summary,signature,published_at)
   values($1,$3,repeat('b',64),'1.0.0','{}','old',now()-interval '1 day'),
   ($2,$3,repeat('c',64),'1.0.1','{}','new',now())`,[prior,latest,work])
 }
 assert.equal((await guard(source,target)).hidden,0)
 assert.equal((await target.query('select * from releases where withdrawn_at is null')).rowCount,2)
 await source.query('update releases set withdrawn_at=now() where id=$1',[prior])
 assert.equal((await guard(source,target)).hidden,1)
 console.log('PASS active release history retained and withdrawn parent removed')
 console.log('PASS old backup, identity mismatch rollback, closure, suspension, revoked credentials and source unchanged')
}finally{
 for(const {db,database} of dbs){await db.end();await admin.query('drop database '+database)}
 await admin.end()
}
