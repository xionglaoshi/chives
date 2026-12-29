import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FundStrategyScan, fundExecutor, fundScanKey, type FundStrategy } from './catalog.js';
import { replayFund, type ReplayInput, type ReplayValuation } from './fund-replay.js';
import { applyWaveParameters } from './wave-parameters.js';
import type { WaveDay } from '../api/protocol.js';
import { usesFilingVote } from './composite-strategy.js';
import { readValuationRows, type readStrategyEvidence, type ValuationRow } from './strategy-evidence.js';

type ArchivedValuation=Pick<NonNullable<ReturnType<typeof readStrategyEvidence>>,'valuation'|'valuationHash'> & {board?:WaveDay};
type ComparisonInput=Pick<ReplayInput,'calendar'|'from'|'through'|'daily'|'opening'|'openingOrigin'|'corporateActions'>
  & {assessmentPlanner?:(strategy:FundStrategy)=>NonNullable<ReplayInput['plan']>;archivedValuation?:(day:string)=>ArchivedValuation|undefined};
const valuationDigest=(rows:readonly unknown[])=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
function archiveMatches(archived:readonly ValuationRow[],current:readonly ValuationRow[]){
  const byCode=new Map(current.map(row=>[row.code,row]));
  return archived.every(row=>{
    const candidate=byCode.get(row.code);
    return candidate&&row.close===candidate.close&&row.adj_factor===candidate.adj_factor&&row.volume===candidate.volume;
  });
}

// Daily front-adjusted bars are rebased after corporate actions. Freeze the current
// factor separately so the scanner can restore the archived session's unit basis.
export function replayBasis(archive:readonly ValuationRow[],current:readonly ValuationRow[]){
  if(!archive.length||!archive.every(row=>row.adj_factor===1))return;
  const byCode=new Map(current.map(row=>[row.code,row]));
  const pinned:ValuationRow[]=[];
  let changed=0;
  for(const row of archive){
    const live=byCode.get(row.code);
    if(!live||live.close!==row.close||live.volume!==row.volume||!live.adj_factor||
      !Number.isFinite(live.adj_factor)||live.adj_factor<=0)return;
    if(live.adj_factor!==row.adj_factor)changed++;
    pinned.push(live);
  }
  return {pinned,changed};
}

export async function compareFundRules(input:ComparisonInput,
  repoRoot:string,before:FundStrategy,after:FundStrategy,loadWaveBase?:(day:string)=>Promise<WaveDay|undefined>){
  if(before.intraday||after.intraday)throw Error('盘中方案须通过分钟复盘工具比较，仅能保存研究结果');
  if(!loadWaveBase&&[before,after].some(spec=>fundExecutor(spec)==='zhushenglang'))
    throw Error('主升浪规则修订对照需要原版策略快照');
  const directory=mkdtempSync(join(tmpdir(),'chives-rule-comparison-'));
  try{
    const catalog=join(directory,'catalog.json');
    const compare=[before,after].map((spec,index)=>({...spec,id:index===0?'revision_baseline':'revision_proposal',
      ...(spec.mechanical||spec.composite?{}:{executor:fundExecutor(spec) as NonNullable<FundStrategy['executor']>})}));
    writeFileSync(catalog,JSON.stringify(compare),{flag:'wx',mode:0o600});
    const usesWave=compare.some(spec=>fundExecutor(spec)==='zhushenglang');
    const days=input.calendar.filter(day=>day>=input.from&&day<=input.through);
    const openingByDay=new Map(days.map(day=>[day,input.opening(day)]));
    const valuationIssues:{date:string;reason:string;archivedHash?:string;currentHash?:string}[]=[];
    const valuationAdjustments:{date:string;excludedLaterRows:number;rebased?:number;archivedHash:string;currentHash:string}[]=[];
    const valuations=new Map<string,ReplayValuation>();
    const archivedRows:Record<string,readonly ValuationRow[]>={};
    const bases:Record<string,number>={};
    const waveArchive=new Map<string,WaveDay>();
    for(const date of days){
      const rows=readValuationRows(input.daily,date);
      const hash=valuationDigest(rows);
      valuations.set(date,{rows,hash,origin:'frozen'});
      try{
        const archived=input.archivedValuation?.(date);
        if(!archived)continue;
        if(usesWave&&archived.board?.date===date)waveArchive.set(date,archived.board);
        const canReconstruct=!usesWave||waveArchive.has(date);
        const basis=canReconstruct&&archived.valuationHash!==hash?replayBasis(archived.valuation,rows):undefined;
        const canPin=archived.valuationHash===hash||canReconstruct&&(basis||archiveMatches(archived.valuation,rows));
        if(!canPin){
          valuationIssues.push({date,reason:'当前策略行情的收盘估值与原始归档不同',archivedHash:archived.valuationHash,currentHash:hash});
          continue;
        }
        if(canReconstruct)archivedRows[date]=basis?.pinned??archived.valuation;
        if(basis?.changed)bases[date]=basis.changed;
        valuations.set(date,{rows:archived.valuation,hash:archived.valuationHash,origin:'archived'});
        const excludedLaterRows=rows.length-archived.valuation.length;
        if(excludedLaterRows||bases[date])valuationAdjustments.push({date,excludedLaterRows,...(bases[date]?{rebased:bases[date]}:{}),archivedHash:archived.valuationHash,currentHash:hash});
      }catch(error){
        valuationIssues.push({date,reason:error instanceof Error?error.message:'原始收盘估值无法读取'});
      }
    }
    const replayValuation=Object.keys(archivedRows).length?join(directory,'valuation.json'):undefined;
    if(replayValuation)writeFileSync(replayValuation,JSON.stringify(Object.keys(bases).length?{sessions:archivedRows,unitBasis:bases}:archivedRows),{flag:'wx',mode:0o600});
    const scanner=new FundStrategyScan(repoRoot,input.daily,catalog,loadWaveBase,replayValuation);
    // Read both rule variants in one market scan for each date, before either account is replayed.
    const boards=new Map<string,Map<string,PromiseSettledResult<WaveDay|undefined>>>();
    for(const date of days){
      const wave=usesWave?waveArchive.get(date)??await loadWaveBase?.(date):undefined;
      const variants=await Promise.allSettled(compare.map(async configuration=>fundExecutor(configuration)==='zhushenglang'
        ?wave&&applyWaveParameters(wave,configuration):scanner.load(fundScanKey(configuration),date)));
      boards.set(date,new Map(compare.map((configuration,index)=>[configuration.id,variants[index]!])));
    }
    const results=[];
    for(const configuration of compare){
      const report=await replayFund({...input,repoRoot,configuration,strategy:configuration.id,
        ...(configuration.assessment&&input.assessmentPlanner?{plan:input.assessmentPlanner(configuration)}:{}),
        opening:day=>openingByDay.get(day),
        valuation:day=>valuations.get(day),
        load:async day=>{
          const result=boards.get(day)?.get(configuration.id);
          if(result?.status==='rejected')throw result.reason;
          return result?.value?{board:result.value,origin:'reconstructed'}:undefined;
        },
        ...(fundExecutor(configuration)==='earnings'||usesFilingVote(configuration)?{earningsOpening:async (reference,session,asOf,after)=>{
          const board=await scanner.readEarningsOpening(reference,session,asOf,after,fundScanKey(configuration));
          return board?{board,origin:'reconstructed'}:undefined;
        }}:{})});
      results.push(report);
    }
    for(const date of days){
      const current=readValuationRows(input.daily,date);
      const same=archivedRows[date]?archiveMatches(archivedRows[date],current):valuationDigest(current)===valuations.get(date)?.hash;
      if(!same)valuationIssues.push({date,reason:'回放期间收盘估值发生变动',currentHash:valuationDigest(current)});
    }
    return {baseline:results[0],proposal:results[1],...(valuationIssues.length?{valuationIssues}:{}),
      ...(valuationAdjustments.length?{valuationAdjustments}:{})};
  }finally{rmSync(directory,{recursive:true,force:true});}
}
