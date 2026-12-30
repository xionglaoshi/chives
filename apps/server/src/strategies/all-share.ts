import {readFileSync,statSync,mkdirSync,writeFileSync,linkSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';
import type {FundStudy} from '../bots/fund-study.js';
import type {FundDay} from './fund.js';

export const MARKET_CODE='H00985';
export const MARKET_PRICE='000985.SH';
export const marketPolicy='大盘走势、业绩比较、超额、研究分段和评测统一用中证全指全收益指数（H00985）同日收盘，缺失标明待核。盘中大盘参考单列中证全指价格指数（000985.SH）。交易信号的指数由 Bot 创建时的策略决定，策略详解、职责与人格须按实说明，不能把业绩基准套入交易规则。';
let cache:{key:string;prices:ReadonlyMap<string,number>}|undefined;

// Rebase historical comparisons without touching the signed trades, minute units or evidence.
const pathFor=(root:string)=>join(process.env.CN_DAILY_STORE_DB?dirname(process.env.CN_DAILY_STORE_DB):join(root,'runtime','marketdata'),'H00985.json');
export function allShare(root:string):ReadonlyMap<string,number>{
  const file=pathFor(root);
  try{
    const st=statSync(file);
    const key=[file,st.ino,st.mtimeMs,st.size].join('|');
    if(cache?.key===key)return cache.prices;
    const data=JSON.parse(readFileSync(file,'utf8'));
    if(data.code!==MARKET_CODE||data.provider!=='https://www.csindex.com.cn/csindex-home/perf/index-perf')return new Map();
    const prices=new Map<string,number>();
    for(const [date,close] of Object.entries(data.closes)){
      if(!/^\d{4}-\d\d-\d\d$/.test(date)||typeof close!=='number'||!Number.isFinite(close)||close<=0)return new Map();
      prices.set(date,close);
    }
    cache={key,prices};
    return prices;
  }catch{return new Map();}
}

// The ledger's benchmark belongs to the strategy, including its own units.
// Never fall back to that field when the comparison series is unavailable.
export function comparison(prices:ReadonlyMap<string,number>,day:FundDay):FundDay{
  const {benchmark,...rest}=day;
  const value=prices.get(day.date);
  return value?{...rest,benchmark:value}:rest;
}

export function compareStudy(study:FundStudy,prices:ReadonlyMap<string,number>):FundStudy{
  const first=prices.get(study.dates[0]!);
  return {...study,benchmarkCode:MARKET_CODE,benchmark:study.dates.map(d=>{
    const p=prices.get(d);
    return first&&p?Math.round(p*1e6/first):0;
  })};
}

// New installations may reuse a verified hub snapshot. Never overwrite a
// concurrent direct refresh. Only the official feed updates an existing file.
export async function seedAllShare(root:string,calendar:readonly string[],through:string,load:()=>Promise<unknown>){
  if(allShare(root).size)return;
  const data=await load() as {code?:string;provider?:string;closes?:Record<string,number>};
  const days=calendar.filter(d=>d>='2004-12-31'&&d<=through);
  if(data?.code!==MARKET_CODE||data.provider!=='https://www.csindex.com.cn/csindex-home/perf/index-perf'||
    !data.closes||!days.length||days.some(day=>!Number.isFinite(data.closes![day])||!(data.closes![day]!>0)))
    throw Error('中证全指全收益数据不完整');
  const file=pathFor(root),tmp=file+'.'+randomUUID();
  mkdirSync(dirname(file),{recursive:true});
  try{
    const closes=Object.fromEntries(days.map(day=>[day,data.closes![day]]));
    writeFileSync(tmp,JSON.stringify({code:MARKET_CODE,provider:data.provider,closes}),{flag:'wx',mode:0o600});
    linkSync(tmp,file);
  }finally{rmSync(tmp,{force:true});}
}
