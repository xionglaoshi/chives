import {readMinuteArchive,type MinuteArchive} from './minute-archive.js';
import type {FundStrategy} from './catalog.js';
import {isDeepStrictEqual} from 'node:util';
import {creationPolicy} from '../bots/creation-policy.js';
import {SignalStudy,riskStudy,strategyKey,fingerprint,type Phase} from './creation-audit.js';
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
export type TrialSummary={minuteArchive?:MinuteArchive;minute?:import('./minute-replay.js').MinuteStudy;phase?:Phase;policy?:string;study?:ReturnType<SignalStudy['results']>;
  stress?:ReturnType<typeof riskStudy>;outcome?:OutcomeReview;excludedCount?:number;daily?:{date:string;equity:number|null;cash:number;holdings:number;selected:string[];fills:string[]}[];id:string;years:number;from:string;through:string;days:number;expected:number;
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

export async function simulateCreation(root:string,binding:string,years:number,input:ReplayInput & {phase?:Phase;signal?:AbortSignal;preflight?:(days:readonly string[])=>Promise<void>;windowStats?:Record<string,unknown>;plan:NonNullable<ReplayInput['plan']>}){
  const policy=creationPolicy().digest;
  const phase=input.phase;
  if(phase){
    const spec=input.configuration;
    const text=JSON.stringify(spec?.assessment??{});
    if(/(?:19|20)\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}|(?:19|20)\d{6}|\b\d{6}\.(?:SH|SZ|BJ)\b|事后赢家|未来收益率排名|已知未来/i.test(text))
      throw Error('模型审查规则含具体日期、股票代码或事后答案，请改为通用时点规则');
    if(Object.keys(spec?.mechanical?.metrics??{}).some(k=>/^(?:future|lookahead|oracle|forward_return)(?:_|$)/.test(k)))
      throw Error('指标名暗示未来结果，请改成当时可知的指标名称');
  }
  const study=phase==='research'?new SignalStudy():undefined;
  const files:Record<string,string>={};
  input.signal?.throwIfAborted();
  await input.preflight?.(input.calendar.filter(day=>day>input.from&&day<=input.through));
  input.signal?.throwIfAborted();
  const id=randomUUID(),dir=join(root,id);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const save=(file:string,value:unknown)=>{
    const data=Buffer.isBuffer(value)?value:JSON.stringify(value);
    writeFileSync(join(dir,file),data,{flag:'wx',mode:0o600});
    files[file]=fingerprint(data);
  };
  const dates=input.calendar.filter(day=>day>=input.from&&day<=input.through);
  const rules=strategyKey(input.configuration??{});
  save('strategy.json',{binding,policy,phase,years,strategy:input.strategy,configuration:input.configuration,calendar:input.calendar,from:input.from,through:input.through});
  const history:FundDay[]=[],selections:SelectionFrame[]=[];
  let close:FundDay|undefined;
  try{
    const report=await replayFund({...input,strictCreation:!!phase,isolateUnavailable:true,checkpoint:async()=>{
      input.signal?.throwIfAborted();
      await input.checkpoint?.();
      input.signal?.throwIfAborted();
    },record:(day,evidence,screened)=>{
      input.signal?.throwIfAborted();
      close=day;history.push(day);
      selections.push(selectionFrame(screened??{date:day.date,generated:day.generated,version:input.strategy,
        coverage:{status:'missing',expected:0,valid:0},stocks:[],picks:[]}));
      study?.observe(history.length-1,screened);
      // Only a final run can be installed. Comparisons keep a compact audit trail
      // instead of duplicating the entire exchange snapshot once per parameter.
      const record=phase&&phase!=='delivery'?{day,snapshot:day.snapshot}:{day,evidence};
      save(day.date+'.json.gz',gzipSync(JSON.stringify(record),{level:1}));
    }});
    input.signal?.throwIfAborted();
    save('report.json',{...report,windowStats:input.windowStats});
    const issue=phase?auditRun(dates,history,selections,report):'';
    const allowed=!issue&&report.complete&&report.settledDays===report.requestedDays&&close?.date===input.through&&close.equity!==null;
    const reviewed=report.checks.filter(c=>c.origin==='reconstructed'&&!c.auditedReconstruction);
    const reason=issue|| (allowed?'已核账，数据受限 '+report.exclusions.length+' 次，可保留或调整后重测':report.settlementStopped?.reason||
      (reviewed.length?'历史选股有 '+reviewed.length+' 天未通过核验，首日 '+reviewed[0]!.date+'。请检查风险数据来源、覆盖率和决策记录。':
      '资料不完整，不能结转。重建截面 '+report.checks.filter(c=>c.origin==='reconstructed').length+(input.window?' 天，缺五分钟成交证据 ':' 天，缺盘口 ')+report.observations.reduce((n,o)=>n+o.unquoted,0)+' 次'));
    const daily=history.map(d=>({date:d.date,equity:d.equity,cash:d.cash,holdings:d.positions.length,
      selected:d.pending.filter(o=>o.side==='买入').map(o=>o.code),
      fills:d.trades.filter(t=>t.shares>0).map(t=>[t.side,t.code,t.shares+'股',t.price+'元',t.signal,t.reason].join(' '))}));
    const result={id,years,daily,...(phase?{phase}:{}),policy,stress:riskStudy(history),...(study?{study:study.results()}:{}),outcome:hindsight(history),excludedCount:report.exclusions.length,from:input.from,through:input.through,days:report.settledDays,expected:report.requestedDays,
      trades:report.trades.filter(t=>t.shares>0).length,equity:close?.equity??null,drawdown:report.metrics.maximumDrawdown,
      allowed,reason};
    const data=JSON.stringify({id,binding,allowed,policy,phase,rules,files,resultHash:hash(JSON.stringify(result)),history,selections});
    save('balance.json',Buffer.from(data));
    const summary={...result,receipt:hash(data)};
    save('summary.json',summary);
    return summary;
  }catch(e){
    if(input.signal?.aborted){rmSync(dir,{recursive:true,force:true});input.signal.throwIfAborted();}
    save('interrupted.json',{last:close?.date,windowStats:input.windowStats,error:e instanceof Error?e.message:'中断'});throw e;}
}
function auditRun(dates:string[],history:FundDay[],frames:SelectionFrame[],report:Awaited<ReturnType<typeof replayFund>>){
  if(report.settlementStopped)return report.settlementStopped.reason;
  if(dates.length<2||history.length!==dates.length||report.checks.length!==dates.length||
      report.observations.length!==dates.length-1||frames.length!==dates.length)return '交易日历、选股或撮合记录不完整';
  for(const [i,date] of dates.entries()){
    const day=history[i]!,check=report.checks[i]!,opening=report.observations[i-1];
    if(day.date!==date||check.date!==date||frames[i]!.date!==date||i&&opening?.date!==date)
      return date+' 逐日证据缺失或顺序不符';
    if(check.origin==='reconstructed'?!check.auditedReconstruction:check.origin!=='archived'||!check.hash)
      return date+' 策略截面没有通过来源、时点或风险核验';
    if(check.inputError||!check.valuationHash||!check.decisionComplete||!check.priced||!check.strategyData||
       day.equity===null||!Number.isFinite(day.equity)||!Number.isFinite(day.cash)||day.cash<-.01)
      return date+' 缺少估值、决策或结算证据';
    if(opening?.planned&&(!opening.openingHash||opening.origin==='fixture'))return date+' 缺少真实成交窗口证据';
    for(const t of day.trades)if(t.shares>0&&(!(t.price&&t.price>0)||!t.signal||t.signal>date||!i||
      t.signal===date&&!report.earningsChecks?.some(x=>x.date===date&&x.status==='verified')))
      return date+' 成交时序异常';
  }
  return '';
}
export function verifiedCarry(root:string,binding:string,summary:TrialSummary,through:string):FundDay[]{
  return verifiedCreation(root,binding,summary,through).historicalClose;
}
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
export function verifiedCreation(root:string,binding:string,summary:TrialSummary,through:string,expected?:Phase):{
  historicalClose:FundDay[];selections?:SelectionFrame[];
}{
  if(summary.minuteArchive){
    const {historicalClose,selections,rules}=readMinuteArchive(root,binding,summary,through,expected);
    if(expected==='delivery')registerReplay(historicalClose,selections,rules,summary.policy!,true);
    return {historicalClose,selections};
  }
  if(!summary.allowed||summary.through!==through||!/^[a-f0-9-]{36}$/.test(summary.id))throw Error('请重新模拟至最近收盘日');
  const data=readFileSync(join(root,summary.id,'balance.json'),'utf8');
  if(hash(data)!==summary.receipt)throw Error('历史模拟结果已改变');
  const value=JSON.parse(data);
  if(value.id!==summary.id||!value.allowed||value.binding!==binding||value.history.at(-1)?.date!==through)throw Error('模拟版本不一致');
  const {receipt,...result}=summary;
  const dir=join(root,summary.id);
  if(expected&&value.phase!==expected||value.phase!==summary.phase||value.policy!==creationPolicy().digest||
     value.resultHash!==hash(JSON.stringify(result))||
     !isDeepStrictEqual(JSON.parse(readFileSync(join(dir,'summary.json'),'utf8')),JSON.parse(JSON.stringify(summary))))
    throw Error('模拟用途、规范或汇总已变更，请重新模拟');
  const days:FundDay[]=value.history;
  if(days.length!==summary.expected||days.length!==summary.days||days[0]?.date!==summary.from||
    days.at(-1)?.equity!==summary.equity||value.selections.length!==days.length||days.some((d,i)=>
      !datePattern.test(d.date)||d.date!==value.selections[i].date||i>0&&d.date<=days[i-1]!.date))throw Error('回放未完整结算');
  for(const file of ['strategy.json','report.json',...(value.phase==='delivery'?days.map(d=>d.date+'.json.gz'):[])]){
    if(fingerprint(readFileSync(join(dir,file)))!==value.files[file])throw Error('回放证据已改变 '+file);
  }
  if(value.phase==='delivery'&&expected==='delivery'){
    const config=JSON.parse(readFileSync(join(dir,'strategy.json'),'utf8'));
    const report=JSON.parse(readFileSync(join(dir,'report.json'),'utf8'));
    if(config.binding!==binding||config.phase!==expected||config.policy!==value.policy||config.years!==summary.years||
       config.from!==summary.from||config.through!==through||strategyKey(config.configuration??{})!==value.rules||
       !report.complete||report.settledDays!==days.length||report.requestedDays!==days.length||
       report.metrics.maximumDrawdown!==summary.drawdown||report.trades.filter((t:{shares:number})=>t.shares>0).length!==summary.trades)
      throw Error('独立回放的规则、区间、交易或报告与回执不符');
    const dates=config.calendar.filter((d:string)=>d>=config.from&&d<=through);
    const issue=auditRun(dates,days,value.selections,report);
    if(issue)throw Error(issue);
    registerReplay(days,value.selections,value.rules,value.policy);
  }
  return {historicalClose:value.history,...(value.selections?{selections:value.selections}:{})};
}

// Only the in-process reader of a complete delivery can admit that exact ledger.
// Spreading a context preserves the array identity. A JSON request never can.
const admissions=new WeakMap<FundDay[],{hash:string;rules:string;policy:string;minute:boolean}>();
function registerReplay(days:FundDay[],frames:SelectionFrame[],rules:string,policy:string,minute=false){
  admissions.set(days,{hash:fingerprint(JSON.stringify([days,frames])),rules,policy,minute});
}
export function requireReplay(days:FundDay[]|undefined,frames:SelectionFrame[]|undefined,spec:FundStrategy,policy:string){
  if(!days)throw Error('新建账户必须有核验通过的定稿逐日回放，请通过创建工作室提交。');
  const ticket=admissions.get(days);
  if(!ticket||ticket.minute!==!!spec.intraday||ticket.rules!==strategyKey(spec)||ticket.policy!==policy||
     ticket.hash!==fingerprint(JSON.stringify([days,frames])))
    throw Error('定稿策略与已核验的完整逐日回放不一致，禁止导入外部账本。');
}
