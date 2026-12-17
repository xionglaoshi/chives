import {exitPolicy} from './exit-replay.mjs'
import {signalKey,usesOpening} from './eligibility.mjs'
import {createHash,verify} from 'node:crypto'
import {digest} from './repository.mjs'

// Matches fundRuleVersions and mechanical-strategy.ruleDigest, including locale ordering.
export function executionVersion(config){
 const {id,executor,composite,mechanical,nativeParameters,cadence}=config
 if(!id||!cadence)throw Error('发行策略字段缺失')
 const rule=composite??mechanical
 const sort=x=>Array.isArray(x)?x.map(sort):x&&typeof x==='object'
  ?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b,'en')).map(([k,v])=>[k,sort(v)])):x
 const params=rule??nativeParameters
 const suffix=params?'/rules-'+createHash('sha256').update(JSON.stringify(sort({rule:params,cadence}))).digest('hex'):''
 return (rule?id+'-'+rule.version:id+(executor?'/executor-'+executor:'')+'-v1')+suffix+'/model-v2'
}
export function signedRule(row,key){
 const {payload,slug,handle,version,bot_id,id,signature}=row
 const source=[slug,handle,version,row.digest]
 if(payload.id!==slug||payload.release!==version||digest(payload)!==row.digest||
  !verify(null,Buffer.from(JSON.stringify(['chives-fund-release-v1',bot_id,id,source,source])),key,Buffer.from(signature,'base64')))
  throw Error('发行签名或内容不符')
 return executionVersion(payload.strategy)
}
export async function releasedRules(pool,account,key){
 const {rows:[clone]}=await pool.query(`select r.*,v.payload,b.slug,u.handle,a.sample_slug,c.installed_at
  from accounts a join clone_consents g on g.grant_id=a.sample_grant join clones c using(request_id)
  join releases r on r.id=c.release_id join bots b on b.id=r.bot_id join users u on u.id=b.owner_id
  join versions v on v.bot_id=b.id and v.digest=r.digest
  where a.id=$1 and r.withdrawn_at is null and not u.disabled`,[account])
 if(clone){
  signedRule(clone,key)
  const s=clone.payload.strategy
  const rule=executionVersion({...s,id:clone.sample_slug,executor:s.mechanical||s.composite?s.executor:s.executor??s.id})
  return (day,record)=>{
   if(day.version!==rule||(record!==null&&(record.releaseDigest!==clone.digest||!Array.isArray(record.rules)||!record.rules.includes(rule)))
    ||Date.parse(day.date+'T23:59:59+08:00')<+clone.installed_at)throw Error('样本策略或安装日期不匹配')
   return {opening:usesOpening(s),exitPolicy:exitPolicy(s),signalKey:signalKey(s),rules:[rule],releaseDigest:clone.digest,prelaunch:false}
  }
 }
 const {rows}=await pool.query(`select r.*,v.payload,b.slug,u.handle from accounts a join bots b on b.id=a.bot_id
  join users u on u.id=b.owner_id join releases r on r.bot_id=b.id
  join versions v on v.bot_id=b.id and v.digest=r.digest where a.id=$1 order by r.published_at desc,r.id desc`,[account])
 const releases=rows.map(row=>({...row,rule:signedRule(row,key)}))
 return (day,record)=>{
  const at=Date.parse(day.date+'T09:28:00+08:00')
  if(releases.length&&at<+releases.at(-1).published_at&&record?.prelaunch===true&&
    Array.isArray(record.rules)&&record.rules.includes(day.version)&&!record.releaseDigest)
   return {prelaunch:true,rules:[day.version],releaseDigest:null}
  const active=releases.find(r=>+r.published_at<=at&&(!r.withdrawn_at||+r.withdrawn_at>at))
  if(!active||active.rule!==day.version||record!==null&&!record.rules?.includes(active.rule)||
    (record?.releaseDigest&&record.releaseDigest!==active.digest))throw Error('未匹配当日有效发行策略')
  return {opening:usesOpening(active.payload.strategy),exitPolicy:exitPolicy(active.payload.strategy),signalKey:signalKey(active.payload.strategy),prelaunch:false,rules:[active.rule],releaseDigest:active.digest}
 }
}
