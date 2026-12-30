import {z} from 'zod';
import {executionPolicy,type ExecutionPolicy} from './execution.js';

const minute=(from:number,to:number)=>z.int().min(from).max(to);
const pct=z.number().min(0).max(100);
const afternoonRule=z.strictObject({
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
export const morningRule=z.strictObject({
  unknownFillPct:z.literal(80).optional(),version:z.literal('morning-v1'),benchmark:z.literal('csi300'),frequency:z.literal('1m'),
  start:minute(576,600),last:minute(576,600),limitDays:z.int().min(1).max(5),
  capMin:z.number().positive(),capMax:z.number().positive(),gainAbove:pct,
  gapMax:z.number().min(-10).max(10),indexMin:z.number().min(-10).max(10),
  openingBreadth:pct,volumePct:pct,minRatio:z.number().nonnegative(),pullPct:pct,
  devPct:pct,minScore:z.number().min(0).max(1),pvFloor:z.number().min(0).max(1),
  burst:z.number().positive(),burstPct:pct,weakPct:pct,trimGain:pct,
  softLoss:pct,hardLoss:pct,sealedBy:minute(571,689),otherBy:minute(571,689),
  slipBps:z.int().min(0).max(200),capacityBps:z.int().min(1).max(10000),
}).refine(r=>r.start<=r.last&&r.capMin<=r.capMax&&r.softLoss<=r.hardLoss&&r.pullPct>0&&
   r.burstPct>0&&r.weakPct>0&&r.trimGain>0&&r.softLoss>0,'早盘参数或时段无效');
export const intradayRule=z.discriminatedUnion('version',[afternoonRule,morningRule]);
export type MorningRule=z.infer<typeof morningRule>;
export type AfternoonRule=z.infer<typeof afternoonRule>;
export type IntradayRule=z.infer<typeof intradayRule>;
export const overnightExample=intradayRule.parse({
  version:'minute-v1',benchmark:'csi300',frequency:'1m',
  start:870,last:895,changeLow:3,changeHigh:5,limitDays:20,limitStyle:'close',
  minRatio:1,turnLow:5,turnHigh:10,capMin:50,capMax:200,
  support:'close',touchPct:.3,confirmBars:1,exitFrom:575,exitBy:600,
  pullbackPct:.8,holdLimit:false,slipBps:10,capacityBps:500,
});
const fields=new Set(['fixedAllocationPct','maxSinglePct','maxTotalPct','maxPositions','maxDailyBuys','allowCodes','excludeCodes']);
export function minuteExecution(value:unknown,rule?:IntradayRule):ExecutionPolicy {
  const p=executionPolicy.parse(value);
  for(const k of Object.keys(p))if(!fields.has(k))throw Error('盘中执行尚不支持该交易限制 '+k);
  if(rule?.version==='morning-v1'){
    if(p.fixedAllocationPct!==undefined||p.maxPositions!==1||p.maxDailyBuys!==1||
       Math.max(rule.weakPct,rule.burstPct)>p.maxSinglePct)
      throw Error('早盘分档要求动态预算、单持仓、每日一次，分档不得超过上限');
    return p;
  }
  if(!p.fixedAllocationPct)throw Error('盘中模拟需明确单次分配比例');
  return p;
}
export const minuteScope='分钟结束后决策，下一分钟按可见盘口、成交容量与概率撮合。缺盘口时仅研究可按分钟量价估算，尾盘竞价不成交。滞后股本、计算涨停价和分钟封板属于研究假设，研究看板不能建账。仅早盘规则可另行严格核账，正式创建后立即启用模拟。';
export const morningGuide='另有独立 morning-v1 早盘隔夜研究。沪深300同步基准，09:36 至 10:00 内确认、近五日内触板、日内新高回落守住均价、逐月双评分、分档预算，次日早盘浮盈减半、条件止损和到期清仓。仅单持仓、每日一次，不设置固定比例。缺模型、同业和年均量资料时不得替代。';
export const minuteGuide=morningGuide+'尾盘主板隔夜可选 kind=intraday，单独提供 intraday 及 execution，不可与日线、模型放行或复合规则混用。时间用北京时间零点后分钟，涨幅上端不含，市值单位亿元，量比对比前五个完整交易日，先创新高、后回踩确认，次日早盘冲高回撤或到期退出，可比较缩量或一字涨停续持。benchmark 优先使用 csi300 对应沪深300同步分钟涨幅，main-equal 为另行明确指定的主板等权，不能互相替代。limitStyle 取 close 或 hit，support 取 close 或 low。execution 只支持 '+[...fields].join('、')+'。'+minuteScope+' 示例参数需说明或确认，不能代替原意 '+JSON.stringify(overnightExample);
