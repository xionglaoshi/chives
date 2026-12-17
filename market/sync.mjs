import {createHash,randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {redactSkipped} from './ledger.mjs'
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function weeklySlot(now){
 const cn=new Date(+now+8*3600000)
 cn.setUTCDate(cn.getUTCDate()-cn.getUTCDay()-(cn.getUTCDay()===0&&cn.getUTCHours()<20?7:0))
 return cn.toISOString().slice(0,10)
}
// A single scheduler owns each queue. Payloads are prevalidated, detached projections.
export class SyncQueue{
 #file
 #data
 constructor(file){
  this.#file=file
  this.#data=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{pending:[],sent:{}}
  let changed=false
  for(const item of this.#data.pending){
   if(item.kind!=='settlement')continue
   if(hash(item.body)!==item.digest)throw Error('待同步日结摘要不符')
   item.body.trades=item.body.trades?.map(redactSkipped)
   const digest=hash(item.body)
   if(item.digest!==digest){item.digest=digest;changed=true}
  }
  if(changed)this.#save()
 }
 #save(){
  const temp=this.#file+'.'+randomUUID()
  writeFileSync(temp,JSON.stringify(this.#data),{flag:'wx',mode:0o600,flush:true})
  renameSync(temp,this.#file)
 }
 add(owner,bot,kind,key,body){
  if(!['version','settlement','execution','optimization','usage'].includes(kind))throw Error('未知同步类型')
  if(kind==='settlement')body={...body,trades:body.trades?.map(redactSkipped)}
  const id=JSON.stringify([owner,bot,kind,key]),digest=hash(body)
  if(this.#data.sent[id]===digest||this.#data.pending.some(x=>x.id===id&&x.digest===digest))return
  this.#data.pending.push({id,requestId:randomUUID(),owner,bot,kind,key,digest,body:structuredClone(body)})
  this.#save()
 }
 pendingVersion(owner,bot){
  return this.#data.pending.find(x=>x.kind==='version'&&x.owner===owner&&x.bot===bot)
 }
 rebase(owner,bot,requestId,base,pkg){
  const item=this.pendingVersion(owner,bot)
  if(!item||item.requestId!==requestId||hash(item.body)!==item.digest||item.body.base===base)throw Error('待同步版本已变化')
  // Preserve the displaced queue entry privately. The cloud still enforces the exact parent.
  ;(this.#data.superseded??=[]).push(structuredClone(item))
  item.body={pkg:structuredClone(pkg),base}
  item.digest=hash(item.body)
  item.requestId=randomUUID()
  this.#save()
 }
 async flush(owner,send,allowed=()=>true){
  for(const item of [...this.#data.pending]){
   if(item.owner!==owner||!allowed(item))continue
   const result=await send(structuredClone(item))
   if(result.requestId!==item.requestId||result.digest!==item.digest||result.accepted!==true)throw Error('同步冲突或回执不符')
   this.#data.sent[item.id]=item.digest
   this.#data.pending=this.#data.pending.filter(x=>x.requestId!==item.requestId)
   this.#save()
  }
 }
}
