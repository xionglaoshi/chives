import {hubClient} from '../apps/server/dist/bots/hub-client.js'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const hub=hubClient(process.argv[2])
const catalog=await hub.browse("","0")
assert.equal(catalog.rows.length,20)
assert.equal(Object.keys(catalog.titles).length,12)
assert.equal((await hub.browse("起航者","0")).rows.length,1)
assert.equal((await hub.detail(catalog.rows[0].offerId)).versions.length,1)
const offers=await hub.service.list(new Date())
assert.equal(offers.offers.length,20)
const results=JSON.parse(readFileSync(process.argv[3],'utf8')).results
for(const {request} of results){
 const delivery=await hub.service.fetch(request,hub.ownerId,new Date())
 assert.equal(delivery.approval.ownerId,hub.ownerId)
 assert.equal((await hub.installed(request.requestId)).accepted,true)
 console.log(delivery.package.id,'ok')
}
const {randomUUID,createHash}=await import('node:crypto')
const item=(kind,body)=>({owner:'trialuser',bot:results[0].release.package.id,kind,key:'2026-12-16',body,
 id:'fixture',requestId:randomUUID(),digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')})
const version=item('version',{pkg:results[0].release.package,base:null})
assert((await hub.send(version)).accepted)
const day={date:'2026-12-16',cash:100000000,assets:100000000,due:0,incomplete:false,positions:[],trades:[],actions:[]}
const record=item('settlement',day)
const work=(await hub.publications()).mine.find(x=>x.slug===record.bot)
const grant={action:'ledger-consent',binding:'1'.repeat(64),slug:work.slug,botId:work.id,enabled:true}
assert.equal(work.ledger_public,false)
await assert.rejects(hub.send(record))
await assert.rejects(hub.manage({...grant,botId:randomUUID()}))
const costs={action:'usage-consent',botId:work.id,enabled:true}
await assert.rejects(hub.manage(costs))
await hub.manage(grant)
try{
 assert.deepEqual((await hub.syncOptions(()=>false)).ledgerBots,[])
 assert.deepEqual((await hub.syncOptions(()=>true)).ledgerBots,[work.slug])
 assert.deepEqual((await hub.syncOptions(()=>true)).usageBots,[])
 await hub.manage(costs)
 assert.deepEqual((await hub.syncOptions(()=>true)).usageBots,[work.slug])
 const firstGrant=(await hub.syncOptions(()=>true)).grantsByBot[work.slug]
 await hub.manage({...costs,enabled:false})
 await hub.manage(costs)
 assert.notEqual((await hub.syncOptions(()=>true)).grantsByBot[work.slug],firstGrant)
 await hub.manage({...costs,enabled:false})
 assert.deepEqual((await hub.syncOptions(()=>true)).usageBots,[])
 console.log('PASS usage consent and withdrawal via device')
 assert((await hub.send(record)).accepted)
 assert((await hub.send(record)).accepted)
await assert.rejects(hub.send(item('settlement',{...day,assets:120000000})))
await assert.rejects(hub.send(item('settlement',{...day,privateChat:'must reject'})))
}finally{await hub.manage({...grant,enabled:false})}
await assert.rejects(hub.send(record))
assert.deepEqual((await hub.syncOptions(()=>true)).ledgerBots,[])
console.log('PASS opt-in, local account binding, revoke, replay rejected')
const {inspectArchive}=await import('./import-zip.mjs')
const bytes=Buffer.from((await hub.zip(results[0].request)).data,'base64')
const proof=inspectArchive(bytes,readFileSync(process.argv[4]))
assert.equal(proof.source.digest,results[0].release.source.digest)
assert.throws(()=>inspectArchive(bytes.subarray(0,100),readFileSync(process.argv[4])))
const {installFundPackage,readInstalledFund}=await import('../apps/server/dist/bots/fund-install.js')
const {mkdtempSync}=await import('node:fs')
const {tmpdir}=await import('node:os')
const {resolve,join}=await import('node:path')
const root=mkdtempSync(join(tmpdir(),'chives-zip-'))
const accounts=new Set()
for(const {request} of results){
 const archive=(await hub.zip(request)).data
 const now=new Date()
 const {request:purchase,approval,package:pkg,provenance}=await hub.fromZip({archive},now)
 const {orderId,entitlementId,workId,releaseId,rights}=approval
 const context={installationRoot:root,repoRoot:resolve(import.meta.dirname,'..'),ownerId:hub.ownerId,reservedNames:[],reservedIds:[],now,provenance,market:{orderId,entitlementId,workId,releaseId,rights}}
 const install=()=>installFundPackage({requestId:purchase.requestId,package:pkg},context)
 const a=install()
 assert.equal(install().accountId,a.accountId)
 assert.deepEqual(readInstalledFund(root,a.id).strategy.nativeParameters,pkg.strategy.nativeParameters)
 assert.equal(JSON.parse(readFileSync(join(root,'bots',a.id,'fund/account.json'))).state.days.length,0)
 assert.equal((await hub.fromZip({archive},now)).request.requestId,purchase.requestId)
 accounts.add(a.accountId)
 const corrupted=Buffer.from(archive,'base64')
 corrupted[45]^=1
 await assert.rejects(hub.fromZip({archive:corrupted.toString('base64')},now))
 assert.equal((await hub.installed(purchase.requestId)).accepted,true)
}
assert.equal(accounts.size,20)
console.log('ZIP installs, retries, corruption checks',accounts.size)
