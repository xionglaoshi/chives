import {z} from 'zod';

// Percentages are percentage points. Refuse fractions of a basis point rather than rounding up.
const pct=z.number().positive().max(100).refine(n=>Math.abs(n*100-Math.round(n*100))<1e-7,'百分比最多两位小数');
const count=z.number().int().min(1).max(10000);
const money=z.number().positive();
const codes=z.array(z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/)).min(1).max(1000);
const sectors=z.array(z.string().trim().regex(/^\d{2}$/,'请使用两位申万一级行业代码')).min(1).max(100);
export const executionPolicy=z.strictObject({
  maxSinglePct:pct,maxTotalPct:pct,maxPositions:count,
  maxDailyBuys:count.optional(),maxDailyBuyPct:pct.optional(),maxSectorPct:pct.optional(),
  cooldownSessions:count.optional(),lossCooldownSessions:count.optional(),
  maxHoldingSessions:count.optional(),stopLossPct:pct.optional(),takeProfitPct:money.optional(),trailingStopPct:pct.optional(),
  buyWeekdays:z.array(z.number().int().min(1).max(5)).min(1).max(5).optional(),
  maxOpenGapPct:z.number().min(-100).max(100).optional(),minPrice:money.optional(),maxPrice:money.optional(),
  minVolumeRatio:z.number().nonnegative().optional(),maxChangePct:z.number().min(-100).max(100).optional(),
  maxRank:count.optional(),allowCodes:codes.optional(),excludeCodes:codes.optional(),
  allowBoards:z.array(z.enum(['主板','科创板','创业板','北交所'])).min(1).max(4).optional(),
  allowSectors:sectors.optional(),excludeSectors:sectors.optional(),
}).superRefine((p,ctx)=>{
  const invalid=(message:string)=>ctx.addIssue({code:'custom',message});
  if(p.maxSinglePct>p.maxTotalPct)invalid('单票上限不可高于总仓上限');
  if((p.minPrice??0)>(p.maxPrice??Infinity))invalid('最低价不可高于最高价');
  if(p.allowCodes?.some(k=>p.excludeCodes?.includes(k))||p.allowSectors?.some(k=>p.excludeSectors?.includes(k)))
    invalid('同一股票或行业不得同时列入允许和排除清单');
});
export type ExecutionPolicy=z.infer<typeof executionPolicy>;
export const policyNames:Record<keyof ExecutionPolicy,string>={
 maxSinglePct:'单票上限 %',maxTotalPct:'总仓上限 %',maxPositions:'最多持股数',
 maxDailyBuys:'每日最多新买',maxDailyBuyPct:'每日买入上限 %',maxSectorPct:'单行业上限 %',
 cooldownSessions:'卖出后冷却交易日',lossCooldownSessions:'亏损卖出后冷却交易日',
 maxHoldingSessions:'最长持有交易日',stopLossPct:'收盘止损 %',takeProfitPct:'收盘止盈 %',trailingStopPct:'收盘高点回撤退出 %',
 buyWeekdays:'允许买入的星期',maxOpenGapPct:'开盘可成交价较昨收最大涨幅 %',minPrice:'最低买入价',maxPrice:'最高买入价',
 minVolumeRatio:'最低信号量比',maxChangePct:'信号日涨幅上限 %',maxRank:'候选排名上限',
 allowCodes:'限选股票',excludeCodes:'排除股票',allowBoards:'限选板块',allowSectors:'限选行业',excludeSectors:'排除行业',
};
export function describePolicy(policy:ExecutionPolicy){
  return (Object.keys(policyNames) as (keyof ExecutionPolicy)[]).flatMap(k=>{
    const value=policy[k];if(value==null)return [];
    const label=policyNames[k];
    return [label.replace(' %','')+' '+(Array.isArray(value)?value.join('、'):value)+(label.endsWith('%')?'%':'')];
  });
}
