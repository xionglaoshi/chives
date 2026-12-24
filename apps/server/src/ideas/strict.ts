import {priority} from './priority.js';
import {createHash} from 'node:crypto';
import type {z} from 'zod';
import {mechanicalStrategy} from '../api/mechanical.js';
import {readOpeningEvidence} from '../strategies/opening-evidence.js';
import {replayFund} from '../strategies/fund-replay.js';
import {AppError} from '../errors.js';
import type {Bar,assumptions} from './estimate.js';
import type {hypothesis} from './trials.js';

export function tradingRule(r:z.infer<typeof hypothesis>,exitDays:number,filtered:boolean){
 const observe=[{left:'price',op:r.compare,right:'line'}];
 return mechanicalStrategy.parse({version:'v1',metrics:{price:{kind:'close'},line:{kind:r.metric,sessions:r.period},
   factor:{kind:r.filter,sessions:r.length},exit_line:{kind:'sma',sessions:exitDays}},
   observe,buy:filtered?[...observe,{left:'factor',op:r.op,right:r.threshold}]:observe,
   sell:[{left:'price',op:'lt',right:'exit_line'}],rank:{metric:'factor',order:'descending'}});
}

export async function strictReplay(dir:string,rows:Bar[],r:z.infer<typeof hypothesis>,params:z.infer<typeof assumptions>,signal:AbortSignal){
 const days=[...new Set(rows.map(x=>x.date))].sort();
 if(days.length<2||days.length>31)throw new AppError(422,'idea_span','盘口回放请选 2 至 31 个交易日。');
 const {exitDays,slippage,...execution}=params;
 const history=new Map<string,number[]>();
 const frames=new Map(days.map(day=>{
   const bars=rows.filter(x=>x.date===day);
   const stocks=bars.map(b=>{
     const {code,close,factor}=b;
     const prices=history.get(code)??b.warm.slice(1-exitDays);
     const volume=b.volume;
     if(!close||!factor||!volume||prices.length<exitDays-1||b.base[0]?.passed==null||b.filters[0]?.passed==null)
       throw new AppError(422,'idea_gap',day+' '+code+' 缺少日线或指标，停止盘口回放。请检查数据或重新试算。');
     const adjusted=close*factor;
     prices.push(adjusted);
     const line=prices.reduce((a,v)=>a+v,0)/exitDays;
     prices.shift();history.set(code,prices);
     return {code,name:code,price:close,round:0,change:null,volumeRatio:null,gap:null,
       events:adjusted<line?['策略退出']:[],evidence:{adjusted,factor,mechanicalMetrics:{
         price:adjusted,line:b.base[0].limit!,factor:b.filters[0].value!,exit_line:line}},
       base:b.base[0].passed,included:b.filters[0].passed};
   }).sort((a,b)=>b.evidence.mechanicalMetrics.factor-a.evidence.mechanicalMetrics.factor||a.code.localeCompare(b.code));
   const values=bars.map(b=>({code:b.code,close:b.close,adj_factor:b.factor,volume:b.volume!}));
   return [day,{stocks,values,quotes:readOpeningEvidence(dir,day)??[]}];
 }));
 const run=(filtered:boolean)=>replayFund({
   checkpoint:()=>priority.checkpoint(signal),
   strategy:'idea',calendar:days,from:days[0]!,through:days.at(-1)!,daily:'',
   configuration:{cadence:'daily',mechanical:tradingRule(r,exitDays,filtered),execution},
   opening:day=>frames.get(day)!.quotes,openingOrigin:()=> 'archived',
   valuation:day=>{
     const values=frames.get(day)!.values;
     return {rows:values,origin:'frozen',hash:createHash('sha256').update(JSON.stringify(values)).digest('hex')};
   },
   load:async day=>{
     await new Promise<void>(done=>setImmediate(done));
     signal.throwIfAborted();
     const stocks=frames.get(day)!.stocks.map(({base,included,events,...stock})=>({...stock,
       events:[...events,...(base&&(!filtered||included)?['可买入']:[])]}));
     return {date:day,generated:day,version:'idea-v1',picks:[],stocks,
       coverage:{expected:stocks.length,valid:stocks.length,status:'complete'}};
   }
 });
 const filtered=await run(true);
 signal.throwIfAborted();
 const baseline=await run(false);
 signal.throwIfAborted();
 return {filtered,baseline};
}
