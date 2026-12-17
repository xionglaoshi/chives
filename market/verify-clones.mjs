import {mkdirSync,readFileSync,writeFileSync,mkdtempSync,realpathSync} from 'node:fs'
import {join,relative,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {fundCatalog,fundRuleTemplate} from '../apps/server/dist/strategies/catalog.js'
import {fundPackageDigest,fundPackageSchema} from '../apps/server/dist/bots/fund-package.js'
import {FundRevisionStore} from '../apps/server/dist/bots/fund-revisions.js'
import {developerFundMarket} from '../apps/server/dist/bots/developer-fund-market.js'
import {installFundPackage,readInstalledFund} from '../apps/server/dist/bots/fund-install.js'
import * as texts from '../apps/server/dist/bots/fund-operating-texts.js'
const repo=resolve(import.meta.dirname,'..'), dest=realpathSync(process.argv[2])
assert(relative(repo,dest).startsWith('../'))
process.umask(0o077)
const root=mkdtempSync(join(dest,'audit-')), packages=join(root,'packages')
console.log(root)
mkdirSync(packages)
const rows=[],defaults=texts.loadFundOperatingTexts(repo)
const read=file=>JSON.parse(readFileSync(file,'utf8'))
for(const spec of fundCatalog(repo)){
 const id=spec.botId,src=join(repo,'bots',id), identity=read(join(src,'identity.json'))
 assert(identity.legacy&&identity.ownerId==='chives')
 const dir=join(src,'versions'),original=fundPackageSchema.parse(read(join(dir,'initial-package.json')))
 assert.equal(identity.packageDigest,fundPackageDigest(original))
 const active=new FundRevisionStore(dir,original).active(), d=defaults[spec.id]
 const strategy=fundRuleTemplate(active.strategy)
 assert(strategy.nativeParameters)
 const pkg=fundPackageSchema.parse({...active,format:2,...texts.expandLegacyFundOperatingText(active,d),
 persona:texts.expandLegacyFundPersona(active.persona,original.persona,d),
 strategy:{...strategy,reviewFocus:texts.expandLegacyFundReviewFocus(strategy.reviewFocus,d)}})
 mkdirSync(join(packages,id))
 writeFileSync(join(packages,id,'package.json'),JSON.stringify(pkg))
 rows.push({id,strategy:spec.id,packageFormat:2,sha256:fundPackageDigest(pkg),validated:true})
}
assert.equal(rows.length,20)
writeFileSync(join(packages,'manifest.json'),JSON.stringify({format:1,kind:'developer-drafts',rows}))
const service=developerFundMarket(repo,packages),now=new Date(),catalog=await service.list(now)
assert.equal(catalog.offers.length,20)
for(const offer of catalog.offers){
 const requestId=crypto.randomUUID()
 const {approval,package:pkg,provenance}=await service.fetch({requestId,offerId:offer.offerId,pricingVersion:offer.pricingVersion},'chives',now)
 const {orderId,entitlementId,workId,releaseId,rights}=approval
 const context={installationRoot:root,repoRoot:repo,ownerId:'chives',reservedNames:[],reservedIds:[],now,provenance,market:{orderId,entitlementId,workId,releaseId,rights}}
 const install=()=>installFundPackage({requestId,package:pkg},context)
 const a=install()
 assert.equal(install().accountId,a.accountId)
 const clone=readInstalledFund(root,a.id)
 assert.deepEqual(clone.strategy.nativeParameters,pkg.strategy.nativeParameters)
 const account=read(join(root,'bots',a.id,'fund/account.json')).state
 assert.equal(account.days.length,0)
 assert.notEqual(a.accountId,read(join(repo,'bots',pkg.id,'identity.json')).accountId)
 console.log(a.id,'verified')
}
