// One-off pre-release check. No participant data and no persistent observations.
import {userInfo} from 'node:os'
import assert from 'node:assert/strict'
import pg from 'pg'
import {setTimeout as wait} from 'node:timers/promises'
import {readBooks,saveBooks,orderBooks,universe} from './opening-books.mjs'
const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const engine=await import('./fund-execution.mjs')
const day=process.argv[2]
const dry=day==='--preflight'
const local=()=>new Date(Date.now()+28800000).toISOString()
const inWindow=()=>local().slice(0,10)===day&&local().slice(11,16)>='09:30'&&local().slice(11,16)<'09:35'
assert(dry||inWindow(),'只在指定交易日开盘窗口运行')
const db=new pg.Client({user,host:'/var/lib/'+user,database:'postgres'})
await db.connect()
try{
 await db.query('begin')
 await db.query('create temporary table opening_books (like public.opening_books including all) on commit drop')
 const check=await db.query("select 'opening_books'::regclass='pg_temp.opening_books'::regclass as isolated")
 assert.equal(check.rows[0].isolated,true)
 for(let attempt=1;attempt<=4;attempt++){
  try{
   assert(dry||inWindow())
   const all=await universe(engine)
   const codes=Array.from({length:100},(_,i)=>all[Math.floor(i*all.length/100)])
   const quotes=await readBooks(codes,engine)
   assert(quotes.length>0,'没有有效五档')
   const saved=await saveBooks(db,quotes)
   const {rows}=await db.query("select quote from pg_temp.opening_books where not conflicting and observed_at between stamp and stamp+interval '60 seconds'")
   const eligible=rows.map(({quote:q})=>({code:q.code,quote:q,at:q.quote_time}))
   const replay=await orderBooks(db,eligible)
   assert.equal(replay.length,eligible.length)
   const symbols=new Set(replay.map(r=>r.code)).size
   console.log(JSON.stringify({day,attempt,time:local().slice(0,19),requested:codes.length,parsed:quotes.length,saved,symbols}))
   if(!dry)assert(symbols>0,'无可读回的当日开盘盘口')
   break
  }catch(e){
   if(dry||attempt===4||!inWindow())throw e
   console.warn('retry',attempt,e.message)
   await wait(12000)
  }
 }
 await db.query('rollback')
 const after=await db.query("select to_regclass('pg_temp.opening_books') is null as removed")
 assert.equal(after.rows[0].removed,true)
 console.log(dry?'PREFLIGHT ONLY':'PASS opening sample', 'temporary table removed')
}finally{await db.end()}
