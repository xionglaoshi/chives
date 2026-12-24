type Point={date:string;equity:number};
type StrictBook={complete:boolean;curve:Point[];metrics:{cumulativeReturn:number|null;maximumDrawdown:number|null;emptyRatio:number|null};
 observations:{date:string;planned:number;unquoted:number;gaps:{code:string;reason:string}[];openingHash?:string}[];
 settlementStopped?:{date:string;reason:string};
 trades:{date:string;side:string;signal:string;reason:string;status:string;code:string;price:number|null;shares:number;cost:number;quote?:unknown}[]};
export type StrictPair={baseline:StrictBook;filtered:StrictBook};
const pct=(v:number|null)=>v==null?'—':(100*v).toFixed(2)+'%';
export function EquityPlot({curve}:{curve:Point[]}){
 const values=curve.map(d=>d.equity);
 const lo=Math.min(1000000,...values),hi=Math.max(1000000,...values);
 const y=(v:number)=>98-92*(v-lo)/(hi-lo||1);
 return <svg role="img" aria-label="账户净资产曲线，虚线为初始资金" width="100%" viewBox="0 0 500 106">
 <path d={'M0 '+y(1000000)+'h500'} stroke="currentColor" strokeDasharray="3 5" opacity=".45"/>
 <polyline points={values.map((v,i)=>[i*500/Math.max(1,values.length-1),y(v)].join(',')).join(' ')} stroke="#25856c" strokeWidth="2" fill="none"/>
 </svg>;
}
export function IdeaStrict({books}:{books:StrictPair}){
 return <div className="idea-compare">{(['filtered','baseline'] as const).map(side=>{
  const b=books[side],stop=b.settlementStopped;
  return <section className="idea-group" key={side}>
   <b>{side==='filtered'?'加入筛选':'仅基础条件'} · 历史盘口</b>
   <strong>{b.complete?pct(b.metrics.cumulativeReturn):'证据不足，未出完整收益'}</strong>
   {stop&&<p>{stop.date} 停止结算 · {stop.reason}</p>}
   {b.complete&&<><EquityPlot curve={b.curve}/>最大回撤 {pct(b.metrics.maximumDrawdown)} · 空仓 {pct(b.metrics.emptyRatio)}</>}
   {b.curve.map(d=>{
    const obs=b.observations.find(o=>o.date===d.date);
    return <details key={d.date}><summary>{d.date} · {obs?.planned??0} 笔委托 {obs?.unquoted?' · 缺盘口':''}</summary>
    <p>当日账面资产 {d.equity.toFixed(2)} 元</p>
    {obs?.gaps.map((g,i)=><p key={i}>{g.code} · {g.reason}</p>)}
    {b.trades.filter(t=>t.date===d.date).map((t,i)=><div key={i}>
     <p>{t.signal} 信号 · {t.code} {t.side} · {t.status}<br/>{t.reason}
     {t.price!=null&&<><br/>{t.price} 元 × {t.shares} 股 · 费用 {t.cost} 元</>}</p>
     {!!t.quote&&<details><summary>查看成交盘口</summary><code style={{overflowWrap:'anywhere'}}>{JSON.stringify(t.quote)}</code></details>}
    </div>)}
    </details>;
   })}
  </section>;
 })}</div>;
}
