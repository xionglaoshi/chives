import {useState} from 'react';
import {periods,startOfPeriod,type Period} from './fundPeriods';

export type Day={inRelease?:boolean;day:string;nav:number;previousBenchmark?:number|null;benchmark?:number|null;
 assets?:number|null;cash?:number|null;due?:number|null;
 actions?:{stage:'confirmed'|'paid'|'shares-pending'|'shares-credited';code:string;amount:number;shares:number}[]|null;
 positions:{code:string;shares:number;cost:number;close:number}[];
 trades:{code:string;side:string;price:number|null;shares:number;fee:number;at:string;status:string;ruleVersion?:string}[];
 rebalance:{before:Record<string,number>;after:Record<string,number>}|null};
const money=(cents:number)=>(cents/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const labels={confirmed:'确认应收',paid:'现金到账','shares-pending':'送转待流通','shares-credited':'送转可流通'};
const percent=(v:number)=> (v>0?'+':'')+(100*v).toFixed(2)+'%';
export function windowOf(days:Day[],period:number|Period){
 const last=days.at(-1)!;
 if(!period||period==='历史以来')return {rows:days,inception:true};
 const date=new Date(last.day+'T00:00Z');
 if(period===4)date.setUTCMonth(0,0);
 else if(period===3)date.setUTCDate(date.getUTCDate()-30);
 // Legacy comparisons use a fixed 30 days. Individual funds use calendar months.
 const target=period===4||period===3?date.toISOString().slice(0,10):
   startOfPeriod(last.day,typeof period==='string'?period:period===1?'近一年':'近三月');
 let i=days.length-1;
 while(i>0&&days[i]!.day>target)i--;
 return {rows:days.slice(i),inception:days[i]!.day>target};
}
function Performance({days,segment=false}:{days:Day[];segment?:boolean}){
 const [period,setPeriod]=useState<Period|'今年以来'>('历史以来');
 const {rows,inception}=windowOf(days,period==='今年以来'?4:period),first=rows[0]!,last=rows.at(-1)!;
 const prefix=inception?[0]:[];
 const nav=[...prefix,...rows.map(d=>d.nav/(inception?1:first.nav)-1)];
 const base=inception?first.previousBenchmark:first.benchmark;
 const hs=base&&base>0&&rows.every(d=>d.benchmark!=null&&d.benchmark>0)?
  [...prefix,...rows.map(d=>d.benchmark!/base-1)]:[];
 let peak=1,drawdown=0;
 for(const d of days){
  peak=Math.max(peak,d.nav);
  drawdown=Math.max(drawdown,1-d.nav/peak);
 }
 const high=Math.max(...nav,...hs,.0001),low=Math.min(...nav,...hs,-.0001);
 const y=(v:number)=>12+132*(high-v)/(high-low);
 const line=(values:number[],color:string)=>values.length===1?
  <circle cx="72" cy={y(0)} r="3" fill={color}/>:
  <polyline fill="none" stroke={color} strokeWidth="2" points={values.map((v,i)=>[72+548*i/(values.length-1),y(v)].join(',')).join(' ')}/>;
 return <>
  <p>{segment?'本版最大回撤':'历史最大回撤'} {(100*drawdown).toFixed(2)}%</p>
  <div role="group" aria-label="业绩曲线区间">{([...periods,'今年以来'] as const).map(p=>
   <button key={p} aria-pressed={p===period} onClick={()=>setPeriod(p)}>{p}</button>)}</div>
  <div className="hub-stats"><b>净值 {last.nav.toFixed(4)}</b>
    <span style={{color:'#cf3939'}}>区间收益 {percent(nav.at(-1)!)}</span>
    <span style={{color:'#427ad5'}}>中证全指全收益 {hs.length?percent(hs.at(-1)!):'数据不全'}</span>
  </div>
  {nav.length>1&&<svg viewBox="0 0 632 160" role="img" aria-label="模拟盘与中证全指全收益区间收益对比">
   {[high,(high+low)/2,low].map(v=><g key={v}>
    <text x="0" y={y(v)+4} fontSize="12" fill="currentColor">{percent(v)}</text>
    <path d={'M72 '+y(v)+'h548'} stroke="currentColor" opacity=".12"/></g>)}
   {hs.length>0&&line(hs,'#427ad5')}{line(nav,'#cf3939')}
  </svg>}
  {inception&&period!=='历史以来'&&period!=='今年以来'&&<p>该区间尚未满期，展示{segment?'本版启用':'成立'}以来收益。</p>}
  <small>{first.day} 至 {last.day} · {inception?(segment?'本版净值从启用前归一至 1，中证全指全收益从同期前收盘起算':'基金从初始净值 1 起算，中证全指全收益从首日前一交易日收盘起算'):'按区间首个结算日归零'}</small>
 </>;
}
function paidTotal(rows:Day[]){
 let total=0;
 for(const row of rows){
  if(!row.actions)return '明细不全，暂不合计';
  for(const a of row.actions)if(a.stage==='paid')total+=a.amount;
 }
 return money(total)+' 元';
}
function releaseDays(days:Day[]){
 let start=days.length;
 while(start>0&&days[start-1]!.inRelease)start--;
 const prior=days[start-1],base=prior?.nav??1;
 if(!(base>0))return [];
 return days.slice(start).map((d,i)=>({...d,nav:d.nav/base,
  previousBenchmark:(i===0&&prior?prior.benchmark:d.previousBenchmark)??null}));
}
export function HubRecords({days,release}:{days:Day[];release?:string|undefined}){
 const [segment,setSegment]=useState(false);
 const current=releaseDays(days);
 const [tab,setTab]=useState(0),[count,setCount]=useState(20);
 const last=days.at(-1);
 if(!last)return <p>尚无已核验的结算记录</p>;
 const year=windowOf(days,1);
 const history=days.slice().reverse().filter(d=>tab===3?d.actions?.length:tab===1?d.trades.some(t=>t.shares>0):!!d.rebalance);
 return <section className="hub-records">
  <h3>模拟盘业绩</h3>
  {release&&<div role="group" aria-label="业绩口径">
   <button aria-pressed={!segment} onClick={()=>setSegment(false)}>账户连续业绩</button>
   <button aria-pressed={segment} onClick={()=>setSegment(true)}>本发行版 {release}</button>
  </div>}
  {segment&&<p>仅统计本版最近连续运行的已核验交易日，包含承接持仓的盈亏。</p>}
  {segment&&!current.length?<p>本版暂无连续核验记录</p>:
   <Performance key={String(segment)} days={segment?current:days} segment={segment}/>}
  <h3>模拟账本 · 截至 {last.day}</h3>
  {last.assets!=null&&last.cash!=null&&last.due!=null&&<div className="hub-stats">
   <span>总资产（元）<b>{money(last.assets)}</b></span>
   <span>持仓市值<b>{money(last.assets-last.cash-last.due)}</b></span>
   <span>现金余额<b>{money(last.cash)}</b></span>
   <span>应收红利<b>{money(last.due)}</b></span>
  </div>}
  <div role="group" aria-label="模拟账本">{['当前持仓','历史成交','历史调仓','分红送转'].map((label,i)=>
   <button key={label} aria-pressed={tab===i} onClick={()=>{setTab(i);setCount(20);}}>{label}</button>)}</div>
  {!tab?(last.positions.length?<table><thead><tr><th>股票</th><th>持股数</th><th>每股成本</th><th>收盘价</th><th>市值（元）</th></tr></thead>
   <tbody>{last.positions.map(p=><tr key={p.code}><td>{p.code}</td><td>{p.shares}</td><td>{(p.cost/p.shares).toFixed(2)}</td>
    <td>{p.close.toFixed(2)}</td><td>{(p.shares*p.close).toFixed(2)}</td></tr>)}</tbody></table>:<p>当前空仓</p>):<>
   {tab===3&&<><p>近一年到账 {year.inception?'未满一年':paidTotal(year.rows.slice(1))} · 公开核验期累计到账 {paidTotal(days)}</p>
    <small>收息榜按近一年实际到账金额排名。确认应收时不增加现金，送转股单独列示。</small></>}
   {!history.length&&<p>暂无记录</p>}
   {history.slice(0,count).map(d=>{
    const {before,after}=d.rebalance??{before:{},after:{}};
    const codes=[...new Set([...Object.keys(before),...Object.keys(after)])].filter(c=>before[c]!==after[c]);
    return <section key={d.day}><h4>{d.day}</h4>
     {tab===3?d.actions?.map((a,i)=><p key={i}>{labels[a.stage]} {a.code} · {a.stage==='paid'||a.stage==='confirmed'?money(a.amount)+' 元':a.shares+' 股'}</p>):
      tab===1?d.trades.filter(t=>t.shares>0).map((t,i)=><p key={i}>{t.side} {t.code} · {t.shares} 股 × {t.price} 元 · 费用 {(t.fee/100).toFixed(2)} 元
      {t.ruleVersion&&<small> · {t.ruleVersion}</small>}</p>):
      codes.length?codes.map(c=>{
       const from=before[c]??0,to=after[c]??0;
       return <p key={c}>{!from?'建仓':!to?'清仓':to>from?'加仓':'减仓'} {c} · {from} → {to} 股</p>;
      }):<p>日内成交后持股数不变</p>}
    </section>;
   })}
   {count<history.length&&<button onClick={()=>setCount(count+20)}>加载更早记录</button>}
  </>}
 </section>;
}
