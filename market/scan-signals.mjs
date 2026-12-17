// Run from the operator's trusted Chives installation. Only the compact index is exported.
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync} from 'node:fs'
import {gunzipSync,gzipSync} from 'node:zlib'
import {join} from 'node:path'
import {eligibility,usesOpening,openingCutoff} from './eligibility.mjs'
const [date,catalog,cache,out,target,cutoff]=process.argv.slice(2)
if(target&&cutoff!==openingCutoff(target))throw Error("盘前重算截止时间不符")
if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!out||!!target!==!!cutoff||
 (target&&(!/^\d{4}-\d{2}-\d{2}$/.test(target)||target<=date)))throw Error('参数为 信号日 策略目录JSON 数据目录 输出目录 [开盘日 截止时间]')
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const wavePath=join(cache,'surge-picks',date+'.json')
let wave
try{wave=read(wavePath)}catch(e){if(e.code!=='ENOENT')throw e}
const specs=read(catalog)
const result=execFileSync('.venv/bin/python3',['-B','scripts/fund-strategy-scan.py',join(cache,'marketdata/daily.sqlite'),
 date,catalog,join(cache,'fundamentals'),...wave?['--wave-board',wavePath]:[],'--compressed',
 ...target?['--opening-session',target,'--as-of',cutoff]:[]],{maxBuffer:128*1024*1024,timeout:300000})
const boards=JSON.parse(gunzipSync(result))
const rows={}
let partial=false
for(const spec of specs){
 const opening=usesOpening(spec)
 if(target&&!opening)continue
 if(!wave&&(spec.executor??spec.id)==='zhushenglang'){
  partial=true
  console.error('待补主升浪档案',date)
  continue
 }
 let row
 try{row=eligibility(spec,boards,wave,date,target??null)}
 catch(e){
  if(target||!e.message.startsWith('独立扫描覆盖不足 '))throw e
  partial=true
  console.error(e.message,date)
  continue
 }
 rows[row.key]=row
 console.log(spec.id,row.codes.length)
}
if(!Object.keys(rows).length)throw Error('无策略')
writeFileSync(join(out,date+(target?'-'+target:partial?'.partial':'')+'.json.gz'),gzipSync(JSON.stringify(rows)),{flag:'wx',mode:0o600,flush:true})
if(partial)process.exitCode=2
