import {rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {replayFund,type ReplayInput} from './fund-replay.js';
import {selectionFrame,type SelectionFrame} from './selection-history.js';
import type {FundDay} from './fund.js';

export function creationScanCutoff(day:string,started:Date){
  const close=Date.parse(day+'T15:00:00+08:00');
  if(!Number.isFinite(close)||!Number.isFinite(+started)||+started<close)throw Error('历史选股日期尚未收盘');
  return new Date(Math.min(+started,Date.parse(day+'T23:59:59+08:00')));
}

export function historyWindow(calendar:readonly string[],today:string,through:string,years=3){
  if(!Number.isInteger(years)||years<1||years>5)throw Error('历史周期应为一至五年');
  const start=new Date(today+'T00:00:00Z');
  start.setUTCFullYear(start.getUTCFullYear()-years);
  const boundary=start.toISOString().slice(0,10);
  const from=calendar.find(day=>day>=boundary);
  if(!from||!calendar.includes(through)||through>today||through<=from||calendar[0]!>boundary)
    throw Error('交易日历不足以覆盖所选周期');
  return {from,through};
}
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
export type OutcomeReview={trades:number;earlyExits:number;missedPct:number;pullbackPct:number;losses:number;worstLoss:number};
// This runs only after the last settlement. No data flows back into an individual historical decision.
export function hindsight(history:FundDay[]):OutcomeReview{
  const peaks=new Map<string,number>();
  let trades=0,earlyExits=0,missedPct=0,pullbackPct=0,losses=0,worstLoss=0;
  for(const [index,d] of history.entries()){
    for(const t of d.trades){
      if(t.shares<=0||!t.price)continue;
      if(t.side==='买入'){peaks.set(t.code,t.price);continue;}
      trades++;
      const peak=peaks.get(t.code);
      if(peak)pullbackPct=Math.max(pullbackPct,100*(1-t.price/peak));
      if((t.realizedPnl??0)<0){losses++;worstLoss=Math.min(worstLoss,t.realizedPnl!);}
      // Compare only a later observed re-entry into the same security. Never assume a fill at the high.
      const next=history.slice(index+1,index+21).flatMap(day=>day.trades)
        .find(x=>x.code===t.code&&x.side==='买入'&&x.shares>0&&x.price!==null);
      if(next?.price&&next.price>t.price){earlyExits++;missedPct=Math.max(missedPct,100*(next.price/t.price-1));}
      if(!d.positions.some(p=>p.code===t.code))peaks.delete(t.code);
    }
    for(const p of d.positions)peaks.set(p.code,Math.max(peaks.get(p.code)??0,p.close));
  }
  return {trades,earlyExits,missedPct,pullbackPct,losses,worstLoss};
}
export type TrialSummary={outcome?:OutcomeReview;excludedCount?:number;daily?:{date:string;equity:number|null;cash:number;holdings:number;selected:string[];fills:string[]}[];id:string;years:number;from:string;through:string;days:number;expected:number;
  trades:number;equity:number|null;drawdown:number|null;allowed:boolean;reason:string;receipt:string};
export async function connectedTrial<T>(response:import('node:http').ServerResponse,run:(signal:AbortSignal)=>Promise<T>){
  const controller=new AbortController();
  const stop=()=>controller.abort();
  response.once('close',stop);
  try{
    if(response.destroyed)stop();
    controller.signal.throwIfAborted();
    const result=await run(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  }finally{response.off('close',stop);}
}

export async function simulateCreation(root:string,binding:string,years:number,input:ReplayInput & {signal?:AbortSignal;preflight?:(days:readonly string[])=>Promise<void>;windowStats?:Record<string,unknown>;plan:NonNullable<ReplayInput['plan']>}){
  input.signal?.throwIfAborted();
  await input.preflight?.(input.calendar.filter(day=>day>input.from&&day<=input.through));
  input.signal?.throwIfAborted();
  const id=randomUUID(),dir=join(root,id);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const save=(file:string,value:unknown)=>writeFileSync(join(dir,file),JSON.stringify(value),{flag:'wx',mode:0o600});
  save('strategy.json',{binding,years,strategy:input.strategy,configuration:input.configuration,calendar:input.calendar,from:input.from,through:input.through});
  const history:FundDay[]=[],selections:SelectionFrame[]=[];
  let close:FundDay|undefined;
  try{
    const report=await replayFund({...input,isolateUnavailable:true,checkpoint:async()=>{
      input.signal?.throwIfAborted();
      await input.checkpoint?.();
      input.signal?.throwIfAborted();
    },record:(day,evidence,screened)=>{
      input.signal?.throwIfAborted();
      close=day;history.push(day);
      selections.push(selectionFrame(screened??{date:day.date,generated:day.generated,version:input.strategy,
        coverage:{status:'missing',expected:0,valid:0},stocks:[],picks:[]}));
      writeFileSync(join(dir,day.date+'.json.gz'),gzipSync(JSON.stringify({day,evidence})),{flag:'wx',mode:0o600});
    }});
    input.signal?.throwIfAborted();
    save('report.json',{...report,windowStats:input.windowStats});
    const allowed=report.complete&&report.settledDays===report.requestedDays&&close?.date===input.through&&close.equity!==null;
    const reviewed=report.checks.filter(c=>c.origin==='reconstructed'&&!c.auditedReconstruction);
    const reason=allowed?'已核账，数据受限 '+report.exclusions.length+' 次，可保留或调整后重测':report.settlementStopped?.reason||
      (reviewed.length?'历史选股有 '+reviewed.length+' 天未通过核验，首日 '+reviewed[0]!.date+'。请检查风险数据来源、覆盖率和决策记录。':
      '资料不完整，不能结转。重建截面 '+report.checks.filter(c=>c.origin==='reconstructed').length+(input.window?' 天，缺五分钟成交证据 ':' 天，缺盘口 ')+report.observations.reduce((n,o)=>n+o.unquoted,0)+' 次');
    const data=JSON.stringify({id,binding,allowed,history,selections});
    writeFileSync(join(dir,'balance.json'),data,{flag:'wx',mode:0o600});
    const daily=history.map(d=>({date:d.date,equity:d.equity,cash:d.cash,holdings:d.positions.length,
      selected:d.pending.filter(o=>o.side==='买入').map(o=>o.code),
      fills:d.trades.filter(t=>t.shares>0).map(t=>[t.side,t.code,t.shares+'股',t.price+'元',t.signal,t.reason].join(' '))}));
    const result={id,years,daily,outcome:hindsight(history),excludedCount:report.exclusions.length,from:input.from,through:input.through,days:report.settledDays,expected:report.requestedDays,
      trades:report.trades.filter(t=>t.shares>0).length,equity:close?.equity??null,drawdown:report.metrics.maximumDrawdown,
      allowed,reason,receipt:hash(data)};
    save('summary.json',result);
    return result;
  }catch(e){
    if(input.signal?.aborted){rmSync(dir,{recursive:true,force:true});input.signal.throwIfAborted();}
    save('interrupted.json',{last:close?.date,windowStats:input.windowStats,error:e instanceof Error?e.message:'中断'});throw e;}
}
export function verifiedCarry(root:string,binding:string,summary:TrialSummary,through:string):FundDay[]{
  return verifiedCreation(root,binding,summary,through).historicalClose;
}
export function verifiedCreation(root:string,binding:string,summary:TrialSummary,through:string):{
  historicalClose:FundDay[];selections?:SelectionFrame[];
}{
  if(!summary.allowed||summary.through!==through||!/^[a-f0-9-]{36}$/.test(summary.id))throw Error('请重新模拟至最近收盘日');
  const data=readFileSync(join(root,summary.id,'balance.json'),'utf8');
  if(hash(data)!==summary.receipt)throw Error('历史模拟结果已改变');
  const value=JSON.parse(data);
  if(value.id!==summary.id||!value.allowed||value.binding!==binding||value.history.at(-1)?.date!==through)throw Error('模拟版本不一致');
  return {historicalClose:value.history,...(value.selections?{selections:value.selections}:{})};
}
