import {createHash} from 'node:crypto'
import {z} from 'zod'
const date=z.iso.date()
const day=value=>date.parse(value?.slice(0,10))
const ratio=value=>value==null?0:z.number().nonnegative().parse(value)/10
const endpoint='https://datacenter-web.eastmoney.com/api/data/v1/get'
export async function collectDistributions(first,last,request=fetch){
 date.parse(first);date.parse(last)
 if(first>last)throw Error('权益区间无效')
 const records=[],keys=new Set()
 let pages=1,count
 for(let page=1;page<=pages;page++){
  const url=new URL(endpoint)
  url.search=new URLSearchParams({reportName:'RPT_SHAREBONUS_DET',
   columns:'SECUCODE,REPORT_DATE,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE,NOTICE_DATE,BONUS_RATIO,IT_RATIO,PRETAX_BONUS_RMB,ASSIGN_PROGRESS',
   sortColumns:'EX_DIVIDEND_DATE,SECUCODE,REPORT_DATE',sortTypes:'1,1,1',pageSize:'500',pageNumber:String(page),
   filter:"(EX_DIVIDEND_DATE>='"+first+"')(EX_DIVIDEND_DATE<='"+last+"')(ASSIGN_PROGRESS=\"实施分配\")"})
  const response=await request(url,{signal:AbortSignal.timeout(15000),redirect:'error'})
  if(!response.ok)throw Error('权益数据源不可用')
  const {success,code,result}=await response.json()
  if(!success||code!==0||!Number.isSafeInteger(result?.count)||result.count<1||result.count>100000||
     result.pages!==Math.ceil(result.count/500)||count!==undefined&&count!==result.count||
     !Array.isArray(result.data)||result.data.length!==Math.min(500,result.count-500*(page-1)))throw Error('权益分页不完整')
  pages=result.pages;count=result.count
  for(const r of result.data){
   const ex=day(r.EX_DIVIDEND_DATE),symbol=r.SECUCODE
   if(ex<first||ex>last||!/^\d{6}\.(SH|SZ|BJ)$/.test(symbol)||r.ASSIGN_PROGRESS!=='实施分配')throw Error('权益记录越界')
   const id=symbol+'@'+ex
   const report=day(r.REPORT_DATE)
   if(keys.has(id+report))throw Error('权益记录重复 '+id)
   keys.add(id+report)
   const record=day(r.EQUITY_RECORD_DATE),cash=ratio(r.PRETAX_BONUS_RMB),stock=ratio(r.BONUS_RATIO)+ratio(r.IT_RATIO)
   if(record>=ex||!cash&&!stock)throw Error('权益条款不完整 '+id)
   records.push({id,report,code:symbol,record,ex,cash,stock,notice:day(r.NOTICE_DATE)})
  }
 }
 return {source:endpoint,first,last,records}
}
export async function archiveDistributions(pool,snapshot,request=fetch){
 const last=snapshot.points.at(-1)[0]
 const first=snapshot.points.at(-260)?.[0]??snapshot.points[0][0]
 const data=await collectDistributions(first,last,request)
 const digest=createHash('sha256').update(JSON.stringify(data)).digest('hex')
 const ranges=new Map()
 for(const [day] of snapshot.points.slice(-260)){
  const month=day.slice(0,7)
  if(!ranges.has(month))ranges.set(month,{source:data.source,first:day,records:[]})
  ranges.get(month).last=day
 }
 for(const row of data.records){
  const section=ranges.get(row.ex.slice(0,7))
  if(!section||row.ex<section.first||row.ex>section.last)throw Error('权益与交易日范围不一致')
  section.records.push(row)
 }
 const db=await pool.connect()
 try{
 await db.query('begin')
 for(const item of ranges.values()){
 const payload=JSON.stringify(item),part=createHash('sha256').update(payload).digest('hex')
 await db.query('insert into distribution_snapshots(digest,first_day,last_day,payload) values($1,$2,$3,$4) on conflict (digest) do update set observed_at=now()',[part,item.first,item.last,payload])
 }
 await db.query('commit')
 }catch(error){await db.query('rollback');throw error}finally{db.release()}
 return {digest,count:data.records.length,first,last}
}

// This table does not establish payment or listing dates. Preserve the
// independent implementation-notice requirement for those dates.
export function checkDistributions(days,snapshots){
 const history=new Map(days.map(d=>[d.date,d]))
 const expected=new Map(),seen=new Set(),covered=new Set()
 for(const snapshot of snapshots){
  const use=new Set(days.filter(d=>!covered.has(d.date)&&d.date>=snapshot.first&&d.date<=snapshot.last).map(d=>d.date))
  if(!use.size)continue
  for(const d of use)covered.add(d)
  for(const row of snapshot.records){
   if(!use.has(row.ex))continue
   const position=history.get(row.record)?.positions.find(p=>p.code===row.code)
   if(!position)continue
   const entry=expected.get(row.id)??{notice:row.notice,code:row.code,record:row.record,shares:position.shares,cash:0,stock:0,ex:row.ex}
   if(entry.record!==row.record)throw Error('同日权益登记冲突 '+row.id)
   if(row.notice<entry.notice)entry.notice=row.notice
   entry.cash+=row.cash
   entry.stock+=row.stock
   expected.set(row.id,entry)
  }
 }
 if(days.some(d=>!covered.has(d.date)))throw Error('权益归档未覆盖完整区间')
 for(const d of days){
  for(const e of d.actions){
   const x=expected.get(e.id)
   if(!x||e.code!==x.code||d.date<x.ex)throw Error('缺少登记日权益 '+e.id)
   const cash=e.stage==='confirmed'||e.stage==='paid'
   const key=e.id+(cash?'cash':'stock')
   if(cash){
    if(!x.cash||e.shares!==x.shares||e.amount!==Math.round((x.cash*x.shares+Number.EPSILON)*100))throw Error('派息金额不符 '+e.id)
   }else if(!x.stock||Math.abs(e.shares-x.stock*x.shares)>1e-8)throw Error('送转数量不符 '+e.id)
   if(!seen.has(key)&&(d.date!==x.ex||e.stage==='paid'))throw Error('权益确认日期不符 '+e.id)
   seen.add(key)
  }
 }
 for(const [id,x] of expected){
  if(x.cash&&!seen.has(id+'cash')||x.stock&&!seen.has(id+'stock'))throw Error('遗漏登记日权益 '+id)
 }
 return expected
}
export async function distributionHistory(pool,first,last){
 const result=await pool.query(`select payload from (select distinct on(first_day,last_day) payload,observed_at from distribution_snapshots
   where last_day>=$1 and first_day<=$2 order by first_day,last_day,observed_at desc) current_rows
  order by observed_at desc`,[first,last])
 return result.rows.map(r=>r.payload)
}

// Derive payment and unlock events from the independently fetched notice.
// Compare as a multiset; independent and client archives can enumerate different stocks in different orders.
export async function noticeEvents(days,expected,resolve){
 const events=new Map(days.map(d=>[d.date,[]]))
 const last=days.at(-1).date
 for(const row of expected.values()){
  const a=await resolve(row)
  const emit=(date,stage,shares,amount)=>{
   if(date>last)return
   if(!events.has(date))throw Error('公告日期缺少交易日 '+date)
   events.get(date).push({id:a.id,code:a.code,stage,shares,amount})
  }
  if(a.cashPerShare>0){
   const amount=Math.round((row.shares*a.cashPerShare+Number.EPSILON)*100)
   emit(a.exDate,'confirmed',row.shares,amount)
   emit(a.paymentDate,'paid',row.shares,amount)
  }
  if(a.stockPerShare>0){
   const count=row.shares*a.stockPerShare
   if(Math.abs(count-Math.round(count))>1e-8)throw Error('零碎股待核')
   if(a.listingDate>a.exDate)emit(a.exDate,'shares-pending',Math.round(count),0)
   emit(a.listingDate,'shares-credited',Math.round(count),0)
  }
 }
 return days.map(d=>{
  const remaining=events.get(d.date)
  const actions=d.actions.map(e=>{
   const i=remaining.findIndex(a=>['id','code','stage','amount','shares'].every(k=>a[k]===e[k]))
   if(i<0)throw Error('公告发放或上市日不符 '+d.date)
   return remaining.splice(i,1)[0]
  })
  if(remaining.length)throw Error('缺少公告对应的权益事件 '+d.date)
  return actions
 })
}
