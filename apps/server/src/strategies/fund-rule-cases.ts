import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import type {FundStrategy} from './catalog.js';

const scenarioKeys=['entry','skip','exit','missing'] as const;
const number=z.number().finite().positive();
const bar=z.tuple([number,number,number,z.number().finite().nonnegative()])
 .refine(([close,high,low])=>low<=close&&close<=high,'日线最高价和最低价须覆盖收盘价');
export const fundRuleCases=z.strictObject({
  format:z.literal(1),
  scenarios:z.array(z.strictObject({
    kind:z.enum(scenarioKeys),
    base:bar,
    tail:z.array(bar.nullable()).min(1).max(253),
    weekEnd:z.boolean().optional(),
    monthEnd:z.boolean().optional(),
    calendar:z.array(z.iso.date()).min(2).max(254).optional(),
    referenceEligibility:z.array(z.boolean().nullable()).min(1).max(253).optional(),
  }).superRefine((sample,ctx)=>{
    const {calendar,weekEnd,monthEnd,referenceEligibility,tail}=sample;
    if(calendar){
      if(calendar.length!==tail.length+1||calendar.some((day,index)=>index>0&&day<=calendar[index-1]!))
        ctx.addIssue({code:'custom',path:['calendar'],message:'日历须按交易日严格升序，逐条对应尾部日线，并包含紧随信号日的下一交易日'});
      if(weekEnd!==undefined||monthEnd!==undefined)
        ctx.addIssue({code:'custom',path:['calendar'],message:'已提供日历时，周末和月末由日历计算'});
    }else if(weekEnd===undefined||monthEnd===undefined){
      ctx.addIssue({code:'custom',path:['calendar'],message:'请提供案例日历，或显式提供周末与月末状态'});
    }
    if(referenceEligibility&&(!calendar||referenceEligibility.length!==tail.length))
      ctx.addIssue({code:'custom',path:['referenceEligibility'],message:'历史股票池状态必须逐项对应尾部日线和日历'});
  })).length(4).refine(rows=>new Set(rows.map(row=>row.kind)).size===scenarioKeys.length,
    '须各提供一个入场、拒买、退出和缺数案例'),
});
export type FundRuleCases=z.infer<typeof fundRuleCases>;

export function canVerifyFundRuleCases(strategy:FundStrategy) {
  return Boolean(strategy.mechanical||strategy.composite?.components.every(part=>!('source' in part)));
}

export function fundStrategyPython(root:string) {
  return [
    process.env.CALENDAR_PYTHON,join(root,'runtime','dependencies','python','bin','python'),
    join(root,'runtime','dependencies','python','Scripts','python.exe'),join(root,'.venv','bin','python'),
  ].find(path=>path&&existsSync(path))??(process.platform==='win32'?'python':'python3');
}

const reportSchema=z.array(z.strictObject({
  kind:z.enum(scenarioKeys),observe:z.boolean(),entry:z.boolean(),exit:z.boolean(),missingEntryInput:z.boolean(),passed:z.boolean(),
  retained:z.array(z.strictObject({
    cadence:z.enum(['daily','weekly','monthly']),validSessions:z.number().int().min(1).max(31),
    date:z.iso.date().optional(),age:z.number().int().nonnegative().optional(),
    eligible:z.boolean().nullable().optional(),
  })).optional(),
})).length(4);
export function verifyFundRuleCases(root:string,strategy:FundStrategy,cases:FundRuleCases) {
  if(!canVerifyFundRuleCases(strategy))throw Error('此案例格式适用于直接读取日线的声明式规则');
  if(strategy.composite?.components.some(part=>!('source' in part)&&part.validSessions!==undefined)
    &&cases.scenarios.some(sample=>!sample.calendar))
    throw Error('含周月信号有效期的复合策略，四个案例都须提供交易日日历');
  const execution=spawnSync(fundStrategyPython(root),['-B',join(root,'scripts','check-fund-rule-cases.py')],{
    input:JSON.stringify({strategy,cases}),encoding:'utf8',maxBuffer:32_768,timeout:8_000,windowsHide:true,
  });
  if(execution.error||execution.status!==0)throw Error('本机策略案例运行失败，请检查策略引擎和案例输入');
  const report=reportSchema.parse(JSON.parse(execution.stdout));
  const failed=report.filter(row=>!row.passed);
  if(failed.length){
    const labels={entry:'入场',skip:'拒买',exit:'退出',missing:'缺数'};
    throw Error('策略案例结果不符：'+failed.map(row=>labels[row.kind]).join('、'));
  }
  return report;
}
