// Exercise market admission and exit verification with synthetic scanner output.
// This does not test whether raw bars actually generate those scanner signals.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {eligibility,signalKey,requireEligible,openingCutoff} from './eligibility.mjs'
import {exitPolicy,checkExit} from './exit-replay.mjs'
import {executionVersion} from './release-rules.mjs'
import * as rules from '../apps/server/src/strategies/operating-rules.ts'
const defaults=JSON.parse(readFileSync(new URL('../config/fund-strategies.json',import.meta.url)))
const file=process.env.CHIVES_TEST_RELEASE_CATALOG
const specs=file?JSON.parse(readFileSync(file)):defaults
assert.equal(new Set(specs.map(s=>s.id)).size,specs.length)
for(const d of defaults)assert(specs.some(s=>s.id===d.id&&s.botId===d.botId),'缺少 '+d.id)
if(file)for(const s of specs)assert(s.nativeParameters&&s.executor,'发行参数未冻结 '+s.id)
const source='2026-12-14',bought='2026-12-15',signal='2026-12-16'
const code='600001.SH',period='2026-09-30'
for(const s of specs){
 const policy=exitPolicy(s),key=signalKey(s),version=executionVersion(s)
 const wave=policy.executor==='zhushenglang'
 const binding={signalKey:key,rules:[version],opening:policy.opening}
 const order={signal:source,code,side:'买入',ruleVersion:version}
 const scan=(day,events,valid=100)=>{
  const entry=day===source,opening=policy.opening&&entry
  const evidence=entry?{reportPeriod:period,announcementId:'example',publishedAt:source+'T17:00:00+08:00',
   firstKnownAt:source+'T18:00:00+08:00'}:policy.opening&&events.length?
   {earningsCorrections:{[period]:{id:'amended',publishedAt:day+'T10:00:00+08:00',sue:-1}}}:{}
  const board={date:day,generated:openingCutoff(bought),coverage:{status:'complete',expected:100,valid},
   stocks:[{code,events,evidence,price:10,volumeRatio:10,main:{score:100}}]}
  const id=s.nativeParameters?s.id+(s.id===policy.executor?'__configured':''):policy.executor
  return eligibility(s,{[id]:board},board,day,opening?bought:null)
 }
 const entry=()=>scan(source,[wave?'启动':'可买入'])
 const args={key,policy,source,bought,price:10,code}
 const sell=events=>checkExit(args,signal,[source,bought,signal],(_,day)=>day===source?entry():scan(day,events),rules)
 test(s.id+' 入场与版本绑定',()=>{
  requireEligible(binding,[order],bought,entry)
  assert.throws(()=>requireEligible(binding,[{...order,ruleVersion:'wrong'}],bought,entry),/版本/)
 })
 test(s.id+' 拒买',()=>{
  assert.throws(()=>requireEligible(binding,[order],bought,()=>scan(source,[])),/扫描/)
 })
 test(s.id+' 退出与继续持有',()=>{
  assert.throws(()=>sell([]),/退出规则/)
  assert.ok(sell([wave?'主升浪移出':'策略退出']))
 })
 test(s.id+' 缺数',()=>{
  assert.throws(()=>scan(source,[],94),/覆盖不足/)
  assert.throws(()=>requireEligible(binding,[order],bought,()=>undefined),/扫描/)
  assert.throws(()=>checkExit(args,signal,[source,bought,signal],()=>undefined,rules),/缺少独立退出档案/)
 })
}
