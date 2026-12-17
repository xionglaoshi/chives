import {createPublicKey} from 'node:crypto'
import {readFileSync,mkdtempSync,realpathSync} from 'node:fs'
import {relative,resolve,join} from 'node:path'
import assert from 'node:assert/strict'
import {FundMarket} from '../apps/server/dist/bots/fund-market.js'
import {installFundPackage,readInstalledFund} from '../apps/server/dist/bots/fund-install.js'
const repo=resolve(import.meta.dirname,'..'),dest=realpathSync(process.argv[2])
assert(relative(repo,dest).startsWith('../'))
process.umask(0o077)
const root=mkdtempSync(join(dest,'delivered-'))
const {results}=JSON.parse(readFileSync(process.argv[3],'utf8'))
const trustedKey=createPublicKey(readFileSync(process.argv[4]))
assert.equal(results.length,20)
const accounts=new Set()
for(const {request,approval,release} of results){
 const market=new FundMarket({trustedKey,entitlements:{purchase:async()=>approval},packages:{download:async()=>release}})
 const now=new Date(),ownerId='trialuser'
 const {package:pkg,provenance}=await market.fetch(request,ownerId,now)
 const {orderId,entitlementId,workId,releaseId,rights}=approval
 const context={installationRoot:root,repoRoot:repo,ownerId,reservedNames:[],reservedIds:[],now,provenance,market:{orderId,entitlementId,workId,releaseId,rights}}
 const install=()=>installFundPackage({requestId:request.requestId,package:pkg},context)
 const a=install()
 assert.equal(install().accountId,a.accountId)
 assert.equal(a.ownerId,ownerId)
 assert.equal(a.parent.publisherId,'chives')
 assert.deepEqual(readInstalledFund(root,a.id).strategy.nativeParameters,pkg.strategy.nativeParameters)
 accounts.add(a.accountId)
 release.package.name='伪造者'
 await assert.rejects(market.fetch(request,ownerId,now))
 console.log(a.id,request.requestId)
}
assert.equal(accounts.size,20)
