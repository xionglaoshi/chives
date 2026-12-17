import {isDeepStrictEqual} from 'node:util'
import pg from 'pg'
import {userInfo} from 'node:os'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
const local=now=>new Date(+now+28800000).toISOString()
const open=now=>local(now).slice(11,16)>='09:30'&&local(now).slice(11,16)<'09:35'
const symbol=code=>code.slice(-2).toLowerCase()+code.slice(0,6)
function levels(fields,start){
 const rows=[]
 for(let n=start;n<start+10;n+=2){
  const price=Number(fields[n]),shares=Number(fields[n+1])*100
  if(price===0&&shares===0&&fields[n]&&fields[n+1])continue
  if(!(price>0&&Number.isSafeInteger(shares)&&shares>0))return null
  rows.push({price,shares})
 }
 return rows
}
export function parseBooks(text,codes,engine){
 const requested=new Map(codes.map(code=>[symbol(code),code]))
 const rows=[]
 for(const line of text.split(/\r?\n/)){
  const match=/^v_((?:sh|sz|bj)\d{6})="([^"]+)";$/.exec(line.trim())
  if(!match)continue
  const code=requested.get(match[1]),f=match[2].split('~')
  if(!code||f[2]!==code.slice(0,6)||!engine.lot(code)||!/^\d{14}$/.test(f[30]))continue
  const stamp=f[30].replace(/^(....)(..)(..)(..)(..)(..)$/,'$1-$2-$3T$4:$5:$6+08:00')
  const quote={code,quote_time:stamp,price:+f[3],prev_close:+f[4],volume_shares:Math.round(+f[6]*100),
   limit_up:+f[47],limit_down:+f[48],order_book:{bids:levels(f,9),asks:levels(f,19)}}
  if(Number.isFinite(Date.parse(stamp))&&engine.verifiedBook(quote)&&
    [quote.price,quote.prev_close,quote.volume_shares,quote.limit_down,quote.limit_up].every(v=>Number.isFinite(v)&&v>0)
    &&quote.price>=quote.limit_down&&quote.price<=quote.limit_up&&quote.limit_up>quote.limit_down)rows.push(quote)
 }
 return rows
}
export async function readBooks(codes,engine){
 if(!codes.length||codes.length>100||codes.some(c=>!engine.lot(c)))throw Error('盘口标的或批量无效')
 const r=await fetch('https://qt.gtimg.cn/q='+codes.map(symbol).join(','),{redirect:'error',signal:AbortSignal.timeout(5000)})
 if(!r.ok)throw Error('独立盘口请求失败')
 return parseBooks(new TextDecoder('gbk').decode(await r.arrayBuffer()),codes,engine)
}
export async function saveBooks(db,quotes,now=new Date()){
 const selected=new Map()
 for(const q of quotes){
  const stamp=new Date(q.quote_time)
  if(!open(stamp)||stamp>now||now-stamp>60000)continue
  const key=q.code+stamp.toISOString()
  const prior=selected.get(key)
  if(prior&&JSON.stringify(prior.quote)!==JSON.stringify(q))prior.conflict=true
  else if(!prior)selected.set(key,{quote:q,conflict:false})
 }
 if(!selected.size)return 0
 const result=await db.query(`insert into opening_books(code,stamp,quote,conflicting)
  select quote->>'code',(quote->>'quote_time')::timestamptz,quote,conflict
  from jsonb_to_recordset($1::jsonb) r(quote jsonb,conflict boolean)
  on conflict(code,stamp) do update set conflicting=true
  where excluded.conflicting or opening_books.quote<>excluded.quote`,[JSON.stringify([...selected.values()])])
 return result.rowCount
}
export async function orderBooks(pool,orders){
 if(!Array.isArray(orders))throw Error('缺少委托清单')
 const verified=[]
 for(const order of orders){
  const stamp=order.quoteTime??order.quote?.quote_time
  if(!Number.isFinite(Date.parse(stamp)))throw Error('缺少撮合行情时刻')
  const {rows:[row]}=await pool.query(`select quote from opening_books where code=$1 and stamp=$2
   and not conflicting and observed_at between stamp and stamp+interval '60 seconds'
   and observed_at<=$3::timestamptz+interval '60 seconds'`,[order.code,stamp,order.at])
  if(!row)throw Error('缺少同期独立盘口或存在冲突')
  if(order.quote&&!isDeepStrictEqual(order.quote,row.quote))throw Error('委托与独立盘口不符')
  verified.push({...order,quote:row.quote})
 }
 return verified
}
// The execution engine accepts SH 689 receipts, labelled CDR in the issuer directory.
export function supportedIssuer({category,code}){
 return typeof code==='string'&&/^\d{6}$/.test(code)&&
  (category==='A股'||(category==='CDR'&&/^689/.test(code)))
}
export async function universe(engine){
 const r=await fetch('https://www.cninfo.com.cn/new/data/szse_stock.json',{signal:AbortSignal.timeout(10000),redirect:'error'})
 if(!r.ok)throw Error('证券目录读取失败')
 const codes=new Set()
 for(const {code,category} of (await r.json()).stockList){
  if(!supportedIssuer({code,category}))continue
  const key=code+(/^6/.test(code)?'.SH':/^[489]/.test(code)?'.BJ':'.SZ')
  if(engine.lot(key))codes.add(key)
 }
 if(codes.size<4000)throw Error('证券目录不完整')
 return [...codes].sort()
}
export async function collectOpening(db,engine,{clock=()=>new Date(),sleep=delay,directory=universe,read=readBooks}={}){
 const day=local(clock()).slice(0,10)
 const active=()=>{const now=clock();return open(now)&&local(now).slice(0,10)===day}
 let codes,directoryFailures=0
 while(active()){
  try{
   codes=await directory(engine)
   if(!codes.length)throw Error('空目录')
   break
  }catch{
   directoryFailures++
   if(active())await sleep(Math.min(15000,1000*2**directoryFailures))
  }
 }
 if(!codes?.length)throw Error('未在开盘窗口取得证券目录')
 let saved=0,failed=0,batches=0,partial=0
 const pending=new Set()
 while(active()){
  // Complete the first pass before retrying. Move uncovered symbols to the front once per pass.
  const pass=[...pending,...codes.filter(c=>!pending.has(c))]
  pending.clear()
  for(let i=0;i<pass.length&&active();i+=100){
   const batch=pass.slice(i,i+100)
   try{
    const quotes=await read(batch,engine),now=clock()
    saved+=await saveBooks(db,quotes,now)
    const seen=new Set(quotes.filter(q=>{
     const stamp=new Date(q.quote_time)
     return open(stamp)&&stamp<=now&&now-stamp<=60000
    }).map(q=>q.code))
    const missing=batch.filter(c=>!seen.has(c))
    if(missing.length)partial++
    for(const c of missing)pending.add(c)
   }catch{failed++;for(const c of batch)pending.add(c)}
   batches++
   await sleep(510)
  }
 }
 const {rows:[coverage]}=await db.query(`select count(distinct code)::int as covered,count(*)::int as observations
  from opening_books where code=any($1::text[]) and stamp>=$2 and stamp<$3 and not conflicting
  and observed_at between stamp and stamp+interval '60 seconds'`,[codes,day+'T09:30:00+08:00',day+'T09:35:00+08:00'])
 return {day,symbols:codes.length,directoryFailures,batches,saved,failed,partial,...coverage}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const user=userInfo().username
 if(!['chives-hub-stage','chives-hub-prod'].includes(user))throw Error('独立服务账户必需')
 const db=new pg.Pool({host:'/var/lib/'+user,user,database:'postgres',max:1})
 try{
  const active=await db.query(`select 1 from bots b join users u on u.id=b.owner_id where not u.disabled
   and b.ledger_device is not null and exists(select 1 from releases where bot_id=b.id and withdrawn_at is null)
   union all select 1 from clone_consents g join devices d on d.id=g.device_id
   where d.revoked_at is null and d.expires_at>now() limit 1`)
  if(active.rowCount&&open(new Date())){
   const engine=await import('./fund-execution.mjs')
   const report=await collectOpening(db,engine)
   console.log(JSON.stringify(report))
   if(report.failed||!report.covered)process.exitCode=2
  }else console.log('没有已授权参赛账户或当前不在开盘窗口')
 }finally{await db.end()}
}
