import {privatePackage} from './activity.mjs'
import {detail} from './public.mjs'
import {strategyHash} from './history.mjs'
import pg from 'pg'
import {userInfo} from 'node:os'
import {generateKeyPairSync,randomUUID,createHash} from 'node:crypto'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {repository} from './repository.mjs'
import {receive} from './receive.mjs'
import {syncFunds,privateConflict} from './upload.mjs'
const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const host='/var/lib/'+user
const admin=new pg.Client({host,user,database:'postgres'})
const database='weekly_'+randomUUID().replaceAll('-','')
await admin.connect()
await admin.query('create database '+database)
const pool=new pg.Pool({host,user,database,max:1})
const scratch=mkdtempSync(join(tmpdir(),"weekly-"))
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 const market=repository(pool,generateKeyPairSync('ed25519').privateKey)
 const {rows:[actor,reviewer]}=await pool.query("insert into users(subject,handle,official) values('trial','trial',false),('official','chives',true) returning *")
 const config={ownerId:actor.handle,privateSync:true,ledgerBots:[]}
 const dir=mkdtempSync(join(scratch,'sync-')),id='demo_fund'
 const pkg={id,name:'周测试',strategy:{botId:id,name:'周测试',nativeParameters:{volumeRatio:1}},introduction:'模拟',format:2,release:'1.0.0'}
 const funds=new Map([[id,{identity:{id,ownerId:actor.handle},revisions:{active:()=>pkg}}]])
 const calls=[]
 const tick=async (time)=>syncFunds(funds,config,dir,new Date(time+'+08:00'),async item=>{
  const answer=await receive(pool,market,actor,item)
  assert.deepEqual(await receive(pool,market,actor,item),answer)
  calls.push(answer)
  return answer
 })
 await tick('2026-12-16T20:00')
 assert.equal(calls.length,1)
 assert.equal((await market.list()).length,0)
 const {rows:[bot]}=await pool.query('select id from bots where owner_id=$1',[actor.id])
 await assert.rejects(market.submit(reviewer.id,bot.id,calls[0].head,true))
 await assert.rejects(market.submit(actor.id,bot.id,'0'.repeat(64),true))
 const recovery={botId:bot.id,slug:id,digest:calls[0].head}
 assert.deepEqual(await privatePackage(pool,actor,recovery),pkg)
 await assert.rejects(privatePackage(pool,reviewer,recovery))
 await assert.rejects(privatePackage(pool,actor,{...recovery,slug:'different'}))
 const first=await market.submit(actor.id,bot.id,calls[0].head,true)
 assert.equal((await market.pending(reviewer.id))[0].package.id,pkg.id)
 assert(first.pending)
 await assert.rejects(market.approve(actor.id,first.botId,first.hash))
 await market.approve(reviewer.id,first.botId,first.hash)
 pkg.strategy.nativeParameters.volumeRatio=2
 await tick('2026-12-20T19:59')
 assert.equal(calls.length,1)
 await tick('2026-12-20T20:00')
 assert.equal(calls[1].review.version,'1.0.1')
 assert.equal((await market.list())[0].source.release,'1.0.0')
 await assert.rejects(privatePackage(pool,actor,recovery))
 assert.equal((await privatePackage(pool,actor,{...recovery,digest:calls[1].head})).release,'1.0.1')
 console.log('PASS private restore exact owner and current head, wrong slug and stale version refused')
 await market.approve(reviewer.id,first.botId,calls[1].head)
 assert.equal((await market.list())[0].source.release,'1.0.1')
 const {rows:[dev]}=await pool.query('insert into devices(owner_id) values($1) returning id',[actor.id])
 actor.device=dev.id
 const currentRelease=(await market.list())[0].releaseId
 const history=()=>detail(pool,currentRelease)
 const yesterday=new Date(Date.now()+28800000-86400000)
 const summary={through:yesterday.toISOString().slice(0,10),from:new Date(+yesterday-29*86400000).toISOString().slice(0,10),
  calls:3,measured:2,tokens:1000,quotes:15,scans:5}
 const grant=randomUUID()
 const report=body=>receive(pool,market,actor,{owner:actor.handle,bot:id,kind:'usage',key:body.through,
  requestId:randomUUID(),id:'test',digest:createHash('sha256').update(JSON.stringify({...body,grant})).digest('hex'),body:{...body,grant}})
 const metrics={annualized:.15,cumulativeReturn:.15,maximumDrawdown:.1,completedSales:20,winRate:.5}
 const study={id:randomUUID(),receipt:'a'.repeat(64),strategy:strategyHash(pkg.strategy),effectiveDay:'2025-02-01',
  from:'2024-01-01',through:'2024-12-31',sessions:252,before:metrics,after:{...metrics,winRate:.65}}
 const upload=body=>receive(pool,market,actor,{owner:actor.handle,bot:id,kind:'optimization',key:study.effectiveDay,
  requestId:randomUUID(),id:'test',digest:createHash('sha256').update(JSON.stringify(body)).digest('hex'),body})
 await assert.rejects(upload(study))
 await pool.query('update bots set ledger_device=$1 where id=$2',[dev.id,bot.id])
 await assert.rejects(report(summary))
 await pool.query('update bots set share_usage=true,usage_grant=$2 where id=$1',[bot.id,grant])
 await assert.rejects(report({...summary,provider:'private'}))
 await assert.rejects(report({...summary,measured:4}))
 await report(summary)
 assert.deepEqual((await history()).usage,summary)
 await pool.query('update bots set share_usage=false where id=$1',[bot.id])
 assert.equal((await history()).usage,null)
 assert.equal((await pool.query('select count(*) from usage_reports')).rows[0].count,'0')
 console.log('PASS separate usage permission, private fields refused, invalid coverage rejected, revoke and erase')
 await assert.rejects(upload({...study,prompt:'private'}))
 await assert.rejects(upload({...study,after:{...study.after,annualized:.25}}))
 await upload({...study,id:randomUUID(),strategy:'b'.repeat(64)})
 assert.equal((await history()).versions[0].study,undefined)
 await upload(study)
 const published=(await history()).versions
 assert.equal(published[0].study.after.winRate,.65)
 assert.deepEqual(published[0].changes,[{key:'nativeParameters.volumeRatio',before:1,after:2}])
 assert.equal(published[1].study,undefined)
 await assert.rejects(upload({...study,receipt:'c'.repeat(64)}))
 await pool.query('update bots set ledger_device=null where id=$1',[bot.id])
 assert.equal((await history()).versions[0].study,undefined)
 console.log('PASS public version delta, exact rule binding, privacy, receipt conflict and revocation')
 await tick('2026-12-27T20:00')
 assert.equal(calls.length,2)
 pkg.strategy.nativeParameters.volumeRatio=3
 await tick('2027-01-03T20:00')
 assert.equal(calls[2].review.version,'1.0.2')
 await assert.rejects(market.approve(reviewer.id,first.botId,first.hash))
 await assert.rejects(market.put(actor.id,{...pkg,name:'周测试',introduction:'旧设备'},calls[0].head))
 assert.equal((await market.list())[0].source.release,'1.0.1')
 assert.equal((await market.pending(actor.id)).length,0)
 assert.equal((await market.pending(reviewer.id)).length,1)
 await assert.rejects(market.cancel(reviewer.id,first.botId))
 await market.cancel(actor.id,first.botId)
 await assert.rejects(market.approve(reviewer.id,first.botId,calls[2].head))
 pkg.strategy.nativeParameters.volumeRatio=4
 await tick('2027-01-10T20:00')
 assert.equal(calls.length,4)
 assert.equal((await market.pending(reviewer.id)).length,0)
 assert.equal((await market.list())[0].source.release,'1.0.1')
 const current=(await market.list())[0]
 await assert.rejects(market.cancel(actor.id,first.botId,true,randomUUID()))
 assert.equal((await market.list()).length,1)
 await market.cancel(actor.id,first.botId,true,current.releaseId)
 assert.equal((await market.list()).length,0)
 assert.equal((await pool.query('select count(*) from versions')).rows[0].count,'4')
 const other=await market.put(actor.id,{...pkg,introduction:'另一台设备'},calls[3].head)
 pkg.strategy.nativeParameters.volumeRatio=5
 await tick('2027-01-17T20:00')
 assert.equal(calls.length,4)
 const inspect=(choice)=>privateConflict(funds.get(id),actor.handle,dir,other.hash,choice)
 const pending=inspect()
 assert(pending.requestId)
 const choice={...pending,digest:other.hash}
 pkg.strategy.nativeParameters.volumeRatio=6
 assert.throws(()=>inspect(choice),/刷新/)
 pkg.strategy.nativeParameters.volumeRatio=5
 assert.throws(()=>privateConflict(funds.get(id),actor.handle,dir,'a'.repeat(64),choice),/刷新/)
 assert.equal(inspect(choice).queued,true)
 assert.equal(inspect(choice),undefined)
 await tick('2027-01-17T20:01')
 assert.equal(calls.length,5)
 const versions=(await pool.query('select * from versions order by created_at')).rows
 assert.equal(versions.length,6)
 assert.equal(versions[4].payload.introduction,'另一台设备')
 assert.equal(versions[5].parent_digest,other.hash)
 assert.equal(versions[5].payload.strategy.nativeParameters.volumeRatio,5)
 assert.equal((await market.list()).length,0)
 // New machine tunes before its first scheduler tick. Use the fetched parent, never the latest unseen head.
 const copy=await privatePackage(pool,actor,{...recovery,digest:versions[5].digest})
 const recovered=new Map([[id,{identity:{ownerId:actor.handle,id,restoredPrivate:true,packageDigest:versions[5].digest},
  revisions:{active:()=>copy}}]])
 const fresh=mkdtempSync(join(scratch,'restore-'))
 const resume=async(folder,when)=>syncFunds(recovered,config,folder,new Date(when+'+08:00'),item=>receive(pool,market,actor,item))
 copy.strategy.nativeParameters.volumeRatio=7
 await resume(fresh,'2027-01-18T09:00')
 const latest=async()=> (await pool.query('select * from versions where bot_id=$1 order by created_at desc limit 1',[bot.id])).rows[0]
 const restored=await latest()
 assert.equal(restored.parent_digest,versions[5].digest)
 assert.equal(restored.payload.strategy.nativeParameters.volumeRatio,7)
 copy.strategy.nativeParameters.volumeRatio=8
 await resume(fresh,'2027-01-24T20:00')
 const second=await latest()
 assert.equal(second.parent_digest,restored.digest)
 const staleDir=mkdtempSync(join(scratch,'old-device-'))
 copy.strategy.nativeParameters.volumeRatio=9
 await resume(staleDir,'2027-01-25T09:00')
 assert.equal((await latest()).digest,second.digest)
 assert(privateConflict(recovered.get(id),actor.handle,staleDir,second.digest))
 for(let i=0;i<115;i++){
  const slug='review_'+i
  await market.put(actor.id,{...pkg,id:slug,strategy:{...pkg.strategy,botId:slug}},null,true)
 }
 await pool.query("update release_reviews set requested_at=now() where approved_at is null")
 const seen=new Set()
 let after='',last
 for(;;){
  const items=await market.pending(reviewer.id,after)
  assert(items.length<=11)
  for(const item of items.slice(0,10)){
   assert(!seen.has(item.bot_id));seen.add(item.bot_id);last=item
  }
  if(items.length<=10)break
  after=items[9].cursor
  if(seen.size===10)await market.cancel(actor.id,items[9].bot_id)
 }
 assert.equal(seen.size,115)
 assert.equal((await market.pending(actor.id,'',last.bot_id)).length,0)
 assert.equal((await market.pending(reviewer.id,'',last.bot_id))[0].digest,last.digest)
 await market.approve(reviewer.id,last.bot_id,last.digest)
 await assert.rejects(market.approve(reviewer.id,last.bot_id,last.digest))
 console.log('PASS 115 simultaneous reviews, removed cursor, late-page approval, owner denial and replay rejection')
 console.log('PASS restored device edits before first sync, next weekly update, old recovery conflicts')
 console.log('PASS two-device private conflict, stale decisions refused, cloud parent and local fork retained')
 console.log('PASS submit by digest, stale unlist rejected, all releases hidden, private history retained')
 console.log('PASS permissions, cancel review, continued private sync')
 console.log('PASS private, consent, reviewer, weekly rollover, retry, unchanged, conflict, stale review')
}finally{
 rmSync(scratch,{recursive:true,force:true})
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
