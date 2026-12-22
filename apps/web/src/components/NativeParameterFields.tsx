import {parameterSchema} from '@chives/server/combined';
import rawDefinitions from '../../../../config/fund-native-parameters.json';

const definitions=parameterSchema.parse(rawDefinitions);
export function NativeParameterFields({template,text,change,disabled}:{
  template?:Record<string,unknown>|undefined;text:string;change:(value:string)=>void;disabled:boolean;
}){
  const executor=template?.executor;
  if(typeof executor!=='string'||!Object.hasOwn(definitions,executor)||!template?.nativeParameters)return null;
  const fields=definitions[executor]!;
  const current=template.nativeParameters as Record<string,number>;
  let rules;
  try{rules=JSON.parse(text);}catch{return <p role="status">请先补全下方 JSON，再调整参数。</p>;}
  const values=rules?.nativeParameters;
  if(!values||typeof values!=='object'||Array.isArray(values)||Object.keys(fields).some(k=>!Number.isFinite(values[k])))
    return <p role="status">请核对下方 JSON 中的原生参数。</p>;
  return <fieldset disabled={disabled} className="bot-info__native">
    <legend>调整策略参数</legend>
    {Object.entries(fields).map(([key,field])=><label key={key}>
      {field.label}
      <small>当前 {current[key]} · 范围 {field.min} 至 {field.max}{field.integer?' · 整数':''}</small>
      <input aria-label={field.label} type="number" required min={field.min} max={field.max}
        step={field.integer?1:'any'} defaultValue={values[key]}
        onChange={event=>{
          const n=event.currentTarget.valueAsNumber;
          if(Number.isFinite(n))change(JSON.stringify({...rules,nativeParameters:{...values,[key]:n}},null,2));
        }}/>
    </label>)}
    <small>下方 JSON 同步显示拟议规则。生成提案后，仍需回放核验和批准才能生效。</small>
  </fieldset>;
}
