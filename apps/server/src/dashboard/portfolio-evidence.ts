import {callGateway} from './gateway.js';
import type {EstimateKind,Stock} from './portfolio-estimates.js';

export class AwaitingClose extends Error {}
type Row=Record<string,unknown>;
export const estimateInstructions={
  value:'你是总顾问。根据提供的截至交易日的财务报表、盈利、现金流、净资产、股本及可核实的估值倍数独立估算人民币每股合理价格区间。区分单季、累计与TTM，列明估值方法、关键输入与假设，引用至少一项有日期的可复算数据。亏损企业不要套用正市盈率，证据不足时 low 和 high 一并返回 null 并说明原因。仅返回 JSON，字段 code、asOf、low、high、basis。',
  outlook:'你是总顾问。根据截至指定收盘日的日线，分析趋势、量能、波动与可能的失效条件，预测未来20个交易日方向。引用带日期的价格与量能或趋势证据。score 为 -5 至 5 的整数，负数看跌，正数看涨，0 只表示中性，证据不足使用 null。仅返回 JSON，字段 code、asOf、score、basis。',
};
export async function estimateEvidence(baseUrl:string,stock:Stock,kind:EstimateKind,asOf:string){
  const call=async(tool:string,args:Row)=>{
    const r=await callGateway<Row>({baseUrl,timeoutMs:25_000},tool,{code:stock.code,...args});
    if(tool==='market_bars'&&r.stale)throw new AwaitingClose('行情来源尚未提供该交易日的有效数据。');
    if(r.stale||r.data?.code!==stock.code)throw Error('行情或财务来源未能提供该证券的有效数据。');
    return r.data;
  };
  const prices=await call('market_bars',{interval:'1d',adjust:'none',limit:250,end:asOf});
  const bars=(Array.isArray(prices.bars)?prices.bars:[]).filter((r):r is Row=>r&&typeof r.time==='string'&&r.time.slice(0,10)<=asOf&&typeof r.close==='number'&&r.close>0)
    .sort((a,b)=>String(a.time).localeCompare(String(b.time)));
  if(!bars.length||String(bars.at(-1)!.time).slice(0,10)!==asOf)throw new AwaitingClose('尚未取得该交易日的收盘行情，保留已有结果。');
  const base={code:stock.code,name:stock.name,asOf,close:bars.at(-1),priceSource:'market_bars · 不复权日线'};
  if(kind==='outlook'){
    if(bars.length<20)throw Error('可核实日线少于20根，暂无法判断后市。');
    return {...base,bars:bars.map(b=>[b.time,b.open,b.high,b.low,b.close,b.volume_shares]),columns:['交易日','开','高','低','收','成交量（股）']};
  }
  const [fin,multiples]=await Promise.all([call('company_financials',{statement:'indicators',periods:8}),
    call('company_valuation',{scope:'stock',years:1}).catch(()=>null)]);
  const periods=(Array.isArray(fin.periods)?fin.periods:[]).filter((r:Row)=>typeof r.report_date==='string'&&r.report_date<=asOf&&(!r.announce_date||String(r.announce_date).slice(0,10)<=asOf));
  if(!periods.length)throw Error('缺少可核实的已披露财务报表，保留已有估值。');
  const current=multiples?.current as Row|undefined;
  return {...base,financialSource:'company_financials',periods,valuationSource:'company_valuation',
    multiples:current&&String(current.date).slice(0,10)===asOf?{current,percentile:multiples?.percentile}:null};
}
