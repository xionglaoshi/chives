import { createHash } from 'node:crypto';
import { z } from 'zod';

const metricName=z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const lag=z.number().int().min(0).max(30).optional();
const metric=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('close'),lag}),
  z.strictObject({kind:z.enum(['sma','prior_high','prior_low','volume_ratio','return']),
    sessions:z.number().int().min(1).max(252),lag}),
]);
const condition=z.strictObject({
  left:metricName,op:z.enum(['gt','gte','lt','lte','eq']),right:z.union([metricName,z.number()]),
  multiplier:z.number().positive().optional(),
});

export const mechanicalStrategy=z.strictObject({
  version:z.string().regex(/^v[1-9][0-9]*$/),
  metrics:z.record(metricName,metric),
  observe:z.array(condition).min(1).max(12),
  buy:z.array(condition).min(1).max(12),
  sell:z.array(condition).min(1).max(12),
  rank:z.strictObject({metric:metricName,order:z.enum(['ascending','descending'])}),
  maxHoldingSessions:z.number().int().min(1).max(252).optional(),
}).superRefine((rule,ctx)=>{
  const keys=Object.keys(rule.metrics);
  if(!keys.length||keys.length>16)ctx.addIssue({code:'custom',path:['metrics'],message:'策略须定义 1 至 16 项指标'});
  for(const [name,metric] of Object.entries(rule.metrics)){
    if('sessions' in metric&&metric.sessions+(metric.lag??0)>252)
      ctx.addIssue({code:'custom',path:['metrics',name],message:'指标需求超出 252 个交易日'});
  }
  for(const group of ['observe','buy','sell'] as const){
    for(const [index,condition] of rule[group].entries()){
      for(const field of ['left','right'] as const){
        const operand=condition[field];
        if(typeof operand==='string'&&!Object.hasOwn(rule.metrics,operand))
          ctx.addIssue({code:'custom',path:[group,index,field],message:'指标未定义'});
      }
    }
  }
  if(!Object.hasOwn(rule.metrics,rule.rank.metric))
    ctx.addIssue({code:'custom',path:['rank','metric'],message:'排名指标未定义'});
});
export type MechanicalStrategy=z.infer<typeof mechanicalStrategy>;

export function ruleDigest(rule:unknown,cadence:string){
  const sort=(value:unknown):unknown=>Array.isArray(value)?value.map(sort):value&&typeof value==='object'
    ?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b,'en')).map(([key,content])=>[key,sort(content)])):value;
  return createHash('sha256').update(JSON.stringify(sort({rule,cadence}))).digest('hex');
}
