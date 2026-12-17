import test from 'node:test'
import assert from 'node:assert/strict'
import {eligibility,signalKey,requireEligible} from './eligibility.mjs'
import {comparePlan} from './seals.mjs'
const date='2026-12-15',target='2026-12-16',code='600001.SH'
const board={date,coverage:{status:'complete',expected:100,valid:95},stocks:[{code,events:['可买入']}]}
const spec={id:'ma',cadence:'daily'}
const order={code,side:'买入',signal:date,budget:3000}
const binding={signalKey:signalKey(spec),rules:['v1'],releaseDigest:'signed'}
test('独立候选绑定日期、参数、覆盖率和规则',()=>{
 const load=()=>eligibility(spec,{ma:board},null,date)
 requireEligible(binding,[order],target,load)
 for(const bad of [{...board,date:target},{...board,coverage:{...board.coverage,valid:94}},
  {...board,stocks:[...board.stocks,...board.stocks]}])assert.throws(()=>eligibility(spec,{ma:bad},null,date))
 assert.throws(()=>requireEligible(binding,[{...order,ruleVersion:'other'}],target,load))
 assert.throws(()=>requireEligible({...binding,signalKey:signalKey({...spec,nativeParameters:{volumeRatio:2}})},[order],target,load))
})
test('主升浪保留量比、趋势和移出过滤',()=>{
 const s={id:'zhushenglang',nativeParameters:{minimumEntryVolumeRatio:2,minimumTrendScore:80}}
 const stock={code,events:['启动'],price:10,volumeRatio:2,main:{score:80}}
 const run=diff=>eligibility(s,{}, {...board,stocks:[{...stock,...diff}]},date).codes
 assert.deepEqual(run({}),[code])
 for(const diff of [{price:0},{volumeRatio:1.9},{main:null},{events:['启动','主升浪移出']}])assert.deepEqual(run(diff),[])
})
test('无逐笔版本时只允许已验签的唯一日版本，不能覆盖明确冲突',()=>{
 const plan=[{...order,ruleVersion:'v1'}]
 comparePlan([order],plan,binding)
 for(const b of [undefined,{rules:['v1']},{...binding,rules:['v1','v2']}])assert.throws(()=>comparePlan([order],plan,b))
 assert.throws(()=>comparePlan([{...order,ruleVersion:'v2'}],plan,binding))
})

test('开盘公告必须截至留证前已知，收盘索引不得替代盘前核验',()=>{
 const spec={id:'earnings',cadence:'financial'},cutoff=target+'T09:27:59+08:00'
 const bound={...binding,opening:true,signalKey:signalKey(spec)}
 const announcement={announcementId:'one',publishedAt:date+'T20:00:00+08:00',firstKnownAt:cutoff}
 const generate=(extra={},generated=cutoff)=>eligibility(spec,{earnings:{...board,generated,
  stocks:[{code,events:['可买入'],evidence:{...announcement,...extra}}]}},null,date,target)
 requireEligible(bound,[order],target,()=>generate())
 const ok=generate()
 for(const row of [{...ok,target:null},{...ok,cutoff:undefined},generate({announcementId:null}),
  generate({firstKnownAt:target+'T09:28:00+08:00'}),generate({publishedAt:'invalid'})])
  assert.throws(()=>requireEligible(bound,[order],target,()=>row),/独立策略扫描/)
 assert.throws(()=>generate({},target+'T09:28:00+08:00'),/时点/)
})
