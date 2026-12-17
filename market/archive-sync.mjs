// Trusted operator only. Never run in the consumer data-sync service.
import {spawnSync,execFileSync} from 'node:child_process'
import {writeFileSync,readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {signalKey,usesOpening,openingCutoff} from './eligibility.mjs'
import {checkArchive} from './archive-store.mjs'
const [host,env,mode]=process.argv.slice(2)
if(!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)||!['stage','prod'].includes(env))throw Error('需指定 SSH 别名及 stage 或 prod')
const scope=process.argv[5]
if(!scope){
 const results=['signed','template','queue'].map(name=>spawnSync(process.execPath,[process.argv[1],host,env,mode??'daily',name],{stdio:'inherit'}).status)
 process.exit(results.some(n=>n!==0&&n!==2)?1:results.includes(2)?2:0)
}
const community=/^user-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(scope)
if(!community&&!['signed','template','queue'].includes(scope))throw Error('未知归档目录')
console.log('catalog',scope)
const remote=(args,input)=>execFileSync('ssh',['-oBatchMode=yes','-oConnectTimeout=10',host,
 'cd /opt/chives-hub && flock -w 45 /run/lock/chives-archive-'+env+' node '+env+'/archive-store.mjs '+env+' '+(community||scope==='signed'?scope+' ':'')+args],{input,maxBuffer:8388608,timeout:90000,encoding:'utf8'}).trim()
if(scope==='queue'){
 const ids=JSON.parse(remote('queue'))
 let rc=0
 for(const id of ids){
  const run=spawnSync(process.execPath,[process.argv[1],host,env,mode??'daily','user-'+id],{stdio:'inherit',timeout:2800000})
  if(run.status!==0)rc=run.status===2&&rc!==1?2:1
 }
 console.log('community releases',ids.length)
 process.exit(rc)
}
const cache='public-data/mechanical-cache'
const index=JSON.parse(remote('list'))
const specs=community?JSON.parse(execFileSync('apps/server/node_modules/.bin/tsx',['market/validate-scan.ts'],
 {input:JSON.stringify(index.specs),timeout:30000,stdio:['pipe','pipe','ignore']})):scope==='signed'?index.specs:JSON.parse(readFileSync('config/fund-strategies.json'))
const names=new Map(specs.map(s=>[signalKey(s),s.id]))
const keys=specs.map(signalKey).sort()
if(!isDeepStrictEqual(index.keys.sort(),keys))throw Error('目录已变化，等待运维核对')
const queue=['missing','partial'].flatMap(state=>index.days.filter(item=>item.state===state))
const dir=mkdtempSync(join(tmpdir(),'chives-scan-'))
try{
 const catalog=join(dir,'catalog.json')
 writeFileSync(catalog,JSON.stringify(specs),{mode:0o600,flag:'wx'})
 const opening=specs.filter(usesOpening).map(signalKey).sort()
 const status=JSON.parse(remote('openings'))
 if(!isDeepStrictEqual(status.opening.sort(),opening))throw Error('盘前目录已变化')
 for(const {day,target} of status.missing.slice(0,5)){
  if(![day,target].every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d))||target<=day)throw Error('盘前日期异常')
  const run=spawnSync(process.execPath,['market/scan-signals.mjs',day,catalog,cache,dir,target,openingCutoff(target)],{timeout:330000})
  if(run.status!==0){console.warn(target,'盘前资料未通过核验');continue}
  const data=readFileSync(join(dir,day+'-'+target+'.json.gz'))
  checkArchive(data,day,opening,false,target)
  const receipt=remote('put '+day+' opening '+target,data)
  if(receipt!==createHash('sha256').update(data).digest('hex'))throw Error('盘前档案读回不符')
  console.log('opening',day,target,receipt)
 }
 const after=JSON.parse(remote('openings'))
 console.log(JSON.stringify({sessions:after.total,openingPending:after.missing}))
 if(after.missing.length)process.exitCode=2
 for(const {day,state,digest} of mode==='opening-only'?[]:queue.slice(0,3)){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('日期异常')
  const run=spawnSync(process.execPath,['market/scan-signals.mjs',day,catalog,cache,dir],{timeout:330000})
  const partial=run.status===2
  if(run.status!==0&&!partial){console.warn(day,'扫描失败');continue}
  const data=readFileSync(join(dir,day+(partial?'.partial':'')+'.json.gz'))
  const rows=checkArchive(data,day,keys,partial)
  const hash=createHash('sha256').update(data).digest('hex')
  if(partial&&state==='partial'&&digest===hash)continue
  try{
   const receipt=remote('put '+day+' '+(partial?'partial':'full'),data)
   if(receipt!==hash)throw Error('远端读回不符')
   console.log(day,Object.keys(rows).length,receipt)
  }catch{console.error(day,'收件或归档校验失败，保留原索引');process.exitCode=1}
 }
 const pending=JSON.parse(remote('list')).days.filter(x=>x.state!=='ready')
  .map(({day,state,missing})=>({day,state,missing:(missing??keys).map(k=>names.get(k))}))
 console.log(JSON.stringify({pending}))
 if(mode!=='opening-only'&&pending.length&&!process.exitCode)process.exitCode=2
}finally{rmSync(dir,{recursive:true,force:true})}
