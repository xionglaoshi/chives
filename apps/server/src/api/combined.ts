export {executionPolicy,describePolicy,policyNames,type ExecutionPolicy} from './execution.js';
import { z } from 'zod';
import { mechanicalStrategy } from './mechanical.js';

const definition=z.strictObject({
  default:z.number(),min:z.number(),max:z.number(),label:z.string().min(1),integer:z.literal(true).optional(),
});
export const parameterSchema=z.record(z.string(),z.record(z.string(),definition));
type Definitions=z.infer<typeof parameterSchema>;

export function validateParameters(nativeParameterDefinitions:Definitions,executor:string|undefined,values:Record<string,number>,
  report:(field:string|undefined,message:string)=>void){
  const fields=executor&&Object.hasOwn(nativeParameterDefinitions,executor)?nativeParameterDefinitions[executor]:undefined;
  if(!fields||Object.keys(fields).length!==Object.keys(values).length){
    report(undefined,'必须填写所选执行器登记的全部参数');
    return;
  }
  for(const [key,definition] of Object.entries(fields)){
    const value=Object.hasOwn(values,key)?values[key]:undefined;
    if(value===undefined||value<definition.min||value>definition.max||definition.integer&&!Number.isInteger(value))
      report(key,`${definition.label}必须在 ${definition.min} 至 ${definition.max} 之间`);
  }
}

export function nativeCadence(executor:string){
  return executor==='sector'?'weekly':['momentum','lowvol','dividend','value'].includes(executor)?'monthly':
    ['quality','fscore','cashflow','earnings'].includes(executor)?'financial':'daily';
}

const componentId=z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const vote=z.discriminatedUnion('mode',[
  z.strictObject({mode:z.enum(['all','any'])}),
  z.strictObject({mode:z.literal('weighted'),points:z.number().int().min(1).max(100),matches:z.number().int().min(1).max(8)}),
  z.strictObject({mode:z.literal('confirmation'),primary:componentId,matches:z.number().int().min(1).max(8)}),
]);

const componentFields={
  id:componentId,
  label:z.string().trim().min(1).max(40),
  weight:z.number().int().min(1).max(100),
};
const component=z.union([
  z.strictObject({
    ...componentFields,
    cadence:z.enum(['daily','weekly','monthly']),
    validSessions:z.number().int().min(1).max(31).optional(),
    rule:mechanicalStrategy,
  }),
  z.strictObject({
    ...componentFields,
    cadence:z.enum(['daily','weekly','monthly','financial']),
    source:z.strictObject({executor:z.enum([
      'zhushenglang','turtle','squeeze','pullback','bollinger','spring','gap','nr7','momentum','lowvol','reversal','ma','volume',
      'dividend','sector','quality','fscore','cashflow','value','earnings',
    ]),version:z.literal('v1'),
      parameters:z.record(z.string(),z.number())}),
  }),
]);

export const compositeSchema=(definitions:Definitions)=>z.strictObject({
  version:z.string().regex(/^v[1-9][0-9]*$/),
  components:z.array(component).min(2).max(8),
  buy:vote,
  sell:vote,
  veto:z.array(componentId).max(8),
  maxHoldingSessions:z.number().int().min(1).max(252).optional(),
}).superRefine((spec,ctx)=>{
  const error=(path:string[],message:string)=>ctx.addIssue({code:'custom',path,message});
  const ids=new Set(spec.components.map(part=>part.id));
  if(ids.size!==spec.components.length)error(['components'],'组成规则 ID 不得重复');
  if(spec.components.reduce((total,part)=>total+part.weight,0)!==100)
    error(['components'],'组成规则权重合计必须是100');
  const sources=new Set<string>();
  spec.components.forEach((part,index)=>{
    if(!('source' in part)){
      if(part.cadence==='daily'&&(part.validSessions??1)>1)ctx.addIssue({
        code:'custom',path:['components',index,'validSessions'],message:'日线子规则每天重评，周月规则可保留信号',
      });
      return;
    }
    const executor=part.source.executor;
    const cadence=nativeCadence(executor);
    if(part.cadence!==cadence)ctx.addIssue({
      code:'custom',path:['components',index,'cadence'],message:'原生子规则沿用登记周期',
    });
    if(sources.has(part.source.executor))ctx.addIssue({
      code:'custom',path:['components',index,'source','executor'],message:'同一个原生执行器不能重复投票',
    });
    sources.add(part.source.executor);
    validateParameters(definitions,part.source.executor,part.source.parameters,(field,message)=>ctx.addIssue({
      code:'custom',path:['components',index,'source','parameters',...(field?[field]:[])],message,
    }));
  });
  for(const action of ['buy','sell'] as const){
    const rule=spec[action];
    if('matches' in rule && rule.matches>ids.size)error([action,'matches'],'确认数大于组成规则数');
    if('primary' in rule && !ids.has(rule.primary))error([action,'primary'],'主规则不存在');
  }
  if(new Set(spec.veto).size!==spec.veto.length||spec.veto.some(id=>!ids.has(id)))
    error(['veto'],'退出否决须引用不同的已登记组成规则');
});
