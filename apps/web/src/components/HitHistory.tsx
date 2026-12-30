import {useMemo,useState} from 'react';

type Print={code:string;name:string;date:string;at:string};
type Fill=Print&{side:string;shares:number};
type Hit=Print&{time:number;shares:number;buy?:number|undefined;sale?:number|undefined;invalid:boolean};

// The hub also accepts legacy exchange wall clocks and UTC timestamps.
function instant({date,at}:Print){
 const stamp=/^\d\d:/.test(at)?date+'T'+at:at.replace(' ','T');
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)?$/.test(stamp))return NaN;
 const milliseconds=Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(stamp)?stamp:stamp+'+08:00');
 if(!Number.isFinite(milliseconds)||new Date(milliseconds+28800000).toISOString().slice(0,10)!==date)return NaN;
 const fraction=stamp.match(/\.(\d+)/)?.[1]??'';
 return milliseconds*1000+Number(fraction.padEnd(6,'0').slice(3));
}
function display(time:number){
 const stamp=new Date(Math.floor(time/1000)+28800000).toISOString();
 const fraction=String(time%1000000).padStart(6,'0').replace(/0+$/,'');
 return stamp.slice(0,19).replace('T',' ')+(fraction?'.'+fraction:'');
}

function evidence(hits:Print[],trades:Fill[]){
 const groups=new Map<string,{fills:(Fill&{time:number})[];bad:boolean}>();
 for(const hit of hits)if(!groups.has(hit.code))groups.set(hit.code,{fills:[],bad:false});
 for(const trade of trades){
   const group=groups.get(trade.code);
   if(!group)continue;
   const time=instant(trade);
   if(Number.isFinite(time))group.fills.push({...trade,time});
   else group.bad=true;
 }
 const rows:Hit[]=hits.map(hit=>({...hit,time:instant(hit),shares:0,invalid:false}));
 const byCode=new Map<string,Hit[]>();
 for(const row of rows){
   const list=byCode.get(row.code)??[];
   list.push(row);byCode.set(row.code,list);
 }
 for(const [code,list] of byCode){
   const {fills,bad}=groups.get(code)!;
   fills.sort((a,b)=>a.time-b.time);
   const sales=fills.filter(x=>x.side==='卖出');
   let i=0,j=0,shares=0,buy:number|undefined;
   for(const row of list.sort((a,b)=>(a.time||0)-(b.time||0))){
     row.invalid=bad||!Number.isFinite(row.time);
     if(row.invalid)continue;
     while(i<fills.length&&fills[i]!.time<row.time){
       const fill=fills[i++]!;
       if(fill.side==='买入'){shares+=fill.shares;buy=fill.time;}
       else shares-=fill.shares;
     }
     while(j<sales.length&&sales[j]!.time<row.time)j++;
     row.shares=shares;row.buy=buy;row.sale=sales[j]?.time;
   }
 }
 return rows.sort((a,b)=>(b.time||0)-(a.time||0));
}

export function HitHistory({hits,trades,dates,score}:{hits?:Print[]|undefined;trades:Fill[];dates?:string[]|undefined;score?:number|null|undefined}){
 const [limit,more]=useState(30);
 const rows=useMemo(()=>evidence(hits??[],trades),[hits,trades]);
 const window=dates?.length===6?dates.slice(1):undefined;
 const selected=window?rows.filter(x=>window.includes(x.date)):rows;
 return <section aria-label="涨停记录">
   <h2>{window?'本轮涨停记录':'历次涨停记录'}</h2>
   {window&&<p>{window[0]} 至 {window[4]}&#x3000;榜单计入 {score==null?'待核':score+' 只'}</p>}
   <p className="pm-note">北京时间，按客户端上报的触板时刻与模拟成交核对。相同时间的买入不计入此前持仓。同一股票多次触板只计一只，触板不代表收盘封板。</p>
   {!selected.length&&<p>{hits?'暂无触板记录。':'此版本未上报触板数据。'}</p>}
   {selected.slice(0,limit).map((x,i)=>{
     const clock=x.invalid?'':display(x.time).slice(11,19);
     const outside=clock<'09:25:00'||clock>'15:00:00'||(clock>'11:30:00'&&clock<'13:00:00');
     return <article key={i}><strong>{x.name} · {x.code}</strong>
       {x.invalid?<p>{x.date}&#x3000;时间待核</p>:<>
         <p>触板 {display(x.time)}&#x3000;{outside?'计分时段外':x.shares>0?'此前持有 '+x.shares+' 股':'没有更早的有效持仓'}</p>
         {x.buy!=null&&<p>此前最近买入 {display(x.buy)}</p>}
         {x.sale!=null&&<p>触板时或之后首次卖出 {display(x.sale)}</p>}
       </>}
     </article>;
   })}
   {selected.length>limit&&<button onClick={()=>more(limit+30)}>加载更多触板记录</button>}
 </section>;
}
