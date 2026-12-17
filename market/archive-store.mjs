// Operator-only SSH command. No web endpoint or client upload path.
import {openingCutoff} from './eligibility.mjs'
import {mkdirSync,readFileSync,writeFileSync,linkSync,renameSync,unlinkSync,chownSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import {isDeepStrictEqual} from 'node:util'
import {execFileSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
const sha=data=>createHash('sha256').update(data).digest('hex')
const unpack=data=>JSON.parse(gunzipSync(data,{maxOutputLength:128*1024*1024}))
const optional=file=>{try{return readFileSync(file)}catch(e){if(e.code!=='ENOENT')throw e}}
const hex=/^[a-f0-9]{64}$/
export function checkArchive(data,date,keys,partial=false,target=null){
 const rows=unpack(data)
 const ids=Object.keys(rows)
 if(!ids.length||ids.some(k=>!keys.includes(k))||(partial?ids.length>=keys.length:ids.length!==keys.length))throw Error('归档策略范围不符')
 for(const [key,r] of Object.entries(rows)){
  if(!hex.test(key)||key!==r.key||date!==r.date||r.target!==target||target&&r.cutoff!==openingCutoff(target)||!hex.test(r.board)||
     !Array.isArray(r.codes)||new Set(r.codes).size!==r.codes.length||
     !r.observations||Array.isArray(r.observations)||typeof r.observations!=='object'||
     ![...r.codes,...Object.keys(r.observations)].every(code=>/^\d{6}\.(SH|SZ|BJ)$/.test(code)))throw Error('归档内容异常')
 }
 return rows
}
export function installArchive(dir,date,data,keys,partial=false,target=null){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('日期错误')
 if(target!==null&&(partial||!/^\d{4}-\d{2}-\d{2}$/.test(target)||target<=date))throw Error('盘前交易日异常')
 const rows=checkArchive(data,date,keys,partial,target)
 const base=join(dir,target?date+'-'+target:date),path=base+(partial?'.partial':'')+'.json.gz'
 const old=optional(path)
 if(partial&&optional(base+'.json.gz'))throw Error('不得降级完整归档')
 if(old){
  if(isDeepStrictEqual(unpack(old),rows))return sha(old)
  if(!partial)throw Error('已归档内容冲突')
 }
 const prior=optional(base+'.partial.json.gz'),legacy=optional(base+'.json')
 if(prior)for(const [k,row] of Object.entries(unpack(prior)))
  if(!isDeepStrictEqual(row,rows[k]))throw Error('补档与原记录不符')
 if(legacy)for(const [k,row] of Object.entries(JSON.parse(legacy))){
  const {observations,...rest}=rows[k]??{}
  if(!isDeepStrictEqual(rest,row))throw Error('与既有买入索引不符')
 }
 const tmp=path+'.'+randomUUID()
 try{
  writeFileSync(tmp,data,{flag:'wx',mode:0o640,flush:true})
  if(process.getuid()===0)chownSync(tmp,0,statSync(dir).gid)
  if(old){
   // SSH writer holds the environment lock. Preserve the previous file before atomic replacement.
   const backup=path+'.'+sha(old)
   if(!optional(backup))linkSync(path,backup)
   if(sha(readFileSync(backup))!==sha(old))throw Error('部分档案副本冲突')
   renameSync(tmp,path)
  }else linkSync(tmp,path)
 }finally{try{unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
 const saved=readFileSync(path)
 if(sha(saved)!==sha(data))throw Error('归档读回异常')
 return sha(saved)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [env,...args]=process.argv.slice(2)
 const community=/^user-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(args[0])?args[0].slice(5):null
 const signed=args[0]==='signed'||!!community
 if(signed)args.shift()
 const [action,date,kind,target]=args
 if(!['stage','prod'].includes(env)||process.getuid()!==0)throw Error('限运维任务')
 if(action==='queue'&&!signed){
  console.log(execFileSync('runuser',['-u','chives-hub-'+env,'--','node',fileURLToPath(new URL('./signed-catalog.mjs',import.meta.url)),'queue'],{encoding:'utf8',maxBuffer:8388608}).trim())
  process.exit(0)
 }
 const root='/etc/chives-hub-'+env+'/signals'
 const defaults=JSON.parse(readFileSync(join(root,'catalog.json')))
 const catalog=signed?JSON.parse(execFileSync('runuser',['-u','chives-hub-'+env,'--','node',
  fileURLToPath(new URL('./signed-catalog.mjs',import.meta.url)),...community?[community]:[]],{encoding:'utf8',maxBuffer:8388608})):defaults
 if(signed&&!hex.test(catalog.generation))throw Error('发行目录无效')
 const dir=signed?join(root,'signed-'+catalog.generation):root
 if(signed&&action==='put'){
  if(mkdirSync(dir,{recursive:true,mode:0o750}))chownSync(dir,0,statSync(root).gid)
  const index=join(dir,'catalog.json')
  if(!optional(index)){
   const tmp=index+'.'+randomUUID()
   try{
    writeFileSync(tmp,JSON.stringify({keys:catalog.keys}),{flag:'wx',mode:0o640,flush:true})
    chownSync(tmp,0,statSync(root).gid)
    linkSync(tmp,index)
   }finally{unlinkSync(tmp)}
  }
  if(!isDeepStrictEqual(JSON.parse(readFileSync(index)).keys,catalog.keys))throw Error('签名目录键不一致')
 }
 const {keys,wave,opening=[]}=catalog
 const start=community&&catalog.prior>defaults.start?catalog.prior:defaults.start
 if((!community&&!keys.includes(wave))||new Set(keys).size!==keys.length||!/^\d{4}-\d{2}-\d{2}$/.test(start))throw Error('归档配置异常')
 const days=execFileSync('bash',['db.sh',env,'-Atc',"select day from benchmark_archive where day>='"+start+"' and day<(now() at time zone 'Asia/Shanghai' - interval '16 hours')::date+1 order by day desc"],{encoding:'utf8'}).trim().split('\n').filter(Boolean)
 if(!Array.isArray(opening)||opening.some(k=>!keys.includes(k)))throw Error('盘前目录异常')
 const sessions=opening.length?days.slice(1).map((day,i)=>({day,target:days[i]})):[]
 if(action==='openings'){
  const missing=sessions.filter(pair=>{
   const data=optional(join(dir,pair.day+'-'+pair.target+'.json.gz'))
   if(!data)return true
   checkArchive(data,pair.day,opening,false,pair.target)
   return false
  })
  console.log(JSON.stringify({opening,missing,total:sessions.length}))
 }else if(action==='put'&&kind==='opening'&&sessions.some(p=>p.day===date&&p.target===target)){
  console.log(installArchive(dir,date,readFileSync(0),opening,false,target))
 }else if(action==='list'){
  console.log(JSON.stringify({keys,wave,...signed?{specs:catalog.specs}:{},days:days.map(day=>{
   for(const suffix of ['','.partial']){
    const file=join(dir,day+suffix+'.json.gz')
    try{if(statSync(file).size>0){
     if(!suffix)return {day,state:'ready'}
     const data=readFileSync(file)
     const found=Object.keys(checkArchive(data,day,keys,true))
     return {day,state:'partial',missing:keys.filter(k=>!found.includes(k)),digest:sha(data)}
    }}catch(e){if(e.code!=='ENOENT')throw e}
   }
   return {day,state:'missing'}
  })}))
 }else if(action==='put'&&days.includes(date)&&['full','partial'].includes(kind)){
  const partial=kind==='partial'
  console.log(installArchive(dir,date,readFileSync(0),keys,partial))
 }else throw Error('交易日或操作无效')
}
