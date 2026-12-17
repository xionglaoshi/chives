import {gunzipSync} from 'node:zlib'
// Trusted scanner output only. Never consume a board from sync or from a release ZIP.
import {digest} from './repository.mjs'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'

export function usesOpening(s){
 return (s.executor??s.id)==='earnings'||!!s.composite?.components.some(c=>c.source?.executor==='earnings')
}
export function openingCutoff(target){return target+'T09:27:59+08:00'}
export function signalKey(s){
 const {id,executor=id,cadence,nativeParameters,mechanical,composite}=s
 return digest({id,executor,cadence,nativeParameters,mechanical,composite})
}
export function eligibility(strategy,boards,wave,date,target=null){
 const {id,executor=id,nativeParameters:p}=strategy
 const isWave=executor==='zhushenglang'
 const key=p?id+(id===executor?'__configured':''):executor
 const board=isWave?wave:boards[key]
 const c=board?.coverage
 if(board?.date!==date||c?.status!=='complete'||!Number.isInteger(c.expected)||!Number.isInteger(c.valid)||
    c.expected<=0||c.valid>c.expected||c.valid/c.expected<.95||c.componentIssues?.length||
    !Array.isArray(board.stocks))throw Error('独立扫描覆盖不足 '+id)
 if(target&&(!usesOpening(strategy)||Date.parse(board.generated)!==Date.parse(openingCutoff(target))||
    c.awaitingFilings||c.researchOnly))throw Error('盘前公告时点或覆盖不符')
 const codes=[],seen=new Set(),observations={}
 const fields=['adjusted','factor','atr','anchor','target','signalHigh','recentHigh5','reportPeriod',
  'earningsCorrections','fscore','netAssets','pbSectorPct','mechanicalMetrics']
 for(const s of board.stocks){
  if(!/^\d{6}\.(SH|SZ|BJ)$/.test(s.code)||seen.has(s.code)||!Array.isArray(s.events))throw Error('独立扫描标的异常')
  seen.add(s.code)
  const events=s.events.filter(e=>e==='策略退出'||e==='主升浪移出')
  const evidence=Object.fromEntries(fields.filter(k=>s.evidence?.[k]!=null).map(k=>[k,s.evidence[k]]))
  if(events.length||Object.keys(evidence).length)observations[s.code]={events,evidence}
  if(isWave){
   if(!s.events.some(e=>/^(启动|优先级[一二]确定)$/.test(e))||s.events.includes('主升浪移出')||
    !(s.price>0)||s.waveEntryAllowed===false)continue
   if(p&&((p.minimumEntryVolumeRatio>0&&!(s.volumeRatio>=p.minimumEntryVolumeRatio))||
          (p.minimumTrendScore>0&&!(s.main?.score>=p.minimumTrendScore))))continue
  }else if(!s.events.includes('可买入'))continue
  if(target){
   const e=s.evidence
   if(!e?.announcementId||!(Date.parse(e.publishedAt)<=Date.parse(e.firstKnownAt))||
      !(Date.parse(e.firstKnownAt)<=Date.parse(board.generated))||
      (strategy.composite&&e.mechanicalMetrics?.composite_filing_buy!==1))continue
  }
  codes.push(s.code)
 }
 return {key:signalKey(strategy),date,target,...target?{cutoff:openingCutoff(target)}:{},board:digest(board),codes:codes.sort(),observations}
}
export function requireEligible(binding,orders,date,load){
 if(binding.prelaunch)return
 for(const order of orders){
  if(order.side!=='买入')continue
  if(order.ruleVersion&&order.ruleVersion!==binding.rules?.[0])throw Error('买入版本与发行不符')
  if(!/^\d{4}-\d{2}-\d{2}$/.test(order.signal)||order.signal>=date)throw Error('独立信号日期异常')
  const entry=load(binding.signalKey,order.signal,date)
  if(!entry||entry.key!==binding.signalKey||entry.date!==order.signal||
     (binding.opening?entry.target!==date||entry.cutoff!==openingCutoff(date):entry.target!==null)||!Array.isArray(entry.codes)||!entry.codes.includes(order.code))
   throw Error('买入未通过独立策略扫描')
 }
}
export function archivedSignals(dir,shared={close:new Map(),opening:new Map()}){
 return (key,signal,date)=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(signal)||date!==undefined&&!/^\d{4}-\d{2}-\d{2}$/.test(date))
   throw Error('信号档案日期无效')
  for(const file of date?[signal+'-'+date,signal]:[signal]){
   const cache=file===signal?shared.close:shared.opening
   const slot=join(dir,file)
   if(!cache.has(slot)&&cache.size>=6)cache.delete(cache.keys().next().value)
   if(!cache.has(slot)){
    const path=join(dir,file+'.json')
    try{
     let data
     try{data=gunzipSync(readFileSync(path+'.gz'),{maxOutputLength:128*1024*1024})}
     catch(error){
      if(error.code!=='ENOENT')throw error
      try{data=readFileSync(path)}
      catch(e){
       if(e.code!=='ENOENT'||file!==signal)throw e
       data=gunzipSync(readFileSync(join(dir,file+'.partial.json.gz')),{maxOutputLength:128*1024*1024})
      }
     }
     cache.set(slot,JSON.parse(data))
    }
    catch(error){if(error.code!=='ENOENT')throw error;cache.set(slot,{})}
   }
   const row=cache.get(slot)[key]
   if(row)return row
  }
 }
}

// Signed snapshots never share a file with developer templates. Exact keys only.
export function versionedSignals(root){
 const shared={close:new Map(),opening:new Map()}
 function scoped(dir){
  const load=archivedSignals(dir,shared)
  let catalog
  try{catalog=JSON.parse(readFileSync(join(dir,'catalog.json'),'utf8'))}
  catch(e){if(e.code!=='ENOENT')throw e}
  if(!catalog)return load
  if(!Array.isArray(catalog.keys)||!catalog.keys.length)throw Error('信号目录无效')
  if(dir!==root&&!dir.endsWith('signed-'+digest(catalog.keys)))throw Error('发行目录摘要不符')
  const ids=new Set(catalog.keys)
  return (key,date,target)=>ids.has(key)?load(key,date,target):undefined
 }
 const sources=readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&/^signed-[a-f0-9]{64}$/.test(e.name))
  .map(e=>scoped(join(root,e.name)))
 sources.push(scoped(root))
 return (key,date,target)=>{
  let found
  for(const load of sources){
   const row=load(key,date,target)
   if(!row||target&&row.target!==target&&found?.target===target)continue
   if(found&&found.target===row.target&&digest(found)!==digest(row))throw Error('同版本信号归档冲突')
   found=row
  }
  return found
 }
}
