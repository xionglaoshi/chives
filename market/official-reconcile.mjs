import {officialLimits} from './official-limits.mjs'
import {limitEvidence} from './verify-batch.mjs'
import {digest as canonical} from './repository.mjs'
import pg from 'pg'
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {audit} from './ledger.mjs'
import {metrics} from './rank.mjs'
import {independentPrices} from './reference.mjs'
const {manifest,bars}=JSON.parse(readFileSync(0,'utf8'))
if(manifest.length!==20||new Set(manifest.map(m=>m.slug)).size!==20)throw Error('官方账户范围不符')
const db=new pg.Client({host:'/var/lib/chives-hub-stage',user:'chives-hub-stage',database:'postgres'})
await db.connect()
try{
 const {rows:prices}=await db.query('select day::text,close::float8 from benchmark_archive order by day')
 const snapshot={symbol:'000300',points:prices.map(x=>[x.day,x.close])}
 const cutoff=prices.at(-1).day
 let count=0,trades=0
 const results=[]
 for(const {slug,binding,days:expected} of manifest){
  const {rows:[account]}=await db.query(`select a.id,b.id bot from accounts a join bots b on b.id=a.bot_id
   join users u on u.id=b.owner_id where u.handle='chives' and not u.disabled and b.slug=$1
   and b.ledger_binding=$2 and b.ledger_device is not null and a.sample_grant is null
   and exists(select 1 from releases r where r.bot_id=b.id and r.withdrawn_at is null)`,[slug,binding])
  if(!account)throw Error('原账户授权不符 '+slug)
  const {rows}=await db.query('select day::text,digest,evidence from settlements where account_id=$1 and day<=$2 order by day',[account.id,cutoff])
  if(!isDeepStrictEqual(rows.map(r=>[r.day,r.digest,canonical(r.evidence)]),expected.filter(([day])=>day<=cutoff))||rows.at(-1)?.day!==cutoff)throw Error('日结摘要不符或尚未同步 '+slug)
  const days=audit(rows.map(r=>r.evidence))
  const {rows:events}=await db.query("select evidence from executions where account_id=$1 and evidence->>'date'<=$2",[account.id,cutoff])
  const receipts=new Map(events.map(({evidence:e})=>[e.date+'#'+e.index,e.trade]))
  if(receipts.size!==events.length)throw Error('重复成交')
  for(const d of days)for(const [i,t] of d.trades.entries()){
   if(!t.shares)continue
   const key=d.date+'#'+i
   if(d.date<'2026-12-16'&&!receipts.has(key)){trades++;continue}
   if(!isDeepStrictEqual(t,receipts.get(key)))throw Error('成交不符 '+slug+' '+key)
   receipts.delete(key);trades++
  }
  if(receipts.size)throw Error('遗漏成交 '+slug)
  count+=days.length
  results.push({account,slug,binding,days,rows})
 }
 console.log({cutoff,count,trades})
 for(const {days,slug} of results){
  const sessions=await independentPrices(days,snapshot,async code=>{
   const quotes=new Map(Object.entries(bars[code]??{}))
   for(const q of quotes.values())if(![q.high,q.low,q.close,q.volume].every(Number.isFinite)||q.low<=0||q.close<q.low||q.close>q.high)throw Error('无效行情 '+code)
   return quotes
  })
  for(const [i,d] of days.entries()){
   if(d.benchmark!=null&&Math.abs(d.benchmark-sessions[i].benchmark)>.005001)throw Error('基准冲突 '+slug)
   d.benchmark=sessions[i].benchmark
   if(i>=days.length-5){
    const highs=sessions[i].highs
    d.limits=await limitEvidence(db,d.date,highs,Object.keys(highs))
   }
  }
 }
 await db.query('begin')
 await db.query('lock table rankings in share row exclusive mode')
 for(const {account,days,rows,binding} of results){
  const check=await db.query(`select day::text,digest,evidence from settlements s join accounts a on a.id=s.account_id
   join bots b on b.id=a.bot_id where a.id=$1 and b.ledger_binding=$2 and b.ledger_device is not null
   and day<=$3 order by day for share`,[account.id,binding,cutoff])
  if(!isDeepStrictEqual(check.rows,rows))throw Error('核验期间账本变化')
  let peak=1,drawdown=0
  for(const [i,d] of days.entries()){
   peak=Math.max(peak,d.nav);drawdown=Math.max(drawdown,1-d.nav/peak)
   const scores={...metrics(days.slice(0,i+1),d.date),drawdown,officialLedger:1}
   if(d.date===cutoff)scores.limits=officialLimits(days.slice(-5))
   const values=Object.entries(scores).filter(([,v])=>Number.isFinite(v))
   const old=await db.query('select board,score from rankings where bot_id=$1 and as_of=$2',[account.bot,d.date])
   if(old.rowCount&&!old.rows.some(x=>x.board==='officialLedger'))throw Error('已有独立核验结果，禁止覆盖')
   if(old.rows.some(x=>x.board!=='limits'&&Number(x.score)!==scores[x.board]))throw Error('已发布历史变化')
   await db.query(`insert into rankings(board,as_of,bot_id,score,clones)
    select k,$1,$2,v,0 from unnest($3::text[],$4::numeric[]) t(k,v) on conflict do nothing`,
    [d.date,account.bot,values.map(x=>x[0]),values.map(x=>x[1])])
  }
 }
 await db.query(process.argv[2]==='--apply'?'commit':'rollback')
 console.log('官方账本复算通过',results.length,process.argv[2]==='--apply'?'已写入':'试算')
}finally{await db.end()}
