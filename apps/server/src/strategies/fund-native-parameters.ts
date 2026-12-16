import { readFileSync } from 'node:fs';
import { z } from 'zod';

const definition=z.strictObject({
  default:z.number(),min:z.number(),max:z.number(),label:z.string().min(1),integer:z.literal(true).optional(),
});
export const nativeParameterDefinitions=z.record(z.string(),z.record(z.string(),definition)).parse(
  JSON.parse(readFileSync(new URL('../../../../config/fund-native-parameters.json',import.meta.url),'utf8')),
);

export function validateFundNativeParameters(executor:string|undefined,values:Record<string,number>,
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
