import { createHash } from 'node:crypto';
export {mechanicalStrategy,type MechanicalStrategy} from '../api/mechanical.js';

export function ruleDigest(rule:unknown,cadence:string){
  const sort=(value:unknown):unknown=>Array.isArray(value)?value.map(sort):value&&typeof value==='object'
    ?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b,'en')).map(([key,content])=>[key,sort(content)])):value;
  return createHash('sha256').update(JSON.stringify(sort({rule,cadence}))).digest('hex');
}
