// CNINFO 1222544408, effective at the open. This is a one-for-one code
// change only, not an exchange ratio or a generic merger rule.
const effective='2025-02-17';
export function sessionCode(code:string,date:string){
  return code==='300114.SZ'&&date>=effective?'302132.SZ':code;
}

// Scope the conversion to items carried across the boundary. Do not mutate
// settled days, evidence, raw quotes, or original decisions.
export function carrySecurity<T extends {code:string;name:string}>(items:readonly T[],prior:string|undefined,date:string):T[]{
  if(!prior||prior>=effective||date<effective)return [...items];
  if(items.some(x=>x.code==='300114.SZ')&&items.some(x=>x.code==='302132.SZ'))
    throw Error('中航电测换码前后证券同时存在，须复核持仓或委托');
  return items.map(item=>item.code==='300114.SZ'
    ?{...item,code:sessionCode(item.code,date),name:'中航成飞'}:item);
}

// Only for looking up a carried holding's original signal bar.
export function signalBarCode(code:string,signal:string){
  return code==='302132.SZ'&&signal<effective?'300114.SZ':code;
}
