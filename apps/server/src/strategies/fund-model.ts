import {describePolicy} from '../api/execution.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ModelProviderStore } from '../settings/model-provider.js';
import { summarize } from '../settings/style-assessment.js';
import type { FundStrategy } from './catalog.js';
import { allocationSchema,sizingPrompt,type Planner } from './fund-decisions.js';

const buyIntents=['试建仓位','优先配置','分散配置'] as const;
const budgetIntent=z.enum([...buyIntents,'保留现金','控制集中度','等待更明确信号']);
const modelAllocation=z.strictObject({decisions:z.array(z.strictObject({
  ...allocationSchema.shape.decisions.element.pick({code:true,budget:true}).shape,
  reason:budgetIntent,
}).refine(({budget,reason})=>(budget>0)===buyIntents.some(intent=>reason===intent),
  {path:['reason'],message:'预算意图须与是否分配资金一致'}))});

export async function planWithFundModel(provider:ModelProviderStore,model:string,spec:FundStrategy,
  input:Parameters<Planner>[0],runtime:Parameters<Planner>[1],beforeCall?:()=>void):ReturnType<Planner>{
  const evidence=[
    ...(spec.execution?['引擎强制执行以下上限，以组合净值计，含买入费用。'+describePolicy(spec.execution).join('，')]:[]),
    '所有候选的入场资格已由策略引擎核验。entryChecks 中 actual 是实测值，threshold 是比较阈值，passed 是该项规则的结果。观察与买入条件分别判断。',
    'reason 只填写所选的预算意图。正预算使用「试建仓位」「优先配置」「分散配置」。零预算使用「保留现金」「控制集中度」「等待更明确信号」。照抄一个选项，禁止追加描述。界面独立显示行情及策略条件。',
    '每条只返回 code、budget、reason 三个字段。只允许返回一个 JSON 对象，字段以外的内容会使本批失败。',
  ].join(' ');
  const prompt=(spec.executor??spec.id)==='zhushenglang'?[sizingPrompt,...(spec.executor?[spec.persona,spec.rules]:[]),evidence].join(' '):[
    sizingPrompt.replaceAll('主升浪',spec.name),spec.persona,spec.rules,
    evidence,
    'anchor、target、adjusted、atr 采用同一复权基准，price 是未复权报价。recentHigh5 只表示近五日最高价，区间突破阈值读 entryChecks 对应条件。',
  ].join(' ');
  runtime.onRequest(model,prompt,createHash('sha256').update(prompt).digest('hex'));
  const output=await summarize(provider,model,input,prompt,modelAllocation,spec.botId,undefined,
    {signal:runtime.signal,onReceipt:runtime.onReceipt,...(beforeCall?{beforeCall}:{})});
  return output.decisions.map(row=>({...row,reasonSource:'model-selection'}));
}

/** Deliberately project an allowlist. Date, issuer, raw evidence text, attachments,
 * future adjustment levels and account IDs must never enter the model request. */
export function blindDecision(input:Parameters<Planner>[0]){
  const ids=new Map<string,string>();
  const label=(code:string)=>{
    if(!ids.has(code))ids.set(code,'S'+(ids.size+1));
    return ids.get(code)!;
  };
  const ratio=(a:unknown,b:unknown)=>typeof a==='number'&&typeof b==='number'&&b>0&&Number.isFinite(a/b)?
    Math.round(a/b*10000)/10000:null;
  const candidates=input.candidates.map(c=>({
    code:label(c.code),change:c.change,gap:c.gap,volumeRatio:c.volumeRatio,
    relativeAnchor:ratio(c.evidence?.adjusted,c.evidence?.anchor),
    relativeTarget:ratio(c.evidence?.adjusted,c.evidence?.target),
    relativeAtr:ratio(c.evidence?.atr,c.evidence?.adjusted),
    checks:c.entryChecks?.map(e=>({passed:e.passed,ratio:ratio(e.actual,e.threshold)}))
  }));
  const positions=input.positions.map(p=>({code:label(p.code),value:Math.round(p.close*p.shares*100)/100,
    relativeCost:ratio(p.close*p.shares,p.cost)}));
  const reserved=input.reserved.map(r=>({code:label(r.code),budget:r.budget}));
  return {candidates,positions,reserved,cash:input.cash,batch:input.batch};
}

export async function planHistorical(provider:ModelProviderStore,model:string,spec:FundStrategy,
  input:Parameters<Planner>[0],runtime:Parameters<Planner>[1]):ReturnType<Planner>{
  const view=blindDecision(input);
  const prompt=[
    '你在做基金模拟仓位分配。仅根据本次给出的匿名数据判断，不调用工具，不推测证券、日期和后续走势。候选已由策略核验并按优先级排列。',
    'change 为涨跌幅小数，volumeRatio 为量比，relativeAnchor、relativeTarget 是价格相对策略参考值及目标的比值，relativeAtr 是波动相对价格的比例。relativeCost 为持仓市值除以成本。checks 为条件是否满足及数值比。缺值不推测。',
    spec.execution?describePolicy({...spec.execution,allowCodes:undefined,excludeCodes:undefined,allowSectors:undefined,excludeSectors:undefined,allowBoards:undefined}).join('，'):'',
    '现金 cash 已扣除 reserved。只给 candidates 每个 code 逐一返回一次，budget 为含费用的元金额。合计不得超过现金，可全部观望。正预算的 reason 只能为试建仓位、优先配置或分散配置，零预算只能为保留现金、控制集中度或等待更明确信号。',
    '仅返回 JSON 格式 {"decisions":[{"code":"S1","budget":0,"reason":"保留现金"}]}。',
  ].join(' ');
  runtime.onRequest(model,prompt,createHash('sha256').update(prompt).digest('hex'));
  const result=await summarize(provider,model,view,prompt,modelAllocation,spec.botId,undefined,
    {signal:runtime.signal,onReceipt:runtime.onReceipt});
  return result.decisions.map(row=>{
    const i=view.candidates.findIndex(c=>c.code===row.code);
    if(i<0)throw Error('历史模型返回了候选以外的编号');
    return {...row,code:input.candidates[i]!.code,reasonSource:'model-selection' as const};
  });
}
