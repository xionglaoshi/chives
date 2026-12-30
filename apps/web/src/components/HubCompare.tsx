import {hubDays,useAllShare} from './useAllShare';
import {useEffect,useState} from 'react';
import {desk} from './deskApi';
import {windowOf,type Day} from './HubRecords';

type Selection={bot_id:string;offerId:string;source:{id:string;publisherId:string}};
const label=(r:Selection)=>r.source.id+'@'+r.source.publisherId;
const pct=(v:number)=>Number.isFinite(v)?(100*v).toFixed(2)+'%':'—';

export function compareDays(series:Day[][],period:number){
 if(series.length<2||series.some(days=>!days.length))return null;
 const start=series.map(days=>days[0]!.day).sort().at(-1)!;
 const end=series.map(days=>days.at(-1)!.day).sort()[0]!;
 if(start>end)return null;
 const windows=series.map(days=>days.filter(d=>d.day>=start&&d.day<=end));
 if(windows.some(days=>days[0]?.day!==start||days.at(-1)?.day!==end))return null;
 const {rows,inception}=windowOf(windows[0]!,period);
 const first=rows[0]!,last=rows.at(-1)!;
 const fromInitial=inception&&series.every(days=>days[0]!.day===first.day);
 const elapsed=Math.max(fromInitial?1:0,(Date.parse(last.day)-Date.parse(first.day))/86400000);
 if(!(elapsed>0))return null;
 const aligned=windows.map(days=>days.filter(d=>d.day>=first.day));
 if(aligned.some(days=>days.length!==rows.length||days.some((d,i)=>
   d.day!==rows[i]!.day||!(d.nav>0)||!Number.isFinite(d.nav)||(i>0&&days[i-1]!.day>=d.day))))return null;
 const indexOK=aligned.every(days=>days.every((d,i)=>d.benchmark!=null&&d.benchmark>0&&d.benchmark===rows[i]!.benchmark));
 const base=fromInitial?first.previousBenchmark:first.benchmark;
 const benchmark=indexOK&&base&&base>0&&(!fromInitial||aligned.every(days=>days[0]!.previousBenchmark===base))
  ?last.benchmark!/base-1:null;
 return {fromInitial,start:first.day,end:last.day,short:!!period&&inception,benchmark,values:aligned.map(days=>{
  let peak=fromInitial?1:0,drawdown=0;
  for(const d of days){peak=Math.max(peak,d.nav);drawdown=Math.max(drawdown,1-d.nav/peak);}
  const growth=days.at(-1)!.nav/(fromInitial?1:days[0]!.nav);
  return {gain:growth-1,annual:growth**(365.25/elapsed)-1,drawdown};
 })};
}

export function HubCompare({items,remove,clear}:{items:Selection[];remove:(id:string)=>void;clear:()=>void}){
 const reference=useAllShare();
 const [period,setPeriod]=useState(0),[retry,setRetry]=useState(0);
 const [series,setSeries]=useState<Day[][]|null>(),[error,setError]=useState(false);
 useEffect(()=>{
  let current=true;
  setSeries(undefined);setError(false);
  if(items.length>1)void Promise.all(items.map(r=>desk<{days:Day[]}>('fund-hub?id='+encodeURIComponent(r.offerId))))
   .then(data=>{if(current)setSeries(data.map(d=>d.days));})
   .catch(()=>{if(current)setError(true);});
  return ()=>{current=false;};
 },[items,retry]);
 const result=series&&compareDays(series.map(days=>hubDays(days,reference)),period);
 return <section className="hub-compare" aria-label="同区间对比">
  <div className="hub-tabs">{items.map(r=><button key={r.bot_id} aria-label={'移除 '+label(r)} onClick={()=>remove(r.bot_id)}>{label(r)} ×</button>)}
   <button onClick={clear}>清空对比</button></div>
  {items.length<2?<p>再选一个作品即可对比，最多选四个。</p>:error?
   <button onClick={()=>setRetry(n=>n+1)}>读取失败，重试对比</button>:!series?<p>正在读取核验记录…</p>:<>
   <div role="group" aria-label="对比区间" className="hub-tabs">
    {['共同历史','近一年','近三月','近三十天','今年以来'].map((name,i)=>
     <button key={name} aria-pressed={i===period} onClick={()=>setPeriod(i)}>{name}</button>)}</div>
   {!result?<p>缺少共同起算基准或记录不连续，暂不能对比。</p>:<>
    <p>{result.start} 至 {result.end} · {result.fromInitial?'从初始净值 1 起算，含首日盈亏，中证全指全收益按同期前收盘计算':'按共同起点收盘净值计算'} · 中证全指全收益 {result.benchmark==null?'数据不全':pct(result.benchmark)}</p>
    {result.short&&<small>所选区间未满，按可核验的共同历史计算。</small>}
    <div style={{overflowX:'auto'}}><table><thead><tr><th>作品</th><th>区间收益</th><th>区间年化</th><th>最大回撤</th><th>超额收益</th></tr></thead>
     <tbody>{result.values.map((v,i)=><tr key={items[i]!.bot_id}><td>{label(items[i]!)}</td><td data-label="区间收益">{pct(v.gain)}</td>
      <td data-label="区间年化">{pct(v.annual)}</td><td data-label="最大回撤">{pct(v.drawdown)}</td><td data-label="超额收益">{result.benchmark==null?'—':pct(v.gain-result.benchmark)}</td></tr>)}</tbody>
    </table></div>
   </>}
  </>}
 </section>;
}
