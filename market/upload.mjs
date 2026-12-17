import {sendSeal,reveal} from './seals.mjs'
import {activeStudy} from './history.mjs'
import {mkdirSync,readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {weeklySlot,SyncQueue} from './sync.mjs'
import {project,projectTrade} from './ledger.mjs'
const fingerprint=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const running=new Set()
const inFlight=new Map()
export async function sendExecutions(fund,owner,dir,send){
 const {id,ownerId,accountId}=fund.identity
 if(ownerId!==owner||!accountId)return
 const path=join(dir,'hub-'+owner+'-'+id+'-'+fingerprint(accountId)+'.executions')
 const prior=inFlight.get(path)
 if(prior){prior.again=true;return prior.promise}
 const task={again:false}
 task.promise=Promise.resolve().then(async()=>{
  const q=new SyncQueue(path)
  do{
   task.again=false
   const {state,hash}=JSON.parse(readFileSync(join(fund.paths.fund,'account.json'),'utf8'))
   if(state.id!==accountId||fingerprint(state)!==hash)throw Error('账户不符')
   for(const day of [state.days.at(-1),state.live]){
    if(!day)continue
    for(const [index,t] of day.trades.entries()){
     if(t.shares>0)q.add(owner,id,'execution',day.date+'#'+index,{date:day.date,index,trade:projectTrade(t),proof:reveal(dir,accountId,day.date,t)})
    }
   }
   await q.flush(owner,item=>send({...item,key:item.body.date}),item=>item.bot===id&&item.kind==='execution')
  }while(task.again)
 }).finally(()=>inFlight.delete(path))
 inFlight.set(path,task)
 return task.promise
}
export function privateConflict(fund,owner,dir,head,choice){
 const id=fund?.identity.id
 if(!id||fund.identity.ownerId!==owner||fund.identity.parent||owner==='chives'||
   !/^[a-z][a-z0-9_]{1,31}$/.test(id)||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(owner)||!/^[a-f0-9]{64}$/.test(head))return
 const q=new SyncQueue(join(dir,'hub-'+owner+'-'+id+'.queue'))
 const item=q.pendingVersion(owner,id)
 if(!item||item.body.base===head)return
 const pkg=fund.revisions.active()
 if(pkg.id!==id||pkg.format!==2)return
 const local=fingerprint(pkg)
 if(choice){
  if(running.has(dir)||choice.requestId!==item.requestId||choice.local!==local||choice.digest!==head)throw Error('请刷新版本后重试')
  q.rebase(owner,id,item.requestId,head,pkg)
  return {queued:true}
 }
 return {requestId:item.requestId,local,release:pkg.release,slot:item.key}
}
async function syncLedger(fund,owner,dir,now,send){
 const id=fund.identity.id
 const path=join(dir,'hub-'+owner+'-'+id)
 await sendExecutions(fund,owner,dir,send)
 const {state:account,hash}=JSON.parse(readFileSync(join(fund.paths.fund,'account.json'),'utf8'))
 if(account.id!==fund.identity.accountId||fingerprint(account)!==hash)throw Error('账本校验失败')
 await sendSeal(account,owner,id,dir,now,send).catch(()=>console.warn('[hub] 盘前留证未确认',id))
 const settlements=new SyncQueue(path+'-'+fingerprint(account.id)+'.ledger')
 for(const day of account.days)settlements.add(owner,id,'settlement',day.date,project(day))
 await settlements.flush(owner,send,item=>item.bot===id&&item.kind==='settlement')
 return account
}

export async function syncFunds(funds,config,dir,now,send,usage){
 const owner=config.ownerId
 if(running.has(dir))return
 running.add(dir)
 try{
  for(const fund of funds.values()){
   const id=fund.identity.id
   if(fund.identity.ownerId!==owner)continue
   if(fund.identity.market){
    const {requestId,accountId}=fund.identity
    const grant=config.sampleGrants?.[requestId]
    if(grant&&accountId&&config.sampleAllowed?.(requestId,accountId)){
     try{
      const sampleDir=join(dir,'sample-'+fingerprint(grant))
      mkdirSync(sampleDir,{recursive:true,mode:0o700})
      await syncLedger(fund,owner,sampleDir,now,item=>send({...item,sample:grant}))
     }catch{console.warn('[hub] 克隆样本同步未确认',id)}
    }
    continue
   }
   const allowed=config.ledgerBots.includes(id)
   const privateCopy=config.privateSync&&owner!=='chives'&&!fund.identity.parent
   if(!privateCopy&&!allowed)continue
   const path=join(dir,'hub-'+owner+'-'+id)
   try{
    if(privateCopy)try{
    const file=path+'.state'
    const state=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{}
    const q=new SyncQueue(path+'.queue')
    const save=()=>{
     writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600,flush:true})
     renameSync(file+'.tmp',file)
    }
    const flush=()=>q.flush(owner,async item=>{
     const receipt=await send(item)
     if(receipt.accepted&&receipt.requestId===item.requestId&&receipt.digest===item.digest&&item.kind==='version'){
      state.head=receipt.head;state.slot=item.key;state.lastPackage=fingerprint(item.body.pkg)
      if(receipt.review)state.review=receipt.review
      save()
     }
     return receipt
    },item=>item.bot===id&&item.kind==='version'&&privateCopy)
    await flush()
    const slot=weeklySlot(now)
    if(privateCopy&&(!state.slot||slot>state.slot)){
     const pkg=fund.revisions.active()
     if(pkg.id!==id||pkg.format!==2)throw Error('版本需先独立化')
     if(state.lastPackage===fingerprint(pkg)){state.slot=slot;save()}
     else{
      // Before the first acknowledgement the restored package is the last known cloud head.
      const original=fund.identity.restoredPrivate===true?fund.identity.packageDigest:null
      q.add(owner,id,'version',slot,{pkg,base:state.head??original})
     }
     await flush()
    }
    }catch{console.warn('[hub] 私仓同步未确认，保留本机版本',id)}
    if(allowed){
     const account=await syncLedger(fund,owner,dir,now,send)
     if(usage&&config.usageBots?.includes(id)){
      const summary=usage(fund.identity.instanceId,now)
      if(summary){
       const reports=new SyncQueue(path+'-'+fingerprint(account.id)+'.usage')
       reports.add(owner,id,'usage',summary.through,{...summary,grant:config.grantsByBot[id]})
       await reports.flush(owner,send,item=>item.bot===id&&item.kind==='usage'&&item.key===summary.through&&item.body.grant===config.grantsByBot[id])
      }
     }
     const study=activeStudy(fund.revisions)
     if(study){
      const studies=new SyncQueue(path+'-'+fingerprint(account.id)+'.studies')
      studies.add(owner,id,'optimization',study.effectiveDay,study)
      await studies.flush(owner,send,item=>item.bot===id&&item.kind==='optimization')
     }
    }
   }catch{console.warn('[hub] 同步未确认，保留本机记录',id)}
  }
 }finally{running.delete(dir)}
}

// Manual publication shares the weekly sync lock and optimistic version head.
export async function publishSelected(fund,owner,dir,expected,send,digest){
 const identity=fund?.identity,id=identity?.id
 if(!owner||owner==='chives'||identity?.ownerId!==owner||identity.legacy||identity.market||identity.parent||
   !/^[a-z][a-z0-9_]{1,31}$/.test(id)||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(owner))throw Error('只能发布本人创建的 Bot')
 if(running.has(dir))throw Error('正在同步，请稍后再试')
 running.add(dir)
 try{
  const pkg=fund.revisions.active()
  if(pkg.format!==2||pkg.id!==id||digest(pkg)!==expected)throw Error('版本已变化，请重新打开清单')
  const path=join(dir,'hub-'+owner+'-'+id)
  if(new SyncQueue(path+'.queue').pendingVersion(owner,id))throw Error('私仓还有未完成的同步，请先处理版本冲突')
  const file=path+'.state'
  const state=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{}
  const receipt=await send({pkg,digest:expected,base:state.head??(identity.restoredPrivate?identity.packageDigest:null),auto:false})
  state.head=receipt.hash
  state.lastPackage=fingerprint(pkg)
  writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600,flush:true})
  renameSync(file+'.tmp',file)
  return {status:receipt.pending?'pending':'published'}
 }finally{running.delete(dir)}
}
