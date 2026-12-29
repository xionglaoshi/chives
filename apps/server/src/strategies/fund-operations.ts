import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FundTaskCheck, WaveDay } from '../api/protocol.js';
import { WaveFund, localTime, type HistoricalOpeningBoard, type OpeningBoard, type Planner, type FundQuotes, type FundDay } from './fund.js';
import type { CompanyActionLookup } from './company-actions.js';
import { fundExecutor, type FundStrategy } from './catalog.js';
import type { ReviewInputs } from './fund-review.js';
import { usesFilingVote } from './composite-strategy.js';

type InstalledManager={
  identity:{id:string;instanceId:string;accountId:string};
  strategy:FundStrategy;
  paths:{fund:string};
};

export class FundOperations {
  /** Only installed identities own local accounts. Uninstalled definitions never open a ledger. */
  static fromInstances(instances:ReadonlyMap<string,InstalledManager>,legacy:FundStrategy[],
    root:string,dataDir:string,legacyAccount:(id:string)=>string|undefined){
    const used=new Set<string>(), ids=new Set<string>(), paths=new Set<string>();
    const rules=legacy.filter(spec=>!instances.has(spec.botId));
    for(const [id,{identity,strategy,paths:location}] of instances){
      if(identity.id!==id||strategy.botId!==id||used.has(identity.accountId)||
         ids.has(identity.instanceId)||paths.has(location.fund))
        throw Error('基金实例身份、策略归属或账户目录冲突 '+id);
      used.add(identity.accountId);
      ids.add(identity.instanceId);
      paths.add(location.fund);
      rules.push(strategy);
    }
    const result=new FundOperations(rules,root,dataDir,true,
      id=>instances.get(id)?.identity.accountId??legacyAccount(id),id=>instances.get(id)?.paths.fund);
    result.instances=instances;
    return result;
  }
  private instances?:ReadonlyMap<string,InstalledManager>;
  currentRules(){
    if(!this.instances)return this.catalog;
    const instances=this.instances;
    return [...this.catalog.filter(rule=>!instances.has(rule.botId)),
      ...Array.from(instances.values(),member=>member.strategy)];
  }

  readonly accounts: Map<string,WaveFund>;
  private readonly checks=new Map<string,FundTaskCheck>();
  constructor(readonly catalog:FundStrategy[],root:string,dataDir:string,publishSignals=false,
    accountIdentity?:(botId:string)=>string|undefined,
    accountDirectory?:(botId:string)=>string|undefined) {
    this.accounts=new Map(catalog.map(strategy=>[
      strategy.botId,new WaveFund(root,dataDir,strategy.botId,strategy.id,publishSignals,strategy,accountIdentity?.(strategy.botId),accountDirectory?.(strategy.botId)),
    ]));
  }

  lastCheck(botId:string):FundTaskCheck|null {
    return this.checks.get(botId)??null;
  }

  clearCheck(botId:string) {
    this.checks.delete(botId);
  }

  async run(input:{
    now:()=>Date; calendar:readonly string[]; daily:string;
    board:(strategy:FundStrategy,date:string,taskId:string)=>Promise<WaveDay|undefined>;
    historicalBoard?:(strategy:FundStrategy,date:string,taskId:string)=>Promise<WaveDay|undefined>;
    historicalOpeningBoard?:HistoricalOpeningBoard;
    openingBoard?:(strategy:FundStrategy,...args:Parameters<OpeningBoard>)=>ReturnType<OpeningBoard>;
    quotes:FundQuotes;
    quotesFor?:(strategy:FundStrategy,taskId:string)=>FundQuotes;
    modelReady?:()=>boolean;
    plan:(strategy:FundStrategy,input:Parameters<Planner>[0],runtime:Parameters<Planner>[1],taskId:string)=>ReturnType<Planner>;
    enabled:(strategy:FundStrategy)=>boolean;
    reviewFocus?:(strategy:FundStrategy)=>FundStrategy['reviewFocus'];
    review:(day:FundDay)=>Promise<ReviewInputs>;
    corporateActions?:CompanyActionLookup;
    finished:(strategy:FundStrategy,fund:WaveFund)=>Promise<void>|void;
    failed:(strategy:FundStrategy,error:unknown)=>void;
  }) {
    const queue=this.currentRules().filter(spec=>input.enabled(spec)&&this.accounts.get(spec.botId)?.active);
    const tick=async(current:FundStrategy)=>{
      const fund=this.accounts.get(current.botId)!;
      const taskId=randomUUID();
      try {
        await fund.tick(input.now,input.calendar,date=>input.board(current,date,taskId),input.daily,input.quotesFor?.(current,taskId)??input.quotes,
          (selection,runtime)=>input.plan(current,selection,runtime,taskId),()=>input.enabled(current),input.review,input.corporateActions,
          (fundExecutor(current)==='earnings'||usesFilingVote(current))&&input.openingBoard
            ?(...args)=>input.openingBoard!(current,...args):undefined,input.reviewFocus?.(current)??current.reviewFocus,
          input.historicalBoard?(strategy,date)=>input.historicalBoard!(strategy,date,taskId):undefined,input.historicalOpeningBoard,'live',input.modelReady);
        await input.finished(current,fund);
        this.checks.set(current.botId,{outcome:'checked',at:input.now().toISOString()});
      } catch(error) {
        this.checks.set(current.botId,{outcome:'failed',at:input.now().toISOString()});
        input.failed(current,error);
      }
    };
    const stamp=localTime(input.now()),today=stamp.slice(0,10),time=stamp.slice(11);
    if(input.calendar.includes(today)&&time>='08:30'&&time<'09:35'){
      const prior=input.calendar.filter(day=>day<today).at(-1);
      const due=new Set(queue.filter(spec=>this.accounts.get(spec.botId)!.hasOpeningOrders(prior,today)));
      if(time>='09:30'&&due.size){
        // All due accounts share the radar's bounded provider pool. Unrelated
        // valuations and catch-up scans cannot hold the next opening batch.
        await Promise.all([...due].map(tick));
        return;
      }
      const priority=new Map(queue.map(spec=>[spec.id,time<'09:30'&&(fundExecutor(spec)==='earnings'||usesFilingVote(spec))?2:due.has(spec)?1:0]));
      queue.sort((a,b)=>priority.get(b.id)!-priority.get(a.id)!);
    }
    await Promise.all(Array.from({length:Math.min(4,queue.length)},async()=>{
      for(let spec=queue.shift();spec;spec=queue.shift())await tick(spec);
    }));
  }
}

export function saveFundMemory(path:string,strategy:FundStrategy,fund:WaveFund) {
  const report=fund.report();
  mkdirSync(path,{recursive:true});
  const file=join(path,'经营记录.json');
  const temporary=join(path,'.'+randomUUID()+'.tmp');
  writeFileSync(temporary,JSON.stringify({
    strategy:strategy.id,account:report.id,activated:report.created,version:report.version,
    research:fund.research(),
    recentReview:report.reviews[0]??null,
    lastDate:report.last?.date??null,
    plans:report.last?.pending??[],
    ...(report.valuationCorrections.length?{valuationCorrections:report.valuationCorrections.slice(0,30)}:{}),
    ...(report.lastDecision?{decision:report.lastDecision}:{}),
  },null,2),{flag:'wx',mode:0o600});
  renameSync(temporary,file);
}
