import {execFile} from 'node:child_process';
import {statSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fundStrategyPython} from './fund-rule-cases.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {Observation} from './market-selection.js';

type Touch={code:string;name:string;dates:string[];limit:number;close:number;latest?:number;sealed:boolean;main:boolean};
type Window={missing:string[];stocks:Touch[]};
const collect=promisify(execFile);
const cache=new Map<string,{expires:number;request:Promise<Window>}>();
function revision(path:string){
  const f=statSync(path,{throwIfNoEntry:false});
  return f?[f.ino,f.size,f.mtimeMs].join('.'):'';
}

// Shared raw market facts only. Apply each Bot's universe after reading the cache.
async function load(repo:string,daily:string,sessions:string[],at:Date){
  const key=[repo,daily,...sessions,revision(daily),revision(daily+'-wal')].join('|');
  const now=Date.now();
  for(const [k,v] of cache)if(v.expires<=now)cache.delete(k);
  const hit=cache.get(key);
  if(hit)return hit.request;
  const request=collect(fundStrategyPython(repo),['-B',join(repo,'scripts','fund_limit_watch.py'),daily,at.toISOString(),...sessions],
    {cwd:repo,timeout:6000,maxBuffer:3*1024*1024}).then(({stdout})=>JSON.parse(stdout) as Window);
  if(cache.size>=8)cache.delete(cache.keys().next().value!);
  cache.set(key,{expires:now+300000,request});
  try{return await request;}
  catch(error){cache.delete(key);throw error;}
}

export function touchObservation(frame:Window,sessions:string[],policy:ExecutionPolicy|undefined):Observation{
  const inside=(s:Touch)=>s.main&&!policy?.excludeCodes?.includes(s.code)&&(!policy?.allowCodes||policy.allowCodes.includes(s.code));
  const stocks=[...frame.stocks].sort((a,b)=>Number(inside(b))-Number(inside(a))||
    b.dates.at(-1)!.localeCompare(a.dates.at(-1)!)||b.dates.length-a.dates.length||a.code.localeCompare(b.code));
  const main=stocks.filter(inside).length;
  const range=sessions[0]+' 至 '+sessions.at(-1);
  return {codes:stocks.map(x=>x.code),touch:true,ready:!frame.missing.length,
    info:range+' · 沪深触板股，含盘中打开涨停的股票。策略范围内 '+main+' 只，范围外 '+(stocks.length-main)+' 只。'+
      (frame.missing.length?frame.missing.join('、')+' 数据不全，仅列已核实的股票。':''),
    read:()=>stocks.map(s=>{
      const date=s.dates.at(-1)!;
      return {code:s.code,name:s.name,date,category:inside(s)?'主板观察':'范围外',price:s.close,
        reason:'近 '+sessions.length+' 个交易日有 '+s.dates.length+' 天触及涨停（'+s.dates.join('、')+'）。'+
          '最近一次涨停价 '+s.limit.toFixed(2)+' 元，'+(s.sealed?'收盘封板。':'盘中触板后回落。')+
          (inside(s)?'入场还需通过早盘市值、量价与市场强度等检查。':'不在本策略交易范围内，仅供观察。'),
        evidence:{mechanicalMetrics:{reviewOnly:1,...(s.latest?{latestClose:s.latest,closeDay:Number(sessions.at(-1)!.replaceAll("-",""))}:{}),limitPrice:s.limit,touchCount:s.dates.length}}};
    })};
}

export async function limitObservation(repo:string,daily:string,sessions:string[],at:Date,policy:ExecutionPolicy|undefined){
  try{
    if(sessions.length){
      const frame=await load(repo,daily,sessions,at);
      if(frame.stocks.length||frame.missing.length<sessions.length)return touchObservation(frame,sessions,policy);
    }
  }catch{/* Preserve independently verified ledger evidence while the daily source is unavailable. */}
  return {codes:[],read:()=>[],ready:false,info:'触板日线暂缺，仅显示已核实的账户记录。'} satisfies Observation;
}
