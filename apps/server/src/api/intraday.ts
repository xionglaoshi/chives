import {z} from 'zod';
import {executionPolicy,type ExecutionPolicy} from './execution.js';

const minute=(from:number,to:number)=>z.int().min(from).max(to);
const pct=z.number().min(0).max(100);
export const intradayRule=z.strictObject({
  version:z.literal('minute-v1'),benchmark:z.enum(['csi300','main-equal']),frequency:z.literal('1m'),
  // Signal times are exchange minutes since midnight. 14:56 is the final continuous fill.
  start:minute(781,895),last:minute(781,895),changeLow:z.number().min(-10).max(10),changeHigh:pct,
  limitDays:z.int().min(1).max(20),limitStyle:z.enum(['close','hit']),
  minRatio:z.number().min(0).max(100),turnLow:pct,turnHigh:pct,
  capMin:z.number().nonnegative(),capMax:z.number().positive(),
  support:z.enum(['close','low']),touchPct:pct,confirmBars:z.int().min(1).max(30),
  exitFrom:minute(571,688),exitBy:minute(571,689),pullbackPct:pct,
  holdLimit:z.boolean(),slipBps:z.int().min(0).max(200),capacityBps:z.int().min(1).max(10000),
}).refine(r=>r.start<=r.last&&r.changeLow<r.changeHigh&&r.turnLow<=r.turnHigh&&r.capMin<=r.capMax&&r.exitFrom<=r.exitBy,
  '时段、涨幅、换手率或市值上下界无效');
export type IntradayRule=z.infer<typeof intradayRule>;
export const overnightExample=intradayRule.parse({
  version:'minute-v1',benchmark:'csi300',frequency:'1m',
  start:870,last:895,changeLow:3,changeHigh:5,limitDays:20,limitStyle:'close',
  minRatio:1,turnLow:5,turnHigh:10,capMin:50,capMax:200,
  support:'close',touchPct:.3,confirmBars:1,exitFrom:575,exitBy:600,
  pullbackPct:.8,holdLimit:false,slipBps:10,capacityBps:500,
});
const fields=new Set(['fixedAllocationPct','maxSinglePct','maxTotalPct','maxPositions','maxDailyBuys','allowCodes','excludeCodes']);
export function minuteExecution(value:unknown):ExecutionPolicy {
  const p=executionPolicy.parse(value);
  for(const k of Object.keys(p))if(!fields.has(k))throw Error('盘中执行尚不支持该交易限制 '+k);
  if(!p.fixedAllocationPct)throw Error('盘中模拟需明确单次分配比例');
  return p;
}
export const minuteScope='按已结束的一分钟检查，下一可交易分钟按量价、参与率和滑点估算，尾盘竞价不成交。滞后股本、计算涨停价和分钟封板属于研究假设，缺少逐笔队列及盘中真实经营核验，不可作为正式建账依据。';
export const minuteGuide='尾盘主板隔夜可选 kind=intraday，单独提供 intraday 及 execution，不可与日线、模型放行或复合规则混用。时间用北京时间零点后分钟，涨幅上端不含，市值单位亿元，量比对比前五个完整交易日，先创新高、后回踩确认，次日早盘冲高回撤或到期退出，可比较缩量或一字涨停续持。benchmark 优先使用 csi300 对应沪深300同步分钟涨幅，main-equal 为另行明确指定的主板等权，不能互相替代。limitStyle 取 close 或 hit，support 取 close 或 low。execution 只支持 '+[...fields].join('、')+'。'+minuteScope+' 示例参数需说明或确认，不能代替原意 '+JSON.stringify(overnightExample);
