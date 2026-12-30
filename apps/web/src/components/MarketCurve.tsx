import {type PointerEvent, useMemo, useState} from 'react';

import {periods,startOfPeriod} from './FundView';
type Quote = {date:string; equity:number|null};

export function MarketCurve({curve,initial}:{curve:readonly Quote[]; initial:number}){
  const [period, setPeriod] = useState<typeof periods[number]>('历史以来');
  const [cursor, setCursor] = useState<number>();
  const {points,low,high,line} = useMemo(()=>{
    const valid = curve.filter((q):q is Quote & {equity:number} =>
      initial>0 && q.equity!=null && Number.isFinite(q.equity) && Number.isFinite(Date.parse(q.date+'T00:00:00Z')));
    const lastDate=valid.at(-1)?.date;
    const start=lastDate?startOfPeriod(lastDate,period):'';
    const data = start?valid.slice(Math.max(0,valid.findLastIndex(q=>q.date<=start))):valid;
    const values = data.map(q=>q.equity/initial);
    const low = Math.min(...values), high = Math.max(...values);
    const points = data.map((q,i)=>({
      date:q.date, nav:values[i]!,
      x:data.length===1?256:8+496*i/(data.length-1),
      y:high===low?86:160-148*(values[i]!-low)/(high-low)
    }));
    return {points,low,high,line:points.map(p=>p.x+','+p.y).join(' ')};
  },[curve,initial,period]);
  const last=points.length-1;
  const index=Math.min(last,cursor??last);
  const active=points[index];
  function readAt(e:PointerEvent<SVGSVGElement>){
    const matrix=e.currentTarget.getScreenCTM();
    if(!matrix)return;
    const local=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    setCursor(Math.max(0,Math.min(last,Math.round((local.x-8)*last/496))));
  }
  return <div className="market-curve">
    <nav aria-label="净值区间">{periods.map(label=><button key={label} aria-pressed={period===label}
      onClick={()=>{setCursor(undefined);setPeriod(label);}}>{label==='历史以来'?'历史净值':label}</button>)}</nav>
    {active?<><div className="market-readout"><span>{active.date}&#x3000;净值 <b>{active.nav.toFixed(4)}</b></span>
      <small>区间 {low.toFixed(4)} – {high.toFixed(4)}</small></div>
      <svg viewBox="0 0 512 172" role="img" aria-label="基金净值曲线" tabIndex={0}
        aria-description={active.date+' 净值 '+active.nav.toFixed(4)+'，使用方向键查看各日净值'}
        onPointerMove={readAt} onPointerDown={readAt}
        onPointerLeave={e=>{if(e.pointerType!=='touch')setCursor(undefined);}}
        onBlur={()=>setCursor(undefined)}
        onKeyDown={e=>{
          switch(e.key){
            case 'ArrowLeft':setCursor(Math.max(0,index-1));break;
            case 'ArrowRight':setCursor(Math.min(last,index+1));break;
            case 'Home':setCursor(0);break;
            case 'End':setCursor(last);break;
            case 'Escape':setCursor(undefined);break;
            default:return;
          }
          e.preventDefault();
        }}>
        {[12,49,86,123,160].map(y=><path key={y} d={'M8 '+y+'H504'} stroke="var(--color-line)" strokeDasharray="3 4"/>)}
        <polyline points={line} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" fill="none"/>
        {cursor!=null&&<path d={'M'+active.x+' 8V164'} stroke="var(--color-text-muted)" strokeDasharray="3 3"/>}
        <circle cx={active.x} cy={active.y} r="5" fill="currentColor" stroke="var(--color-card)" strokeWidth="2"/>
      </svg>
      <small>{points[0]?.date}&#x3000;至&#x3000;{points[last]?.date}</small></>:<p>暂无净值记录</p>}
  </div>;
}
