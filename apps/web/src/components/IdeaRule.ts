import type {Rule} from './IdeaTrial';
export const ops:Record<string,string>={gt:'＞',gte:'≥',lt:'＜',lte:'≤',eq:'＝'};
export function describeRule({rule:r,vote}:{rule:Rule;vote?:string}){
 if(vote)return '唐奇安与 NR7 · '+(vote==='all'?'全部通过':'至少一票');
 const line=r.metric==='sma'?r.period+' 日收盘均价（含当日）':
   '前 '+r.period+' 日'+(r.metric==='prior_high'?'最高价':'最低价');
 const filter=r.filter==='volume_ratio'?'当日成交量 ÷ 前 '+r.length+' 日均量':'近 '+r.length+' 日涨幅';
 const value=r.filter==='volume_ratio'?String(r.threshold):Number((r.threshold*100).toPrecision(12))+'%';
 return '收盘价 '+ops[r.compare]+' '+line+'，'+filter+' '+ops[r.op]+' '+value;
}
