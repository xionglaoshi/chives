// Compensate rounding across daily exposures without lowering the eligibility threshold.
function sum(values){
 let total=0,error=0
 for(const value of values){
  const adjusted=value-error,next=total+adjusted
  error=(next-total)-adjusted
  total=next
 }
 return total
}
function prior(day,months){
 const d=new Date(day+'T00:00Z'),n=d.getUTCDate()
 d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-months)
 const end=new Date(+d);end.setUTCMonth(end.getUTCMonth()+1,0)
 d.setUTCDate(Math.min(n,end.getUTCDate()))
 return d.toISOString().slice(0,10)
}
export function metrics(days,asOf){
 const d=days.at(-1),start=days[0]
 if(!d||d.date!==asOf)return null
 const at=date=>days.findLast(x=>x.date<=date)
 const rate=b=>b?d.nav/b.nav-1:null
 const period=n=>rate(days.at(-n-1)??{nav:1})
 const year=at(prior(asOf,12)),recent=days.slice(-90)
 let peak=days.at(-91)?.nav??1,dd=0
 for(const x of recent){peak=Math.max(peak,x.nav);dd=Math.max(dd,1-x.nav/peak)}
 const eligible=recent.length===90&&period(90)>=.05-1e-12&&recent.filter(x=>x.exposure>0).length>=60&&
 sum(recent.map(x=>x.exposure))>=27&&recent.some(x=>x.trades.some(t=>t.side==='买入'&&t.shares>0))
 const month=asOf.slice(0,7)+'-01'
 const boundaries=Array.from({length:13},(_,i)=>days.findLast(x=>x.date<prior(month,i)))
 return {nav:d.nav,history:d.assets/100-1e6,annual:d.nav**(365.25/Math.max(1,(Date.parse(asOf)-Date.parse(start.date))/86400000))-1,
 ytd:rate(days.findLast(x=>x.date.slice(0,4)<asOf.slice(0,4))??{nav:1}),
 mtd:rate(boundaries[0]??{nav:1}),year:rate(year??{nav:1}),quarter:rate(at(prior(asOf,3))??{nav:1}),
 ...(!at(prior(asOf,3))?{shortQuarter:1}:{}),
 month:rate(at(new Date(Date.parse(asOf)-30*86400000).toISOString().slice(0,10))??{nav:1}),
 week:period(5),day:period(1),defense:eligible?dd:null,
 income:sum(days.filter(x=>!year||x.date>year.date).map(x=>x.dividends??0)),
 alpha:year?.benchmark>0&&d.benchmark>0?rate(year)-(d.benchmark/year.benchmark-1):null,
 steady:boundaries.slice(0,12).filter((x,i)=>(x?.nav??1)>(boundaries[i+1]?.nav??1)).length}
}
export const titles={year:'年度王者',history:'历史封神',quarter:'季度突围',month:'月度领跑',week:'五日冲锋',day:'今日赢家',limits:'涨停先知',defense:'攻守兼备',income:'红利收割',alpha:'超越大盘',steady:'持续盈利',clones:'人气之王'}
export function rank(rows,key='year'){
 if(!Object.hasOwn(titles,key))throw Error('未知榜单')
 return rows.filter(x=>x.verified&&Number.isFinite(x[key])).sort((a,b)=>
 (key==='defense'?-1:1)*(b[key]-a[key])||b.clones-a.clones||a.id.localeCompare(b.id))
}
