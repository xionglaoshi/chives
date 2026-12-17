import {sendSeal,reveal,receiptOrders,makeSeal} from './seals.mjs'
import {saveBooks,orderBooks,collectOpening} from './opening-books.mjs'
import pg from 'pg'
import {userInfo} from 'node:os'
import {generateKeyPairSync,randomUUID,createHash} from 'node:crypto'
import {readFileSync,mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {repository} from './repository.mjs'
import {receive} from './receive.mjs'
import {sendExecutions} from './upload.mjs'
const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const host='/var/lib/'+user
const admin=new pg.Client({host,user,database:'postgres'})
const database='executions_'+randomUUID().replaceAll('-','')
await admin.connect()
await admin.query('create database '+database)
const pool=new pg.Pool({host,user,database,max:1})
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 const keys=generateKeyPairSync('ed25519')
 const market=repository(pool,keys.privateKey)
 const {rows:[actor]}=await pool.query("insert into users(subject,handle) values('trial','trial') returning *")
 const {rows:[device]}=await pool.query('insert into devices(owner_id) values($1) returning id',[actor.id])
 actor.device=device.id
 const id='demo_fund'
 await pool.query('insert into bots(owner_id,slug,ledger_device) values($1,$2,$3)',[actor.id,id,actor.device])
 const date='2026-12-16',now=new Date(date+'T09:30:05+08:00')
 const t={code:'600001.SH',side:'买入',at:now.toISOString(),shares:100,price:10,cost:5.01,status:'已成交',ruleVersion:'demo-v1/model-v2',privateNote:'exclude'}
 const dir=mkdtempSync(join(tmpdir(),'trades-')),identity={id,ownerId:actor.handle,accountId:randomUUID()}
 const fund={identity,paths:{fund:dir}}
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
 const signal='2026-12-15'
 Object.assign(t,{signal,budget:1100,quote:{quote_time:now.toISOString()}})
 const plan={id:identity.accountId,days:[{pending:[t,{...t,code:'600009.SH'}]}]}
 let sealed
 await sendSeal(plan,actor.handle,id,dir,new Date(date+'T09:28:10+08:00'),async item=>{
  sealed=item
  return {...item,accepted:true}
 })
 assert.equal(sealed.body.commitments.length,64)
 assert(!JSON.stringify(sealed).includes('600009.SH'))
 assert(!JSON.stringify(sealed).includes('600001.SH'))
 assert.equal(reveal(dir,identity.accountId,date,{...t,shares:0}),undefined)
 await assert.rejects(receive(pool,market,actor,{...sealed,key:'2000-01-01'}),/超时/)
 const state={id:identity.accountId,days:[],live:{date,trades:[{...t,shares:0},t]}}
 writeFileSync(join(dir,'account.json'),JSON.stringify({state,hash:hash(state)}))
 const sent=[]
 const send=async item=>{
  sent.push(item)
  return receive(pool,market,actor,item)
 }
 await Promise.all([1,2,3].map(()=>sendExecutions(fund,actor.handle,dir,send)))
 assert.equal(sent.length,1)
 const [event]=sent
 assert.equal(event.body.index,1)
 assert(!JSON.stringify(event).includes('exclude'))
 const first=await send(event)
 assert.deepEqual(await send(event),first)
 await pool.query("insert into bots(owner_id,slug,ledger_device) values($1,'other_fund',$2)",[actor.id,actor.device])
 for(const patch of [{bot:'other_fund'},{key:'2026-12-17'},{kind:'settlement'}])
  await assert.rejects(send({...event,...patch}),/原回执不符/)
 await pool.query("delete from bots where slug='other_fund'")
 console.log('PASS identical retry, rejected changed bot, day and kind')
 assert.equal((await send({...event,requestId:randomUUID()})).receivedAt,first.receivedAt)
 const fake=structuredClone(event)
 fake.body.trade.price=9
 await assert.rejects(send({...fake,digest:hash(fake.body),requestId:randomUUID()}))
 const zero={...event.body.trade,shares:0,price:null,fee:0,status:'未成交'}
 const day={date,cash:99899499,assets:99999499,due:0,actions:[],version:'demo-v1/model-v2',benchmark:3000,incomplete:false,
  trades:[zero,event.body.trade],positions:[{code:t.code,shares:100,close:10,bought:date,cost:1005.01}]}
 const reference={sessions:[{date,rules:['demo-v1/model-v2'],actionsChecked:true,actions:[],benchmark:3000,limitHits:[],
  closes:{[t.code]:10},executions:day.trades.filter(t=>t.shares).map(x=>({...x,time:+now,matched:true,receipt:'fixture'}))}]}
 const {saveVerified}=await import('./verify.mjs')
 const {rows:[account]}=await pool.query('select id from accounts')
 assert.equal(event.body.proof.budget,1100)
 await assert.rejects(receiptOrders(pool,account.id,date),/盘前留证/)
 await pool.query('insert into opening_seals(account_id,day,device_id,received_at,commitments) values($1,$2,$3,$4,$5)',
  [account.id,date,actor.device,new Date(date+'T09:28:10+08:00'),JSON.stringify(sealed.body.commitments)])
 const {rows:[second]}=await pool.query('insert into devices(owner_id) values($1) returning id',[actor.id])
 await pool.query('update bots set ledger_device=$1',[second.id])
 await assert.rejects(send(event),/未获账本授权/)
 await assert.rejects(receive(pool,market,{...actor,device:second.id},event),/原回执不符/)
 await assert.rejects(receive(pool,market,{...actor,device:second.id},{...event,requestId:randomUUID()}),/设备不符/)
 await pool.query('update bots set ledger_device=$1',[actor.device])
 console.log('PASS revoked grant and mismatched device rejected')
 const settle={...event,kind:'settlement',body:day,digest:hash(day),requestId:randomUUID()}
 const omitted={...day,cash:100000000,assets:100000000,trades:[],positions:[]}
 await assert.rejects(send({...settle,requestId:randomUUID(),body:omitted,digest:hash(omitted)}),/遗漏/)
 for(const patch of [{cost:1000},{bought:'2026-12-01'}]){
  const body={...day,positions:[{...day.positions[0],...patch}]}
  await assert.rejects(send({...settle,requestId:randomUUID(),body,digest:hash(body)}),/持仓成本或买入日期/)
 }
 assert.equal((await pool.query('select * from settlements')).rowCount,0)
 console.log('PASS false cost and backdated position rejected before storage')
 await send(settle)
 const stored=(await pool.query('select evidence from settlements')).rows[0].evidence
 assert.equal(stored.trades[0].code,'')
 const cleaned={...day,trades:stored.trades}
 await send({...settle,requestId:randomUUID(),body:cleaned,digest:hash(cleaned)})
 assert.equal((await send({...settle,body:cleaned,digest:hash(cleaned)})).digest,hash(cleaned))
 const changed={...cleaned,cash:cleaned.cash+1}
 await assert.rejects(send({...settle,requestId:randomUUID(),body:changed,digest:hash(changed)}),/结算冲突/)
 console.log('PASS legacy zero anonymized, clean replay accepted, cash drift rejected')
 const extra={...event.body,index:2}
 await assert.rejects(send({...event,requestId:randomUUID(),body:extra,digest:hash(extra)}),/冲突/)
 const engine=await import('./fund-execution.mjs')
 const quote={code:t.code,quote_time:now.toISOString(),price:10,prev_close:10,limit_up:11,limit_down:9,
  volume_shares:1000,order_book:{asks:[{price:10,shares:100}],bids:[{price:9.99,shares:100}]}}
 const prior='2026-12-15'
 Object.assign(reference.sessions[0],{prior,orders:[{code:t.code,side:t.side,at:t.at,receipt:'trusted-order',
  quote,held:0,available:0,cash:1000000,budget:1100,signal:prior}]})
 const db=await pool.connect()
 try{
  await db.query("update executions set received_at=$1",[new Date(+now+300000)])
  await assert.rejects(saveVerified(db,account.id,reference,engine),/时间异常/)
  assert.equal((await db.query('select * from rankings')).rowCount,0)
  await db.query('update executions set received_at=$1',[new Date(+now+2000)])
  await saveVerified(db,account.id,reference,engine)
  assert.equal((await db.query('select * from settlements where verified')).rowCount,1)
  assert.equal((await db.query("select * from rankings where board='nav'")).rowCount,1)
 }finally{db.release()}
 const {verifyAccounts}=await import('./verify-batch.mjs')
 await pool.query('update users set official=true,publish_allowed=true')
 await market.store(pool,actor.id,{id,name:'demo',introduction:'demo',release:'1.0.0',format:2,strategy:{botId:id,name:'demo',id:'demo',cadence:'daily'}},null,true)
 await pool.query(`update releases set published_at='2026-12-15'; update settlements set verified=false; delete from rankings`)
 {
  const {communityCatalog}=await import('./community-catalog.mjs')
  const db=await pool.connect()
  try{
   await db.query('begin')
   const query=which=>communityCatalog(db,keys.publicKey,which)
   const {rows:[prior]}=await db.query('select digest from releases')
   const strategy={botId:id,name:'demo',id:'demo',cadence:'daily',mechanical:{version:'v1'}}
   const issue=await market.store(db,actor.id,{id,name:'demo',introduction:'fixture',format:2,release:'1.1.0',strategy},prior.digest,true)
   const old=(await db.query('select id from releases where id<>$1',[issue.id])).rows[0].id
   await db.query("update releases set published_at='2026-12-16T09:28:01+08:00' where id=$1",[issue.id])
   assert.deepEqual(await query('queue'),[old])
   await db.query("update releases set published_at='2026-12-16T09:28:00+08:00' where id=$1",[issue.id])
   assert.deepEqual(await query('queue'),[issue.id])
   await db.query('savepoint carried')
   await db.query("insert into settlements(account_id,day,digest,verified,evidence) values($1,'2026-12-15','prior',true,$2)",
    [account.id,{positions:[{code:t.code,bought:'2026-12-15'}]}])
   await db.query(`update settlements set evidence=jsonb_set(evidence,'{positions}','[]') where not verified`)
   assert.deepEqual(await query('queue'),[old,issue.id])
   await db.query('rollback to carried')
   assert.deepEqual(await query('queue'),[issue.id])
   console.log('PASS publication cutoff, superseded version skipped, original version retained through liquidation')
   assert.deepEqual((await query(issue.id)).specs,[strategy])
   for(const sql of ['update bots set ledger_device=null','update users set disabled=true',
     'update releases set withdrawn_at=now()','update settlements set verified=true']){
    await db.query('savepoint revoked')
    await db.query(sql)
    assert.deepEqual(await query('queue'),[])
    await assert.rejects(query(issue.id),/无公开授权/)
    await db.query('rollback to revoked')
   }
   await db.query("update releases set signature='invalid'")
   await assert.rejects(query(issue.id),/签名/)
   console.log('PASS community archive consent, public release, signature, withdrawal, disabled, settled')
  }finally{await db.query('rollback');db.release()}
 }
 const snapshot={symbol:'000300',points:[[date,3000.003]]}
 const bars=async()=>new Map([[date,{close:10,high:11,low:9,volume:500}]])
 const distribution=[{first:date,last:date,records:[]}]
 const missing=await verifyAccounts(pool,snapshot,()=>assert.fail(),bars,engine)
 assert.match(missing[0].reason,/权益归档/)
 const pending=await verifyAccounts(pool,snapshot,()=>{throw Error('pending')},bars,engine,distribution,keys.publicKey)
 assert.equal(pending[0].verified,false)
 assert.equal((await pool.query('select * from rankings')).rowCount,0)
 const {signalKey}=await import('./eligibility.mjs')
 const trusted={key:signalKey({id:'demo',cadence:'daily'}),date:prior,target:null,codes:[t.code]}
 const verify=()=>verifyAccounts(pool,snapshot,account=>({account,...reference}),bars,engine,distribution,keys.publicKey,()=>trusted)
 await pool.query("update releases set published_at='2026-12-17'")
 assert.match((await verify())[0].reason,/当日有效/)
 await pool.query("update releases set published_at='2026-12-15'")
 reference.sessions[0].releaseDigest='b'.repeat(64)
 assert.match((await verify())[0].reason,/当日有效/)
 delete reference.sessions[0].releaseDigest
 await pool.query(`update versions set payload=payload||'{"name":"changed"}'::jsonb`)
 assert.match((await verify())[0].reason,/发行签名/)
 await pool.query(`update versions set payload=payload||'{"name":"demo"}'::jsonb`)
 console.log('PASS future release, wrong digest and altered signed package rejected')
 const orders=reference.sessions[0].orders
 assert.match((await verify())[0].reason,/独立盘口/)
 assert.equal(await saveBooks(pool,[quote],new Date(+now+61000)),0)
 assert.equal(await saveBooks(pool,[quote],now),1)
 assert.equal(await saveBooks(pool,[quote],now),0)
 assert.match((await verify())[0].reason,/独立盘口/)
 await pool.query('update opening_books set observed_at=stamp')
 const disputed={...quote,code:'600002.SH'}
 await saveBooks(pool,[disputed],now)
 await saveBooks(pool,[{...disputed,price:10.02}],now)
 await pool.query('update opening_books set observed_at=stamp')
 await assert.rejects(orderBooks(pool,[{...orders[0],code:disputed.code,quote:disputed}]),/冲突/)
 const {limitEvidence}=await import('./verify-batch.mjs')
 const checkLimit=(high,code=t.code)=>limitEvidence(pool,date,{[code]:high},[code])
 assert.deepEqual(await checkLimit(10.8),{limitHits:[],unresolved:[]})
 assert.deepEqual((await checkLimit(10.8,disputed.code)).unresolved,[disputed.code])
 assert.deepEqual(await checkLimit(11),{limitHits:[],unresolved:[t.code]})
 const touch=new Date(+now+5000)
 await saveBooks(pool,[{...quote,price:11,quote_time:touch.toISOString()}],touch)
 await pool.query('update opening_books set observed_at=stamp where stamp=$1',[touch])
 assert.deepEqual(await checkLimit(11),{limitHits:[{code:t.code,time:+touch}],unresolved:[t.code]})
 assert.deepEqual(await checkLimit(10.8),{limitHits:[],unresolved:[t.code]})
 await pool.query('delete from opening_books where stamp=$1',[touch])
 console.log('PASS automatic daily miss, high alone pending, timestamped hit, conflicting snapshot withheld')
 let probeTime=+now
 const coverage=await collectOpening(pool,null,{directory:async()=>[t.code,disputed.code],
  clock:()=>new Date(probeTime),sleep:async()=>{probeTime+=300000},read:async()=>[quote,disputed]})
 assert.equal(coverage.covered,1)
 assert.equal(coverage.observations,1)
 assert.equal(coverage.batches,1)
 console.log('PASS opening coverage excludes conflicts, counts eligible stored symbols')
 console.log('PASS missing, stale, duplicate and conflicting independent opening books')
 reference.sessions[0].orders=undefined
 assert.equal((await verify())[0].verified,false)
 reference.sessions[0].orders=orders
 quote.order_book.asks[0].price=10.01
 assert.equal((await verify())[0].verified,false)
 quote.order_book.asks[0].price=10
 quote.quote_time=new Date(+now+1).toISOString()
 assert.equal((await verify())[0].verified,false)
 quote.quote_time=now.toISOString()
 for(const [key,value] of [['cash',1000001],['held',100],['available',100]]){
  const old=orders[0][key]
  orders[0][key]=value
  assert.match((await verify())[0].reason,/委托前状态不符/)
  orders[0][key]=old
 }
 delete orders[0].cash
 delete orders[0].held
 delete orders[0].available
 console.log('PASS rejects false cash, shares and availability, derives state without client balance')
 orders[0].budget=500
 assert.equal((await verify())[0].verified,false)
 orders[0].budget=1100
 assert.equal((await pool.query('select * from rankings')).rowCount,0)
 console.log('PASS pre-matched flag alone, altered ask, future quote and insufficient budget rejected before ranking')
 orders[0].quoteTime=quote.quote_time
 delete orders[0].quote
 const proofOrders=await receiptOrders(pool,account.id,date)
 assert.equal(proofOrders.length,1)
 assert.equal(proofOrders[0].code,t.code)
 const original=await pool.query('select evidence from executions')
 await pool.query("update executions set evidence=jsonb_set(evidence,'{proof,budget}','1200')")
 await assert.rejects(receiptOrders(pool,account.id,date),/摘要/)
 await pool.query('update executions set evidence=$1',[original.rows[0].evidence])
 reference.sessions[0].orderSource='sealed-v1'
 delete reference.sessions[0].orders
 const replayedPlan={code:t.code,side:t.side,signal,budget:t.budget,ruleVersion:t.ruleVersion}
 for(const expected of [undefined,[],[replayedPlan,replayedPlan]]){
  reference.sessions[0].expectedFills=expected
  assert.match((await verify())[0].reason,/独立复算清单/)
 }
 for(const diff of [{budget:1200},{side:'卖出'},{code:'600002.SH'},{signal:date},{ruleVersion:'wrong'}]){
  reference.sessions[0].expectedFills=[{...replayedPlan,...diff}]
  assert.match((await verify())[0].reason,/独立策略复算/)
 }
 assert.equal((await pool.query('select * from rankings')).rowCount,0)
 reference.sessions[0].expectedFills=[replayedPlan]
 console.log('PASS independent plan required, omitted and extra fills, wrong side, code, signal, budget and rule rejected')
 console.log('PASS sealed order, undisclosed skipped order, wrong budget rejected, server-derived receipt')
 for(const diff of [{codes:[]},{date},{key:'wrong'},{target:prior}]){
  const result=await verifyAccounts(pool,snapshot,account=>({account,...reference}),bars,engine,distribution,keys.publicKey,()=>({...trusted,...diff}))
  assert.match(result[0].reason,/独立策略扫描/)
 }
 assert.equal((await pool.query('select * from rankings')).rowCount,0)
 console.log('PASS independent signal rejects wrong date, target, strategy and out-of-pool buy')
 {
  const auto=(signals=()=>trusted)=>verifyAccounts(pool,{...snapshot,points:[[prior,3000],...snapshot.points]},
   ()=>null,bars,engine,distribution,keys.publicKey,signals)
  assert.match((await auto())[0].reason,/整批委托/)
  const isolated=mkdtempSync(join(tmpdir(),'plan-'))
  let full
  await sendSeal({id:identity.accountId,days:[{pending:[t]}]},actor.handle,id,isolated,new Date(date+'T09:28:10+08:00'),async item=>{
   full=item.body.commitments
   return {...item,accepted:true}
  })
  const proof=reveal(isolated,identity.accountId,date,t)
  await pool.query('update opening_seals set commitments=$1',[JSON.stringify(full)])
  await pool.query('update executions set evidence=$1',[{...original.rows[0].evidence,proof}])
  assert.match((await auto(()=>undefined))[0].reason,/独立策略扫描/)
  const checked=await auto()
  assert.equal(checked[0].verified,true,checked[0].reason)
  assert.equal(checked[0].source,'sealed-complete')
  assert.equal((await pool.query("select * from rankings where board='nav'")).rowCount,1)
  await pool.query('update opening_seals set commitments=$1',[JSON.stringify(sealed.body.commitments)])
  await pool.query('update executions set evidence=$1',[original.rows[0].evidence])
  await pool.query('update settlements set verified=false; delete from rankings')
  console.log('PASS automated sealed match, skipped plan and missing independent signal rejected, NAV verified')
 }
 const accepted=await verify()
 assert.equal(accepted[0].verified,true,accepted[0].reason)
 const {rows:[{evidence}]}=await pool.query('select evidence from settlements')
 assert.equal(evidence.benchmark,3000)
 assert.equal(evidence.verifiedBenchmark,3000.003)
 assert.deepEqual(await verifyAccounts(pool,snapshot,()=>assert.fail(),bars),[])
 console.log('PASS missing evidence remains unranked, canonical benchmark, original retained, repeated batch skipped')
 {
  const dates=[date,'2026-12-17','2026-12-18','2026-12-21','2026-12-22']
  const sessions=structuredClone(reference.sessions)
  for(const [i,d] of dates.entries()){
   if(!i)continue
   const body={...day,date:d,trades:[]}
   await pool.query('insert into settlements(account_id,day,digest,evidence,verified) values($1,$2,$3,$4,false)',[account.id,d,hash(body),body])
   sessions.push({date:d,rules:[day.version],prior:dates[i-1],orders:[],limitHits:[]})
  }
  const replay=ids=>verifyAccounts(pool,{...snapshot,points:dates.map(d=>[d,3000.003])},id=>({account:id,sessions}),
   async()=>new Map(dates.map(d=>[d,{close:10,high:11,low:9,volume:500}])),engine,
   [{first:date,last:dates.at(-1),records:[]}],keys.publicKey,()=>trusted,undefined,ids)
  sessions[0].limitsPending=true
  const first=await replay([])
  assert.equal(first[0].verified,true,first[0].reason)
  const scores=async()=> (await pool.query('select board,score from rankings where as_of=$1 order by board',[dates.at(-1)])).rows
  const before=await scores()
  assert(before.some(r=>r.board==='nav')&&!before.some(r=>r.board==='limits'))
  assert.deepEqual(await replay([randomUUID()]),[])
  delete sessions[0].limitsPending
  sessions[4].limitHits=[{code:t.code,time:+now}]
  assert.match((await replay([account.id]))[0].reason,/涨停时序/)
  assert.deepEqual(await scores(),before)
  sessions[4].limitHits[0].time=Date.parse(dates[4]+'T10:10:00+08:00')
  const after=await replay([account.id])
  assert.equal(after[0].verified,true,after[0].reason)
  assert.equal(Number((await scores()).find(r=>r.board==='limits').score),1)
  assert.deepEqual((await scores()).filter(r=>r.board!=='limits'),before)
  assert.deepEqual(await replay([account.id]),[])
  await pool.query('delete from settlements where day>$1',[date])
  await pool.query('delete from rankings where as_of>$1',[date])
  console.log('PASS five sessions, late limit evidence, wrong date rollback, idempotent ranking')
 }
 const tomorrow='2026-12-17'
 const later={...day,date:tomorrow,trades:[],assets:99999399,positions:[{...day.positions[0],close:9.99}]}
 await send({...settle,key:tomorrow,requestId:randomUUID(),digest:hash(later),body:later})
 await pool.query("update releases set published_at='2026-12-16T08:00:00Z'; delete from rankings; update settlements set verified=false")
 snapshot.points.push([tomorrow,3000])
 distribution[0].last=tomorrow
 reference.sessions[0].prelaunch=true
 reference.sessions.push({date:tomorrow,rules:[day.version],prior:date,orders:[],limitHits:[],prelaunch:true})
 const launch=await verifyAccounts(pool,snapshot,account=>({account,...reference}),async()=>new Map([
  [date,{close:10,high:11,low:9,volume:500}],[tomorrow,{close:9.99,high:11,low:9,volume:500}]
 ]),engine,distribution,keys.publicKey)
 assert.equal(launch[0].verified,true,launch[0].reason)
 const {detail}=await import('./public.mjs')
 const release=(await pool.query('select * from releases')).rows[0]
 const visible=await detail(pool,release.id)
 assert.deepEqual(visible.days.map(d=>d.day),[tomorrow])
 assert.equal(visible.days[0].nav,later.assets/day.assets)
 const {assets,cash,due,actions}=visible.days[0]
 assert.deepEqual([assets,cash,due,actions],[later.assets,later.cash,later.due,[]])
 assert.equal(assets-cash-due,99900)
 assert.equal(visible.release,'1.0.0')
 assert.equal(visible.days[0].inRelease,true)
 const newer=await market.store(pool,actor.id,{id,name:'demo',introduction:'new',release:'1.1.0',format:2,
  strategy:{botId:id,name:'demo',id:'demo',cadence:'daily',nativeParameters:{ratio:2}}},release.digest,true)
 const viewNew=await detail(pool,newer.id)
 assert.equal(viewNew.release,'1.1.0')
 assert.equal(viewNew.days[0].inRelease,false)
 assert.equal(viewNew.days[0].nav,visible.days[0].nav)
 assert.equal((await detail(pool,release.id)).days[0].inRelease,true)
 console.log('PASS signed version split retains continuous NAV and excludes prior returns from new release')
 const score=(await pool.query("select score from rankings where board='nav'")).rows[0]
 assert(Math.abs(Number(score.score)-visible.days[0].nav)<1e-10)
 assert.equal(Number((await pool.query("select score from rankings where board='history'")).rows[0].score),-1)
 const originals=await pool.query('select evidence from settlements order by day')
 assert.equal(originals.rows[0].evidence.assets,day.assets)
 assert.equal(originals.rows[1].evidence.verifiedRelease,release.digest)
 assert.equal(originals.rows[1].evidence.prelaunch,false)
 console.log('PASS prelaunch retained privately, post-launch ranking matches detail, signed day cannot be hidden')
 const {ownerLibrary}=await import('./activity.mjs')
 await pool.query("insert into benchmark_archive(day,close) values($1,3000) on conflict do nothing",[date])
 const activity=async()=>(await ownerLibrary(pool,actor))[0].activity
 assert.deepEqual(await activity(),{day:date,sealed:true,received:true,verified:true,prelaunch:true,fills:1,positions:1})
 await pool.query("insert into benchmark_archive(day,close) values($1,3000)",[tomorrow])
 assert.deepEqual(await activity(),{day:tomorrow,sealed:false,received:true,verified:true,prelaunch:false,fills:0,positions:1})
 await pool.query("insert into benchmark_archive(day,close) values('2026-12-18',3000)")
 assert.equal((await activity()).received,false)
 await pool.query("update bots set ledger_device=null")
 assert.equal(await activity(),null)
 console.log('PASS owner activity distinguishes no fills, missing settlement, revoked consent')
 {
  const {consent}=await import('./cohort.mjs')
  const {rows:[clone]}=await pool.query("insert into users(subject,handle) values('other','other') returning *")
  clone.device=(await pool.query("insert into devices(owner_id,expires_at) values($1,now()+interval '1 day') returning id",[clone.id])).rows[0].id
  const requestId=randomUUID()
  await pool.query("insert into clones(request_id,owner_id,release_id,installed_at) values($1,$2,$3,'2026-12-15')",[requestId,clone.id,release.id])
  await consent(pool,clone,{requestId,enabled:true})
  const sample=(await pool.query('select grant_id from clone_consents')).rows[0].grant_id
  const body={date,version:'local_demo/executor-demo-v1/model-v2',cash:100000000,assets:100000000,due:0,actions:[],positions:[],trades:[],incomplete:false,benchmark:3000}
  const item={owner:clone.handle,bot:'local_demo',kind:'settlement',sample,requestId:randomUUID(),id:'fixture',key:date,digest:hash(body),body}
  await assert.rejects(receive(pool,market,{...clone,device:actor.device},item),/未授权/)
  const count=async table=>(await pool.query('select * from '+table)).rowCount
  const before=await count('rankings'),days=await count('settlements')
  await receive(pool,market,clone,item)
  const {communityCatalog}=await import('./community-catalog.mjs')
  const queued=()=>communityCatalog(pool,keys.publicKey,'queue')
  assert.deepEqual(await queued(),[release.id])
  await pool.query("update devices set revoked_at=now() where id=$1",[clone.device])
  assert.deepEqual(await queued(),[])
  await pool.query("update devices set revoked_at=null where id=$1",[clone.device])
  assert.deepEqual(await queued(),[release.id])
  console.log('PASS pending authorized sample selects original release after publisher upgrade')
  const check=digest=>verifyAccounts(pool,snapshot,account=>({account,sessions:[{date,rules:[body.version],releaseDigest:digest,orders:[],limitHits:[]}]}),bars,engine,distribution,keys.publicKey)
  assert.equal((await check(newer.digest))[0].verified,false)
  const autoSample=()=>verifyAccounts(pool,snapshot,()=>null,bars,engine,distribution,keys.publicKey)
  assert.match((await autoSample())[0].reason,/整批委托/)
  const cloneAccount=(await pool.query('select id from accounts where sample_grant=$1',[sample])).rows[0].id
  await pool.query('insert into opening_seals(account_id,day,device_id,received_at,commitments) values($1,$2,$3,$4,$5)',
   [cloneAccount,date,clone.device,new Date(date+'T09:28:10+08:00'),JSON.stringify(makeSeal({days:[]},date).commitments)])
  const automatic=await autoSample()
  assert.equal(automatic[0].verified,true,automatic[0].reason)
  assert.deepEqual(await queued(),[])
  assert.equal(await count('clone_verified_days'),1)
  assert.equal(await count('rankings'),before)
  await pool.query('update settlements set verified=false where account_id=$1',[cloneAccount])
  console.log('PASS automated empty plan needs timely seal, sample remains off public rankings')
  const ok=await check(release.digest)
  assert.equal(ok[0].verified,true,ok[0].reason)
  assert.equal(await count('clone_verified_days'),1)
  assert.equal(await count('rankings'),before)
  await consent(pool,clone,{requestId,enabled:false})
  assert.equal(await count('clone_verified_days'),0)
  assert.equal(await count('settlements'),days)
  await assert.rejects(receive(pool,market,clone,item),/未授权/)
  console.log('PASS sample device binding, signed version, isolated rankings, revoke and retry')
 }
 console.log('PASS concurrent projection, zero fills excluded, first receipt immutable, tamper rejected, late excluded, verified scores')
}finally{
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
