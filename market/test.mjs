import {audit,project} from './ledger.mjs'
import {metrics,rank} from './rank.mjs'
import assert from 'node:assert/strict'
import {test} from 'node:test'
test('到账只计一次，缺证、资金和持仓不符拒绝',()=>{
 const paid={stage:'paid',amount:66000,id:'1'}
 const day={date:'2026-12-17',cash:100066000,assets:100066000,actions:[{...paid,stage:'confirmed'},paid],trades:[],positions:[],due:0}
 assert.equal(audit([day])[0].dividends,660)
 for(const patch of [{incomplete:true},{cash:1},{actions:[...day.actions,paid]},{positions:[{code:'x'}]}])assert.throws(()=>audit([{...day,...patch}]))
 assert(!JSON.stringify(project({cash:1,equity:1,trades:[],positions:[],gaps:[],pending:['private']})).includes('private'))
})
test('短样本成立前按零收益、负年化、克隆人数破同分',()=>{
 const date='2026-12-16'
 const m=metrics([{date,nav:.99,assets:99000000}],date)
 assert(m.annual<0);for(const k of ['year','quarter','month','week','day'])assert.equal(m[k],.99-1)
 const a={id:'a',verified:true,year:.2,clones:1}
 assert.equal(rank([a,{...a,id:'b',clones:2},{...a,verified:false,year:2}])[0].id,'b')
})
import {SyncQueue,weeklySlot} from './sync.mjs'
import {signIn} from './login.mjs'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
test('跨周、重启、串号、回执冲突',async()=>{
 assert.equal(weeklySlot(new Date('2026-12-13T11:59Z')),'2026-12-06')
 assert.equal(weeklySlot(new Date('2026-12-13T12:00Z')),'2026-12-13')
 const file=mkdtempSync(tmpdir()+'/chives-test-')+'/queue'
 let q=new SyncQueue(file),requestId
 q.add('one','a','version','1',{v:1})
 await assert.rejects(q.flush('one',async item=>{requestId=item.requestId;return {}}))
 q=new SyncQueue(file)
 await q.flush('two',()=>assert.fail())
 await q.flush('one',item=>{assert.equal(item.requestId,requestId);return {...item,accepted:true}})
 q.add('one','a','version','1',{v:1})
 await q.flush('one',()=>assert.fail())
})
test('未配置和伪造回调均不能登录',async()=>{
 await assert.rejects(signIn({}),/尚未配置/)
 let status
 await assert.rejects(signIn({issuer:'https://example.org',clientId:'test',hub:'https://example.org',timeout:350,
  openBrowser:async url=>{const q=new URL(url).searchParams;assert.equal(q.get('code_challenge_method'),'S256')
  status=(await fetch(q.get('redirect_uri')+'?state=wrong')).status}}),/超时/)
 assert.equal(status,400)
})
import {verifySeries} from './verify.mjs'
test('独立核验、涨停先后与去重、空仓不能参加稳健榜',()=>{
 const sessions=[],days=[]
 for(let i=0;i<90;i++){
  const date=new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10)
  const t={code:'a',side:'买入',at:'09:30',shares:100,fee:0,price:10,status:'ok'}
  const held=i>=85
  days.push({date,version:'v',cash:100000000-(held?100000:0),assets:100000000,benchmark:3000,trades:i===85?[t]:[],
   positions:held?[{code:'a',close:10,shares:100,cost:1000,bought:'2026-03-27'}]:[],due:0,actions:[]})
  sessions.push({date,rules:['v'],benchmark:3000,actions:[],actionsChecked:true,executions:i===85?[{...t,time:10,matched:true,receipt:'ts'}]:[],
   closes:{a:10},limitHits:i===85?[{code:'a',time:9}]:[]})
 }
 const run=()=>verifySeries(days,{sessions})
 assert.equal(run().limits,0)
 assert.equal(run().defense,null)
 sessions.at(-1).limitHits.push({code:'a',time:15},{code:'a',time:16})
 assert.equal(run().limits,1)
 sessions.at(-1).limitsPending=true
 assert.equal(run().limits,null)
 delete sessions.at(-1).limitsPending
 sessions.at(-1).closes.a=11
 assert.throws(run,/估值/)
})

import {syncFunds} from './upload.mjs'
test('断网重启后撤销账本授权，私有备份继续但不补传结算',async()=>{
 const dir=mkdtempSync(tmpdir()+'/chives-consent-')
 const q=new SyncQueue(dir+'/hub-one-demo.queue')
 q.add('one','demo','settlement','2026-12-16',{cash:1})
 await assert.rejects(q.flush('one',async()=>{throw Error('offline')}))
 const calls=[]
 const fund={identity:{ownerId:'one',id:'demo'},revisions:{active:()=>({id:'demo',format:2})}}
 await syncFunds(new Map([['demo',fund]]),{ownerId:'one',privateSync:true,ledgerBots:[]},dir,new Date(),async item=>{
  calls.push(item.kind)
  return {...item,accepted:true,head:'private'}
 })
 assert.deepEqual(calls,['version'])
})

import {createHash as accountHash} from 'node:crypto'
import {writeFileSync as writeAccount} from 'node:fs'
test('重建同名账户不补传旧账户断网队列',async()=>{
 const dir=mkdtempSync(tmpdir()+'/chives-reset-')
 const fund={identity:{ownerId:'one',id:'demo',accountId:'old'},paths:{fund:dir}}
 const config={ownerId:'one',privateSync:false,ledgerBots:['demo']}
 const run=async (date,send)=>{
  const state={id:fund.identity.accountId,days:[{date,cash:100,equity:100,positions:[],trades:[],gaps:[]}]}
  writeAccount(dir+'/account.json',JSON.stringify({state,hash:accountHash('sha256').update(JSON.stringify(state)).digest('hex')}))
  await syncFunds(new Map([['demo',fund]]),config,dir,new Date(),send)
 }
 const calls=[]
 await run('2026-12-15',async item=>{calls.push(item.key);throw Error('offline')})
 fund.identity.accountId='new'
 await run('2026-12-16',async item=>{calls.push(item.key);return {...item,accepted:true}})
 assert.deepEqual(calls,['2026-12-15','2026-12-16'])
})

import {verifyReceipts} from './verify.mjs'
test('成交留证须逐笔完整，超时、倒签、重复或改价不得计分',()=>{
 const t={code:'600001.SH',shares:100,at:'2026-12-16T01:30:00Z',price:10}
 const day={date:'2026-12-16',trades:[t]}
 const receipt={evidence:{date:day.date,index:0,trade:t},received_at:new Date(Date.parse(t.at)+120000)}
 verifyReceipts([day],[receipt])
 assert.throws(()=>verifyReceipts([day],[]),/未留证/)
 assert.throws(()=>verifyReceipts([],[receipt]),/遗漏/)
 assert.throws(()=>verifyReceipts([day],[receipt,receipt]),/重复/)
 assert.throws(()=>verifyReceipts([{...day,trades:[{...t,price:11}]}],[receipt]),/改写/)
 for(const delay of [-1,120001])assert.throws(()=>verifyReceipts([day],[{...receipt,received_at:new Date(Date.parse(t.at)+delay)}]),/时间异常/)
})

import {independentPrices,parseBars} from './reference.mjs'
test('按服务器基准核验，允许分位舍入及空值，拒绝明显偏差及缺失交易日',async()=>{
 const date='2026-12-16',snapshot={symbol:'000300',points:[[date,3995.203]]}
 const d={date,version:'v',cash:100000000,assets:100000000,benchmark:3995.2,trades:[],positions:[],due:0,actions:[]}
 const [price]=await independentPrices([d],snapshot)
 const reference={sessions:[{...price,rules:['v'],actionsChecked:true,actions:[],executions:[],limitHits:[]}]}
 assert.equal(verifySeries([d],reference).nav,1)
 assert.equal(d.benchmark,3995.2)
 assert.equal(verifySeries([{...d,benchmark:undefined}],reference).nav,1)
 assert.throws(()=>verifySeries([{...d,benchmark:3995.21}],reference),/基准/)
 await assert.rejects(independentPrices([{...d,date:'2026-12-14'},d],
  {...snapshot,points:[['2026-12-14',3998],['2026-12-15',3991],...snapshot.points]}),/交易日/)
})
test('未复权收盘与成交区间核对，拒绝复权替代与越界价格',async()=>{
 const date='2026-12-16',code='000001.SZ'
 const prices={symbol:'000300',points:[[date,3995.203]]}
 const raw=[[date,'10','11','12','9','1234']]
 const fetch=async()=>parseBars({code:0,data:{sz000001:{day:raw}}},code)
 const day={date,positions:[{code,close:11}],trades:[{code,shares:100,price:10}]}
 assert.equal((await independentPrices([day],prices,fetch))[0].closes[code],11)
 assert.throws(()=>parseBars({code:0,data:{sz000001:{qfqday:raw}}},code))
 day.trades[0].price=13
 await assert.rejects(independentPrices([day],prices,fetch),/成交/)
 day.positions[0].close=10
 await assert.rejects(independentPrices([day],prices,fetch),/收盘/)
})

import {activeStudy,changes} from './history.mjs'
test('仅提取生效且回放完整的同区间数值，不同步草案或对话',()=>{
 const entry={id:'study',receipt:'receipt',effectiveDay:'2026-01-02'}
 const strategy={nativeParameters:{volumeRatio:1.25}},pkg={strategy,persona:'private'}
 const run={from:'2025-01-01',through:'2025-12-31',complete:true,settledDays:252,requestedDays:252,
  metrics:{annualized:.15,maximumDrawdown:.1,cumulativeReturn:.15,completedSales:10,winRate:.5,note:'private'}}
 const revisions={history:()=>[entry],get:()=>({package:pkg,reason:'private'}),active:()=>pkg,
  readReplay:()=>({from:run.from,through:run.through,status:'verified',comparison:{baseline:run,proposal:run}})}
 const result=activeStudy(revisions)
 assert.equal(result.after.winRate,.5)
 assert(!JSON.stringify(result).includes('private'))
 assert.equal(activeStudy({...revisions,history:()=>[]}),undefined)
 assert.equal(activeStudy({...revisions,active:()=>({strategy:{}})}),undefined)
 assert.equal(activeStudy({...revisions,readReplay:()=>({status:'partial'})}),undefined)
 assert.deepEqual(changes({...strategy,reason:'private'},strategy),[])
})
test('用量授权独立于账本，同日重新授权不复用旧回执',async()=>{
 const dir=mkdtempSync(tmpdir()+'/chives-usage-')
 const state={id:'account',days:[]}
 writeAccount(dir+'/account.json',JSON.stringify({state,hash:accountHash('sha256').update(JSON.stringify(state)).digest('hex')}))
 const fund={identity:{ownerId:'one',id:'demo',accountId:state.id,instanceId:'local'},paths:{fund:dir}}
 const sent=[]
 const run=grant=>syncFunds(new Map([['demo',fund]]),{ownerId:'one',privateSync:false,ledgerBots:['demo'],
   usageBots:grant?['demo']:[],grantsByBot:{demo:grant}},dir,new Date(),async item=>{
    sent.push(item.body.grant)
    return {...item,accepted:true}
   },id=>{assert.equal(id,'local');return {through:'2026-12-15',calls:1}})
 for(const grant of [null,'first','first',null,'second'])await run(grant)
 assert.deepEqual(sent,['first','second'])
})

import {mergeBenchmark} from './reference.mjs'
test('滚动基准保留初值，缺日、回退、改价或断档不得覆盖',()=>{
 const old=[['2026-12-10',4000],['2026-12-11',4001],['2026-12-14',4002]]
 const next=['2026-12-15',4003]
 const merge=points=>mergeBenchmark(old,{symbol:'000300',points})
 assert.deepEqual(merge([['2026-12-11',4001.01],old[2],next]),[...old,next])
 assert.deepEqual(merge(old),old)
 for(const rows of [[old[1],next],[old[1]],[next],[['2026-12-14',4010],next],[old[2],['2026-12-19',1]]])
  assert.throws(()=>merge(rows))
})
test('跨年 900 个交易日按年取价，首日缺价拒绝整段',async()=>{
 const code='000001.SZ',days=[]
 for(let t=Date.UTC(2021,0,1);days.length<900;t+=86400000){
  const d=new Date(t)
  if(![0,6].includes(d.getUTCDay()))days.push({date:d.toISOString().slice(0,10),trades:[],positions:[{code,close:10}]})
 }
 const snapshot={symbol:'000300',points:days.map(d=>[d.date,3000])}
 const load=async(_,from,to)=>{
  assert.equal(from.slice(0,4),to.slice(0,4))
  return new Map(days.filter(d=>d.date>=from&&d.date<=to).map(d=>[d.date,{close:10}]))
 }
 assert.equal((await independentPrices(days,snapshot,load)).length,900)
 await assert.rejects(independentPrices(days,snapshot,async(...args)=>{
  const rows=await load(...args);rows.delete(days[0].date);return rows
 }),/收盘/)
})

test('按成交重算买入日期和含费成本，送转解锁不重复增股，部分卖出按剩余股数摊成本',()=>{
 const bought='2026-12-10',code='000001.SZ'
 const buy={code,side:'买入',shares:200,price:10,fee:501}
 const sell={code,side:'卖出',shares:100,price:10,fee:600}
 const grant={id:'distribution',stage:'shares-pending',code,shares:100,amount:0}
 const day=(date,cash,shares,cost,trades,actions=[])=>({date,cash,assets:cash+shares*1000,due:0,
  trades,actions,positions:shares?[{code,bought,shares,cost,close:10}]:[]})
 const first=day(bought,99799499,200,2005.01,[buy])
 const partial=day('2026-12-11',99898899,200,1336.67,[sell],[grant])
 const unlock=day('2026-12-14',99998299,100,668.34,[sell],[{...grant,stage:'shares-credited'}])
 const exit=day('2026-12-15',100097699,0,0,[sell])
 const history=[first,partial,unlock,exit]
 assert.equal(audit(history).at(-1).cash,exit.cash)
 for(const edit of [{cost:1336.68},{bought:'2026-12-09'}]){
  const changed=structuredClone(history)
  Object.assign(changed[1].positions[0],edit)
  assert.throws(()=>audit(changed),/持仓成本或买入日期/)
 }
 function awaitInvalid(rows,message){assert.throws(()=>audit(rows),message)}
 assert.throws(()=>audit([first,partial,{...unlock,actions:[],trades:[{...sell,shares:200}]}]),/可卖股份/)
 assert.throws(()=>audit([first,partial,{...unlock,actions:[...unlock.actions,...unlock.actions]}]),/解锁/)
 assert.throws(()=>audit([{...first,trades:[buy,sell]}]),/可卖股份/)
 assert.throws(()=>audit([{...first,trades:[{...buy,shares:200000}]}]),/成交时资金不足/)
})

import {checkDistributions,collectDistributions} from './distributions.mjs'
test('两报告期同日分配合计，按登记日仓位计息，除权后卖出不影响到账',async()=>{
 const code='300760.SZ',record='2026-05-27',ex='2026-05-28'
 const rows=['2025-12-31','2026-03-31'].map((report,i)=>({REPORT_DATE:report,SECUCODE:code,
  EQUITY_RECORD_DATE:record,EX_DIVIDEND_DATE:ex,NOTICE_DATE:'2026-05-20',ASSIGN_PROGRESS:'实施分配',PRETAX_BONUS_RMB:i?12.5:3.1}))
 const get=data=>collectDistributions(record,'2026-05-29',async()=>Response.json({code:0,success:true,result:{pages:1,count:2,data}}))
 const archive=await get(rows)
 const event={id:code+'@'+ex,code,stage:'confirmed',shares:100,amount:15600}
 const days=[{date:record,positions:[{code,shares:100}],actions:[]},{date:ex,positions:[],actions:[event]},
  {date:'2026-05-29',positions:[],actions:[{...event,stage:'paid'}]}]
 checkDistributions(days,[archive])
 assert.throws(()=>checkDistributions(days,[]),/覆盖/)
 assert.throws(()=>checkDistributions(days.map(d=>({...d,actions:[]})),[archive]),/遗漏/)
 assert.throws(()=>checkDistributions(days.slice(1),[archive]),/登记日/)
 event.amount=12500
 assert.throws(()=>checkDistributions(days,[archive]),/金额/)
 await assert.rejects(get([rows[0],rows[0]]),/重复/)
 await assert.rejects(get(rows.slice(1)),/分页/)
})

import {noticeEvents} from './distributions.mjs'
test('红利到账和股份解锁按独立日期核对，不允许提前、遗漏或重复',async()=>{
 const code='000001.SZ',id=code+'@2026-05-28'
 const action={id,code,cashPerShare:.1,stockPerShare:.2,exDate:'2026-05-28',paymentDate:'2026-05-29',listingDate:'2026-06-01'}
 const confirm={id,code,amount:1000,shares:100,stage:'confirmed'}
 const pending={id,code,amount:0,shares:20,stage:'shares-pending'}
 const days=[{date:action.exDate,actions:[pending,confirm]},{date:action.paymentDate,actions:[{...confirm,stage:'paid'}]},
  {date:action.listingDate,actions:[{...pending,stage:'shares-credited'}]}]
 const run=()=>noticeEvents(days,[{shares:100}],async()=>action)
 assert.deepEqual(await run(),days.map(d=>d.actions))
 days[0].actions.push(days[1].actions[0])
 await assert.rejects(run(),/不符/)
 days[0].actions.pop()
 days[2].actions=[]
 await assert.rejects(run(),/缺少/)
})

import {replayOrders} from './matching.mjs'
test('独立委托按开盘前持股和除权价核对，未上市股不可卖，红利收盘后入账',()=>{
 const code='600001.SH'
 const engine={lot:()=>({}),verifiedBook:()=>true,matchOpening:(_q,_l,sell,held,cash,available)=>{
  const shares=sell?available:100
  return {fill:{gross:shares*10,fees:5,shares,averagePrice:10,unfilledShares:0}}
 }}
 const days=['2026-12-14','2026-12-15','2026-12-16'].map((date,i)=>{
  const prior='2026-12-'+(11+(i?2+i:0)),at=date+'T09:30:05+08:00'
  const quote={code,quote_time:at,price:10,prev_close:i===1?8.25:10,limit_up:11,limit_down:7,volume_shares:10000}
  return {date,prior,actionsChecked:true,actions:[],closes:{[code]:10},orders:[{code,signal:prior,at,receipt:String(i),
   side:i?'卖出':'买入',budget:1100,quote}]}
 })
 const e={id:'one',code,shares:20,stage:'shares-pending'}
 days[1].terms=[{code,exDate:days[1].date,cashPerShare:.1,stockPerShare:.2}]
 days[1].actions=[e,{stage:'paid',amount:1000}]
 days[2].actions=[{...e,stage:'shares-credited'}]
 const result=replayOrders(days,engine)
 assert.deepEqual(result.map(d=>d.executions[0].shares),[100,100,20])
 assert.deepEqual(result.map(d=>d.closingCash),[99899500,100000000,100019500])
 days[1].orders[0].cash=999005
 assert.throws(()=>replayOrders(days,engine),/cash/)
 delete days[1].orders[0].cash
 days[1].orders[0].available=120
 assert.throws(()=>replayOrders(days,engine),/available/)
})

import {makeSeal,sendSeal,reveal,commitment} from './seals.mjs'
test('开盘前只发送固定长度随机摘要，重试一致，成交后不能替换方向及预算',async()=>{
 const dir=mkdtempSync(tmpdir()+'/private-seal-')
 const t={code:'000001.SZ',side:'买入',signal:'2026-12-15',budget:1100,ruleVersion:'v1',reason:'本地私有'}
 const account={id:'demo',days:[{pending:[t]}]}
 const date='2026-12-16'
 const run=at=>sendSeal(account,'trial','demo',dir,new Date(date+'T'+at+':00+08:00'),async item=>{
  calls.push(item)
  return {...item,accepted:true}
 })
 const calls=[]
 await run('09:27');await run('09:28');await run('09:29');await run('09:30')
 assert.equal(calls.length,2)
 assert.deepEqual(calls[0],calls[1])
 assert.equal(calls[0].body.commitments.length,64)
 assert(!JSON.stringify(calls).includes('000001.SZ'))
 assert(!JSON.stringify(calls).includes('本地私有'))
 const trade={...t,shares:100,quote:{quote_time:'2026-12-16T09:30:00+08:00'}}
 const proof=reveal(dir,'demo',date,trade)
 assert(calls[0].body.commitments.includes(commitment(date,trade,proof.nonce)))
 for(const patch of [{shares:0},{side:'卖出'},{budget:1200},{ruleVersion:'v2'}])
  assert.equal(reveal(dir,'demo',date,{...trade,...patch}),undefined)
 assert.notDeepEqual(makeSeal(account,date).commitments,calls[0].body.commitments)
})

test('日终只保留未成交占位，后续成交索引不变',()=>{
 const skipped={shares:0,code:'600009.SH',side:'买入',at:'secret',status:'secret',ruleVersion:'secret',cost:0}
 const fill={...skipped,shares:100,code:'600001.SH',at:'09:30',status:'已成交',ruleVersion:'v',price:10}
 const day=project({cash:1,equity:1,trades:[skipped,fill],positions:[],gaps:[]})
 assert(!/600009|secret/.test(JSON.stringify(day)))
 assert.equal(day.trades[0].shares,0)
 assert.equal(day.trades[1].code,fill.code)
})

test('旧日结离线积压重启后先匿名再发送，保留请求号和成交顺序',async()=>{
 const file=mkdtempSync(tmpdir()+'/old-queue-')+'/ledger'
 const hash=x=>accountHash('sha256').update(JSON.stringify(x)).digest('hex')
 const body={trades:[{code:'secret',shares:0,status:'secret'},{code:'600001.SH',shares:100}]}
 const item={owner:'one',bot:'demo',kind:'settlement',key:'2026-12-16',requestId:'stable',body,digest:hash(body)}
 item.id=JSON.stringify([item.owner,item.bot,item.kind,item.key])
 writeAccount(file,JSON.stringify({pending:[item],sent:{}}))
 await assert.rejects(new SyncQueue(file).flush('one',async()=>{throw Error('offline')}),/offline/)
 const q=new SyncQueue(file)
 q.add('one','demo','settlement',item.key,body)
 let count=0
 await q.flush('one',x=>{
  count++
  assert(!JSON.stringify(x).includes('secret'))
  assert.equal(x.requestId,'stable')
  assert.equal(x.digest,hash(x.body))
  assert.deepEqual(x.body.trades[1],body.trades[1])
  return {...x,accepted:true}
 })
 assert.equal(count,1)
 body.trades[1].shares=200
 writeAccount(file,JSON.stringify({pending:[item],sent:{}}))
 assert.throws(()=>new SyncQueue(file),/摘要不符/)
})

test('首发前盈亏仅用于核对期初资产，不能增加参榜天数或覆盖首发后亏损',()=>{
 const days=[],sessions=[]
 for(let i=0;i<6;i++){
  const date='2026-12-1'+i,amount=i===0?10000000:0
  const actions=amount?['confirmed','paid'].map(stage=>({stage,id:'a',amount})):[]
  const trade={code:'a',side:'买入',shares:100,price:10,fee:0,status:'ok',at:'09:30'}
  days.push({date,version:'v',cash:i?109900000:110000000,assets:i?109990000:110000000,due:0,
   actions,trades:i===1?[trade]:[],positions:i?[{code:'a',close:9,shares:100,cost:1000,bought:'2026-12-11'}]:[]})
  sessions.push({date,rules:['v'],prelaunch:i===0,benchmark:3000,actions,actionsChecked:true,limitHits:[],
   executions:i===1?[{...trade,time:10,matched:true,receipt:'test'}]:[],closes:{a:9}})
 }
 const run=()=>verifySeries(days,{sessions})
 assert.equal(run().nav,109990000/110000000)
 assert(run().history<0&&run().annual<0&&run().drawdown>0)
 assert.equal(verifySeries(days.slice(0,5),{sessions:sessions.slice(0,5)}).week,run().nav-1)
 assert.throws(()=>verifySeries(days.slice(0,1),{sessions:sessions.slice(0,1)}),/连续/)
 sessions[3].prelaunch=true
 assert.throws(run,/连续/)
 sessions[3].prelaunch=false
 sessions[0].actionsChecked=false
 assert.throws(run,/证据/)
})

test('私仓版本失败时仍独立上传已授权日结',async()=>{
 const dir=mkdtempSync(tmpdir()+'/private-conflict-')
 const state={id:'acct',days:[{date:'2026-12-16',cash:100,equity:100,positions:[],trades:[],gaps:[]}]}
 writeAccount(dir+'/account.json',JSON.stringify({state,hash:accountHash('sha256').update(JSON.stringify(state)).digest('hex')}))
 const fund={identity:{ownerId:'one',id:'demo',accountId:'acct'},paths:{fund:dir},revisions:{active:()=>({id:'demo',format:2}),history:()=>[]}}
 const sent=[]
 await syncFunds(new Map([['demo',fund]]),{ownerId:'one',privateSync:true,ledgerBots:['demo']},dir,new Date('2026-12-16T12:00Z'),async item=>{
  sent.push(item.kind)
  if(item.kind==='version')throw Error('版本冲突')
  return {...item,accepted:true}
 })
 assert.deepEqual(sent,['version','settlement'])
})

test('克隆须本机账户与远端同时授权，只发账本，重授独立同步',async()=>{
 const dir=mkdtempSync(tmpdir()+'/clone-sync-')
 const state={id:'acct',days:[{date:'2026-12-16',cash:100,equity:100,positions:[],trades:[],gaps:[],notes:'secret'}]}
 writeAccount(dir+'/account.json',JSON.stringify({state,hash:accountHash('sha256').update(JSON.stringify(state)).digest('hex')}))
 const fund={identity:{ownerId:'one',id:'demo',accountId:'acct',market:true,requestId:'rid'},paths:{fund:dir}}
 const sent=[]
 const run=(grant,account)=>syncFunds(new Map([['demo',fund]]),{ownerId:'one',privateSync:true,ledgerBots:['demo'],
  sampleGrants:{rid:grant},sampleAllowed:(id,a)=>id==='rid'&&a===account},dir,new Date('2026-12-16T12:00Z'),async item=>{
  assert.ok(!JSON.stringify(item).includes('secret'))
  sent.push([item.kind,item.sample])
  return {...item,accepted:true}
 })
 await run('one','old')
 await run(null,'acct')
 await run('one','acct')
 await run('one','acct')
 await run('one',null)
 await run('two','acct')
 assert.deepEqual(sent,[['settlement','one'],['settlement','two']])
})

test('周同步跨年离线补传、回执丢失重试及本机时钟回拨',async t=>{
 const {rmSync}=await import('node:fs')
 const dir=mkdtempSync(tmpdir()+'/hub-clock-')
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 let version=1
 const id='clock_fund',fund={identity:{ownerId:'one',id},revisions:{active:()=>({format:2,id,version})}}
 const calls=[]
 const tick=(time,drop=false)=>syncFunds(new Map([[id,fund]]),{ownerId:'one',privateSync:true,ledgerBots:[]},dir,
  new Date(time+'+08:00'),async item=>{
   calls.push(item)
   if(drop)throw Error('offline')
   return {accepted:true,requestId:item.requestId,digest:item.digest,head:String(item.body.pkg.version).repeat(64)}
  })
 await tick('2026-12-27T19:59')
 version++
 await tick('2027-01-02T09:00',true)
 await tick('2027-01-02T09:01')
 assert.deepEqual(calls[1],calls[2])
 assert.equal(calls[1].key,'2026-12-27')
 version++
 await tick('2026-12-26T12:00')
 await tick('2027-01-03T19:59')
 assert.equal(calls.length,3)
 await tick('2027-01-03T20:00')
 assert.equal(calls[3].body.base,'2'.repeat(64))
 assert.equal(calls[3].body.pkg.version,3)
 await tick('2027-01-31T22:00')
 assert.equal(calls.length,4)
})

test('攻守兼备严格核对90期、60期持仓、30%仓位、5%收益和实际买入',()=>{
 const days=Array.from({length:90},(_,i)=>({
  date:new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10),
  nav:i<30?1:i<60?1.1:1.05,exposure:i<30?0:.45,
  trades:i===30?[{side:'买入',shares:100}]:[]
 }))
 const score=(rows=days)=>metrics(rows,rows.at(-1).date).defense
 assert.equal(score(),1-1.05/1.1)
 assert.equal(score(days.slice(1)),null)
 assert.equal(score(days.map(d=>({...d,exposure:0,trades:[]}))),null)
 assert.equal(score(days.map((d,i)=>({...d,exposure:i<31?0:.6}))),null)
 assert.equal(score(days.map(d=>({...d,exposure:d.exposure?0.44999999:0}))),null)
 assert.equal(score(days.map(d=>({...d,trades:[{side:'买入',shares:0}]}))),null)
 assert.equal(score(days.map((d,i)=>i===89?{...d,nav:1.04999999}:d)),null)
})

test('涨停时序只要求五日内买入后的持仓区间，同刻买入或清仓不计命中',()=>{
 const days=[],sessions=[]
 for(let i=0;i<5;i++){
  const date='2026-12-'+(14+i),held=i===2
  const trades=i===2||i===3?[{code:'a',side:held?'买入':'卖出',at:'09:30',shares:100,fee:0,price:10,status:'ok'}]:[]
  days.push({date,version:'v',cash:100000000-(held?100000:0),assets:100000000,trades,
   positions:held?[{code:'a',close:10,shares:100,cost:1000,bought:date}]:[],due:0,actions:[]})
  sessions.push({date,rules:['v'],benchmark:3000,actions:[],actionsChecked:true,
   executions:trades.map(t=>({...t,time:10,remaining:held?100:0,matched:true,receipt:'ts'})),
   closes:{a:10},limitHits:[{code:'a',time:10}]})
 }
 const score=()=>verifySeries(days,{sessions}).limits
 assert.equal(score(),0)
 sessions[0].limitsPending=sessions[4].limitsPending=true
 assert.equal(score(),0)
 sessions[2].unresolved=['a']
 assert.equal(score(),null)
 sessions[3].limitHits[0].time=9
 assert.equal(score(),1)
 sessions[2].limitsPending=true
 assert.equal(score(),null)
 for(const d of days){d.positions=[];d.trades=[];d.cash=d.assets}
 for(const s of sessions){s.executions=[];s.limitsPending=false}
 assert.equal(score(),null)
})

import {collectOpening} from './opening-books.mjs'
test('开盘目录失败退避，批次超时不中断其他标的，下一轮优先补缺，按数据库回读计覆盖',async()=>{
 let time=Date.parse('2026-12-17T09:34:56+08:00'),tries=0
 const codes=Array.from({length:102},(_,i)=>String(i)),batches=[]
 const db={query:async sql=>sql.startsWith('insert')?{rowCount:1}:{rows:[{covered:99,observations:105}]}}
 const report=await collectOpening(db,null,{
  clock:()=>new Date(time),sleep:async ms=>{time+=ms},
  directory:async()=>{if(!tries++)throw Error('timeout');return codes},
  read:async batch=>{
   batches.push(batch)
   if(batches.length===1)throw Error('timeout')
   return batch.slice(0,-1).map(code=>({code,quote_time:new Date(time).toISOString()}))
  }})
 assert.equal(report.directoryFailures,1)
 assert.equal(report.failed,1)
 assert.equal(report.partial,3)
 assert.equal(report.covered,99)
 assert.equal(report.batches,4)
 assert.deepEqual(batches[1],['100','101'])
 assert.deepEqual(batches[3],['101','100'])
})
test('开盘目录持续不可用，窗口结束停止请求',async()=>{
 let time=Date.parse('2026-12-17T09:34:58+08:00'),tries=0
 await assert.rejects(collectOpening(null,null,{clock:()=>new Date(time),sleep:async ms=>{time+=ms},
  directory:async()=>{tries++;throw Error('offline')}}),/未在开盘窗口/)
 assert.equal(tries,1)
})

import {supportedIssuer} from './opening-books.mjs'
test('独立核验目录包含沪市 689 存托凭证，不扩至其他品种',()=>{
 for(const [code,category,expected] of [
  ['689009','CDR',true],['600000','A股',true],['920001','A股',true],
  ['688001','CDR',false],['689009','基金',false],['68909','CDR',false],
  ['6890090','CDR',false],[689009,'CDR',false],['','A股',false],
 ])assert.equal(supportedIssuer({code,category}),expected)
})

test('手动发布只发送本人当前版本，拒绝克隆、官方、跨账号及过期选择',async()=>{
 const {publishSelected}=await import('./upload.mjs')
 const {mkdtempSync,rmSync}=await import('node:fs')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=mkdtempSync(join(tmpdir(),'publish-'))
 try{
  const identity={id:'my_fund',ownerId:'author'}
  const pkg={id:'my_fund',format:2}
  const fund={identity,revisions:{active:()=>pkg},privateAccount:{cash:100}}
  const requests=[]
  const publish=(f,hash='abc')=>publishSelected(f,'author',dir,hash,async command=>{
   requests.push(command)
   return {pending:true,hash:'accepted'}
  },()=> 'abc')
  for(const change of [{legacy:true},{parent:{}},{market:{}},{ownerId:'other'}])
   await assert.rejects(publish({...fund,identity:{...identity,...change}}))
  await assert.rejects(publish(fund,'old'))
  assert.equal(requests.length,0)
  assert.deepEqual(await publish(fund),{status:'pending'})
  assert.deepEqual(requests,[{pkg,base:null,digest:'abc',auto:false}])
  await publish(fund)
  assert.equal(requests[1].base,'accepted')
 }finally{rmSync(dir,{recursive:true,force:true})}
})
