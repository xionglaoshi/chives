import './ValuationRange.css';

export type EstimateKind = 'value'|'outlook';
type ResultStatus={state:'queued'|'working'|'done'|'error'|'waiting';day:string;asOf?:string;basis?:string;error?:string};
export type EstimateRange = {value?:ResultStatus|null;outlook?:ResultStatus|null;low:number|null;high:number|null;valuationKind?:string;score?:number|null};
const format = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});

function valuationComparison(estimate: EstimateRange|undefined|null, price: number|undefined|null) {
  const low = estimate?.low, high = estimate?.high;
  if (typeof low !== 'number' || typeof high !== 'number' ||
      !Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || low > high) return null;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0)
    return {low, high, tone:'unpriced', comparison:null};
  const tone = price < low ? 'below' : price > high ? 'above' : 'inside';
  const reference = tone === 'below' ? low : tone === 'above' ? high : low + (high-low)/2;
  const gap = Math.abs((price-reference)/reference);
  if (tone === 'inside' && gap <= Number.EPSILON)
    return {low, high, tone, comparison:'现价与估值中位数持平'};
  const label = tone === 'below' ? '估值下限' : tone === 'above' ? '估值上限' : '估值中位数';
  const percent = format.format(gap*100);
  return {low, high, tone, comparison:`现价${price<reference?'低于':'高于'}${label} ${percent==='0'?'<0.01':percent}%`};
}

export function ValuationRange({estimate,price,showCurrency=true,showComparison=false}: {estimate:EstimateRange|undefined|null;price:number|undefined|null;showCurrency?:boolean;showComparison?:boolean}) {
  const range=valuationComparison(estimate,price);
  if(!range)return emptyResult(estimate?.value);
  return <>
    <span className={'valuation-range--'+range.tone}>{showCurrency && '¥'}{format.format(range.low)}–{format.format(range.high)}</span>
    {showComparison && range.comparison && <small className="valuation-range__comparison">{range.comparison}</small>}
  </>;
}

export function ValuationNotice() {
  return <small className="valuation-notice">总顾问估算合理股价，总顾问预测未来 20 个交易日的走势。可手动测算，交易日收盘后自动更新。结果仅供研究参考。</small>;
}

function OutlookFaces({score}:{score:number}) {
  const direction=score>0?'up':score<0?'down':'neutral';
  const label=score>0?'看涨':score<0?'看跌':'中性';
  return <span className={`valuation-outlook valuation-outlook--${direction}`} role="img"
    aria-label={score===0?label:`${label} ${Math.abs(score)} 档`} title={`未来 20 个交易日 · ${label}`}>
    <span className="valuation-outlook__label">{label}</span>
    {Array.from({length:Math.max(1,Math.abs(score))},(_,index)=>
      <svg key={index} viewBox="0 0 24 24" width="20" height="20" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10"/>
        {score===0?<path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1.2.8-1.5 1.2-1.5 2.2m0 3.3h.01"/>:<>
          <path d="M8 9h.01m8 0h.01"/>
          <path d={score>0?'M7.5 13.5c2 3.8 7 3.8 9 0':'M7.5 16c2-3 7-3 9 0m1-4.5v1'}/>
        </>}
      </svg>)}
  </span>;
}

export function ValuationOutlook({estimate}: {estimate: EstimateRange|null|undefined}) {
  return estimate?.score == null ? emptyResult(estimate?.outlook) : <OutlookFaces score={estimate.score}/>;
}

const insufficient='Chives现有能力无法得出测算结果';
function emptyResult(status:ResultStatus|null|undefined){
  return status?.asOf||status?.state==='done'?insufficient:'尚未执行测算';
}
export function estimatePending(status:ResultStatus|null|undefined){
  return status?.state==='queued'||status?.state==='working';
}
export function EstimateCell({kind,estimate,price,unavailable}:{kind:EstimateKind;estimate:EstimateRange|null|undefined;price?:number|null;unavailable?:string|undefined}){
  const status=estimate?.[kind];
  const detail=[status?.asOf,status?.basis,status?.error].filter(Boolean).join(' · ');
  const lastInsufficient=status?.error?.startsWith('本期依据不足，保留上次结果。');
  const state=unavailable||(status?.state==='waiting'?'等待收盘行情':status?.state==='queued'?'已排队':status?.state==='working'?'测算中…':
    status?.state==='error'?(lastInsufficient?insufficient:'测算失败，可重新测算'):null);
  return <div className="portfolio-estimate" title={detail||undefined}>
    {state??(kind==='value'?<ValuationRange estimate={estimate} price={price} showCurrency={false} showComparison/>:<ValuationOutlook estimate={estimate}/>)}
  </div>;
}
