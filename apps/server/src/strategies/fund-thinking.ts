import { z } from 'zod';
import type { FundReview, WaveStock } from '../api/protocol.js';
import type { FundDay } from './fund.js';

const core={id:z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),title:z.string().trim().min(4).max(100),
  cooldown:z.number().int().min(1).max(20)};
const metricName=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const strategyCheck=z.strictObject({...core,kind:z.literal('metric'),scope:z.enum(['watch','entry','held']),
  metric:metricName,op:z.enum(['lte','gte']),threshold:z.number(),
  relativeTo:metricName.optional(),relativeToEntry:z.literal(true).optional()})
  .refine(rule=>!rule.relativeToEntry||rule.scope==='held'&&!!rule.relativeTo,'入场证据比较须声明持仓范围和参考指标');
export const fundThinkingPolicy=z.strictObject({version:z.literal(1),rules:z.array(strategyCheck).min(1).max(8)})
  .refine(policy=>new Set(policy.rules.map(rule=>rule.id)).size===policy.rules.length,'主动思考规则 ID 不得重复');
export type FundThinkingPolicy=z.infer<typeof fundThinkingPolicy>;
type Finding=NonNullable<FundReview['thinking']>[number];

function metric(row:WaveStock,field:string,entry?:WaveStock['evidence']){
  const raw:Record<string,unknown>=entry?{...entry,...entry.mechanicalMetrics}:
    {...row.evidence,...row.evidence?.mechanicalMetrics,gap:row.gap,volumeRatio:row.volumeRatio,
      ma10_count:row.main?.ma10_count,ma10_obs_left:row.main?.ma10_obs_left};
  const value=raw[field];
  return typeof value==='number'&&Number.isFinite(value)?value:undefined;
}

export function fundThinking({policy,day,history,version,complete,watch,entries,positions,drawdown,composite}: {
  policy?:FundThinkingPolicy|undefined;day:FundDay;history:readonly FundDay[];complete:boolean;
  version:string;
  watch:readonly WaveStock[];entries:readonly WaveStock[];positions:readonly WaveStock[];drawdown:boolean;composite:boolean;
}):Finding[]{
  const output:Finding[]=[];
  function add(id:string,title:string,detail:string,codes:readonly string[],cooldown:number){
    if(history.slice(-cooldown).some(previous=>previous.closeReview?.version===version
      &&previous.closeReview.thinking?.some(item=>item.id===id)))return;
    output.push({id,title,detail,codes:[...new Set(codes)].slice(0,8),snapshot:day.snapshot});
  }
  if(!complete)add('common_data','策略资料待核','当日数据覆盖或子规则证据不齐，核对缺失来源后再研判。',[],1);
  if(drawdown)add('common_drawdown','回撤扩大','当前净值回撤超过此前记录，复查持仓、信号和成交差异。',day.positions.map(p=>p.code),3);
  const blocked=day.trades.filter(row=>row.side==='卖出'&&(row.price===null||row.status==='部分成交'));
  if(blocked.length)add('common_exit','退出受阻','检查实际盘口、交易限制和剩余持仓，保留原退出依据。',blocked.map(row=>row.code),1);
  const leaving=day.pending.filter(order=>order.side==='卖出');
  if(leaving.length)add('common_invalid','持仓退出条件已触发','查看待退出委托的原策略依据和有效期。',leaving.map(row=>row.code),1);
  const missed=day.trades.filter(row=>row.side==='买入'&&(row.price===null||row.status==='部分成交'));
  if(missed.length)add('common_execution','计划与成交存在差异','按订单核对未成交、部分成交及对应盘口。',missed.map(row=>row.code),1);
  if(!complete)return output;
  if(watch.length&&!entries.length)add('common_watch','观察条件成立','本期有观察对象，可继续核对入场条件。',watch.map(row=>row.code),3);
  if(entries.length)add('common_entries','出现可买入信号','候选仍须经过账户资金分配及实时报价检查。',entries.map(row=>row.code),1);
  if(composite){
    const candidates=new Set(entries.map(row=>row.code));
    const split=watch.filter(row=>!candidates.has(row.code)&&(metric(row,'composite_buy_points')??0)>0);
    if(split.length)add('common_split','组合仅部分条件符合','核对权重、确认条件和否决证据。',split.map(row=>row.code),2);
  }
  const scopes={watch,entry:entries,held:positions};
  const heldEntries=new Map(day.positions.map(position=>[position.code,position.entry]));
  for(const rule of policy?.rules??[]){
    const hits=scopes[rule.scope].flatMap(row=>{
      const value=metric(row,rule.metric);
      const entry=heldEntries.get(row.code);
      const baseline=rule.relativeTo?rule.relativeToEntry
        ?entry&&metric(row,rule.relativeTo,entry)
        :metric(row,rule.relativeTo):1;
      if(value===undefined||baseline===undefined||baseline<=0)return [];
      const limit=rule.threshold*baseline;
      return (rule.op==='gte'?value>=limit:value<=limit)?[{code:row.code,value,limit}]:[];
    });
    if(hits.length)add('rule_'+rule.id,rule.title,
      hits.slice(0,4).map(row=>`${row.code} 实际 ${Number(row.value.toPrecision(6))}，参考 ${Number(row.limit.toPrecision(6))}`).join('。'),
      hits.map(row=>row.code),rule.cooldown);
  }
  return output;
}
