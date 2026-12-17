import {cohort,consent,samples} from './cohort.mjs'
import pg from 'pg'
import {userInfo} from 'node:os'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const host='/var/lib/'+user
const admin=new pg.Client({host,user,database:'postgres'})
const database='cohort_'+randomUUID().replaceAll('-','')
await admin.connect()
await admin.query('create database '+database)
const pool=new pg.Pool({host,user,database,max:1})
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 await pool.query(`insert into users(subject,handle) values('creator','creator');
 insert into bots(owner_id,slug) select id,'demo' from users;
 insert into versions(bot_id,digest,payload) select id,repeat('a',64),'{}' from bots;
 insert into releases(bot_id,digest,version,summary,signature)
 select id,repeat('a',64),'1.0.0','{}','test' from bots;
 insert into benchmark_archive(day,close) select current_date-i,3000 from generate_series(0,19)i`)
 const {rows:[release]}=await pool.query('select * from releases')
 const read=()=>cohort(pool,release.id)
 const members=[]
 for(const n of [1,2,3,1]){
  const {rows:[actor]}=await pool.query("insert into users(subject,handle) values($1,$1) on conflict(subject) do update set subject=excluded.subject returning id",['user'+n])
  const {rows:[device]}=await pool.query("insert into devices(owner_id,expires_at) values($1,now()+interval '1 day') returning id",[actor.id])
  actor.device=device.id
  const requestId=randomUUID(),cmd={requestId,enabled:true}
  await pool.query("insert into clones values($1,$2,$3,now()-interval '40 days')",[requestId,actor.id,release.id])
  await assert.rejects(consent(pool,actor,{...cmd,average:1}))
  await consent(pool,actor,cmd)
  await consent(pool,actor,cmd)
  const {rows:[grant]}=await pool.query("update clone_consents set granted_at=now()-interval '30 days' where request_id=$1 returning grant_id",[requestId])
  members.push({actor,cmd,grant:grant.grant_id})
  await pool.query(`insert into clone_verified_days select $1,current_date-i,repeat('a',64),10000,
    case when i=0 then $2::int else 10000 end from generate_series(0,19)i`,[grant.grant_id,10000+(n-1)*100])
  if(members.length<3)assert.equal(await read(),null)
 }
 const result=await read()
 assert.equal(result.samples,3)
 assert.equal(result.average,.01)
 // Prefer the earliest complete sample, never the most profitable one.
 const early=members[0].grant,late=members[3].grant
 await pool.query("update clone_consents set granted_at=now()-interval '31 days' where grant_id=$1",[early])
 await pool.query('update clone_verified_days set closing_assets=16000 where day=current_date and grant_id=$1',[late])
 assert.equal((await read()).average,.01)
 await pool.query("update clone_verified_days set release_digest=repeat('b',64) where day=current_date-1 and grant_id=$1",[early])
 assert.equal((await read()).samples,3)
 assert.equal((await read()).average,.21)
 await pool.query("update clone_verified_days set release_digest=repeat('a',64) where grant_id=$1",[early])
 assert.equal((await read()).average,.01)
 console.log('PASS earliest complete same-version sample per owner, incomplete fallback, no best-return selection')
 const {actor,cmd,grant}=members[2]
 assert.equal((await samples(pool,actor))[0].enabled,true)
 await assert.rejects(consent(pool,members[0].actor,{...cmd,enabled:false}))
 for(const patch of ["release_digest=repeat('b',64)","opening_assets=12000"]){
  await pool.query('update clone_verified_days set '+patch+' where grant_id=$1 and day=current_date-2',[grant])
  assert.equal(await read(),null)
  await pool.query("update clone_verified_days set release_digest=repeat('a',64),opening_assets=10000 where grant_id=$1",[grant])
 }
 await pool.query('delete from clone_verified_days where grant_id=$1 and day=current_date-2',[grant])
 assert.equal(await read(),null)
 await consent(pool,actor,{...cmd,enabled:false})
 assert.equal((await pool.query('select * from clone_verified_days where grant_id=$1',[grant])).rowCount,0)
 assert.equal((await samples(pool,actor))[0].enabled,false)
 console.log('PASS opt-in, distinct users, 20 full days, exact release, cash continuity, missing dates, aggregate threshold and withdrawal')
}finally{
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
