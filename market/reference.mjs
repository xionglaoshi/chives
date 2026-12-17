// Only the verifier reads these sources. No URL, quotation or calendar comes from a participant.
export function benchmarkWindow(snapshot,first,last){
 if(snapshot.symbol!=='000300'||!Array.isArray(snapshot.points))throw Error('基准来源无效')
 let previous=''
 const days=[]
 for(const [date,benchmark] of snapshot.points){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<=previous||!Number.isFinite(benchmark)||benchmark<=0)throw Error('基准日期或数值异常')
  previous=date
  if(date>=first&&date<=last)days.push({date,benchmark})
 }
 if(days[0]?.date!==first||days.at(-1)?.date!==last)throw Error('基准未覆盖完整核验区间')
 return days
}
export function stockSymbol(code){
 if(!/^\d{6}\.(SH|SZ|BJ)$/.test(code))throw Error('股票代码无效')
 return code.slice(-2).toLowerCase()+code.slice(0,6)
}
export function parseBars(json,code){
 const rows=json?.data?.[stockSymbol(code)]?.day
 if(json.code!==0||!Array.isArray(rows)||!rows.length)throw Error('缺少未复权日线')
 const bars=new Map()
 for(const [date,o,c,h,l,v] of rows){
  const [open,close,high,low,volume]=[o,c,h,l,v].map(Number)
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||bars.has(date)||![open,close,high,low,volume].every(Number.isFinite)
    ||low<=0||volume<0||Math.max(open,close)>high||Math.min(open,close)<low)throw Error('日线冲突')
  bars.set(date,{open,close,high,low,volume})
 }
 return bars
}
export async function fetchBars(code,first,last){
 const url='https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+stockSymbol(code)+',day,'+first+','+last+',640,'
 const response=await fetch(url,{signal:AbortSignal.timeout(12000),redirect:'error'})
 if(!response.ok)throw Error('未取得日线')
 return parseBars(await response.json(),code)
}
export async function independentPrices(days,snapshot,load=fetchBars){
 if(!days.length)throw Error('尚无结算')
 const first=days[0].date,last=days.at(-1).date
 const span=benchmarkWindow(snapshot,first,last)
 if(span.length!==days.length||days.some((d,i)=>d.date!==span[i].date))throw Error('缺少交易日或重复结算')
 const bars=new Map(),required=new Map()
 for(const d of days){
  for(const row of [...d.positions,...d.trades.filter(t=>t.shares>0)]){
   const year=d.date.slice(0,4)
   if(!required.has(row.code))required.set(row.code,new Map())
   const ranges=required.get(row.code)
   if(!ranges.has(year))ranges.set(year,[d.date,d.date])
   ranges.get(year)[1]=d.date
  }
 }
 for(const [code,ranges] of required){
  const all=new Map()
  for(const [from,to] of ranges.values()){
   for(const [date,quote] of await load(code,from,to)){
    if(date>=from&&date<=to)all.set(date,quote)
   }
  }
  bars.set(code,all)
 }
 return span.map(({date,benchmark},i)=>{
  const d=days[i],closes={}
  for(const p of d.positions){
   const bar=bars.get(p.code).get(date)
   if(!bar||bar.close!==p.close)throw Error('收盘估值不符或缺少行情 '+date)
   closes[p.code]=bar.close
  }
  for(const t of d.trades){
   if(!t.shares)continue
   const bar=bars.get(t.code).get(date)
   if(!bar||bar.volume<=0||t.price<bar.low||t.price>bar.high)throw Error('成交超出独立日线范围 '+date)
  }
  const highs=Object.fromEntries([...d.positions,...d.trades.filter(t=>t.shares>0)]
   .map(({code})=>[code,bars.get(code).get(date).high]))
  return {date,benchmark,closes,highs}
 })
}

// Preserve the first accepted close. A rolling source must fully overlap its
// previous tail, including dates, before any new dates may enter the archive.
export function mergeBenchmark(previous,snapshot){
 const points=snapshot.points
 if(!Array.isArray(points)||!points.length)throw Error('基准为空')
 benchmarkWindow(snapshot,points[0][0],points.at(-1)[0])
 let last
 for(const [date] of points){
  const day=new Date(date+'T00:00Z')
  if(!Number.isFinite(+day)||day.toISOString().slice(0,10)!==date||[0,6].includes(day.getUTCDay())||
     (last&&day-last>16*86400000))throw Error('基准日历异常')
  last=day
 }
 if(!previous.length)return points
 const tail=previous.filter(([d])=>d>=points[0][0])
 if(!tail.length||tail.some(([date,price],i)=>points[i]?.[0]!==date||Math.abs(points[i][1]-price)>.02000001))
  throw Error('基准归档重叠区间不一致')
 return previous.concat(points.slice(tail.length))
}

export async function archiveBenchmark(pool,snapshot){
 const db=await pool.connect()
 try{
  await db.query('begin')
  await db.query('lock table benchmark_archive in share row exclusive mode')
  const {rows}=await db.query('select day::text,close::float8 from benchmark_archive order by day')
  const points=mergeBenchmark(rows.map(r=>[r.day,r.close]),snapshot)
  if(points.length>rows.length)
   await db.query('insert into benchmark_archive(day,close) select (v->>0)::date,(v->>1)::numeric from jsonb_array_elements($1::jsonb) v',[JSON.stringify(points.slice(rows.length))])
  await db.query('commit')
  return {symbol:'000300',points}
 }catch(e){await db.query('rollback');throw e}finally{db.release()}
}
