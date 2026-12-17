import {createPublicKey} from 'node:crypto'
import {readFileSync,mkdtempSync,realpathSync} from 'node:fs'
import {relative,resolve,join} from 'node:path'
import assert from 'node:assert/strict'
import {FundMarket} from '../apps/server/dist/bots/fund-market.js'
import {approveInstalledFundRules,installFundPackage,readInstalledFund} from '../apps/server/dist/bots/fund-install.js'
import {hypothesis} from '../apps/server/dist/strategies/fund-evolution.js'
import {upgrade} from '../apps/server/dist/bots/hub-upgrade.js'
const {results,key}=JSON.parse(readFileSync(0,'utf8'))
assert.equal(results.length,20)
if(process.argv[2]==='prepare'){
 process.stdout.write(JSON.stringify(results.map(({release:{package:p}})=>{
  const idea=hypothesis(p,1)
  return [p,{...p,...idea.changes,release:p.release.split('.').map((x,i)=>i===2?String(BigInt(x)+1n):x).join('.')}]
 })))
}else{
 const repo=resolve(import.meta.dirname,'..'),dest=realpathSync(process.argv[2])
 assert(relative(repo,dest).startsWith('../'))
 process.umask(0o077)
 const root=mkdtempSync(join(dest,'upgrade-')),trustedKey=createPublicKey(key)
 const ownerId='trialuser',now=new Date(),funds=new Map()
 for(const pair of results){
  const fetchRelease=async offerId=>{
   const {approval,release}=pair.find(x=>x.approval.offerId===offerId)
   const service=new FundMarket({trustedKey,entitlements:{purchase:async()=>approval},packages:{download:async()=>release}})
   return service.fetch({requestId:approval.requestId,offerId,pricingVersion:'free-v1'},ownerId,now)
  }
  const {request,approval,package:pkg,provenance}=await fetchRelease(pair[0].approval.offerId)
  const {orderId,entitlementId,workId,releaseId,rights}=approval
  const ctx={installationRoot:root,repoRoot:repo,ownerId,reservedNames:[],reservedIds:[],now,provenance,market:{orderId,entitlementId,workId,releaseId,rights}}
  const identity=installFundPackage({requestId:request.requestId,package:pkg},ctx)
  funds.set(identity.id,readInstalledFund(root,identity.id))
  const offerId=pair[1].approval.offerId
  const run=confirm=>upgrade({offerId,confirm},ownerId,funds,fetchRelease,now)
  const preview=await run()
  assert(preview.ready)
  assert.equal(funds.get(identity.id).revisions.drafts().length,0)
  const {draftId}=await run(preview.proof)
  assert.equal((await run(preview.proof)).draftId,draftId)
  const {identity:current,revisions}=readInstalledFund(root,identity.id)
  assert.equal(current.accountId,identity.accountId)
  assert.deepEqual(revisions.active(),pkg)
  assert.equal(revisions.drafts().length,1)
  const draft=revisions.get(draftId)
  assert.equal(draft.source.releaseId,offerId)
  assert.deepEqual(draft.package.strategy.nativeParameters,pair[1].release.package.strategy.nativeParameters)
  const proof=revisions.saveReplay(draftId,'2026-12-07','2026-12-09',{baseline:null,proposal:null},now)
  assert.equal(proof.readyForApproval,false)
  assert.throws(()=>approveInstalledFundRules(funds.get(identity.id),draftId,proof.receipt,now),/回放|原始盘口/)
  assert(!revisions.scheduled())
  assert.deepEqual(readInstalledFund(root,identity.id).revisions.active(),pkg)
  pair[1].release.signature=pair[0].release.signature
  await assert.rejects(run(preview.proof),/签名/)
  console.log(identity.id,preview.from,preview.to,'PASS')
 }
 assert.equal(funds.size,20)
}
