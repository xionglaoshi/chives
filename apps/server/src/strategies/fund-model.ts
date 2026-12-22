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
