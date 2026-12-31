import {rotationBoard, type RotationFrame} from './rotation.js';
import {intradayRule,minuteExecution} from '../api/intraday.js';
import {executionPolicy} from '../api/execution.js';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import type { StrategyDiagnosis, WaveDay } from '../api/protocol.js';
import { compositeStrategy, usesFilingVote } from './composite-strategy.js';
import { mechanicalStrategy } from './mechanical-strategy.js';
import { nativeParameterDefinitions, validateFundNativeParameters } from './fund-native-parameters.js';
import { fundThinkingPolicy } from './fund-thinking.js';
import { fundStrategyPython } from './fund-rule-cases.js';

// Code-backed strategies in the wave service and the shared Python scanner.
const builtInExecutors = [
  'zhushenglang','turtle','squeeze','pullback','bollinger','spring','gap','nr7','momentum','lowvol',
  'reversal','ma','volume','dividend','quality','fscore','earnings','sector','cashflow','value','rotation',
] as const;
const nonempty=z.string().trim().min(1);
export const fundStrategySchema = z.strictObject({
  id: z.string().regex(/^[a-z_0-9]+$/),
  botId: z.string().regex(/^[a-z_0-9]+$/),
  name: nonempty, title: nonempty, summary: nonempty.max(100),
  persona: nonempty, rules: nonempty, history: nonempty, example: nonempty,
  principle: nonempty,
  sources: z.array(z.strictObject({title:nonempty,url:z.url({protocol:/^https$/})})).min(1),
  cadence: z.enum(['daily','weekly','monthly','financial']),
  diagnostics: z.literal(true).optional(),
  reviewFocus: z.strictObject({title:nonempty, metrics:z.record(nonempty,nonempty)
    .refine(metrics=>Object.keys(metrics).length>0,'至少登记一项复盘指标'),thinking:fundThinkingPolicy.optional()})
    .refine(focus=>!focus.thinking||focus.thinking.rules.every(rule=>Object.hasOwn(focus.metrics,rule.metric)
      &&(!rule.relativeTo||Object.hasOwn(focus.metrics,rule.relativeTo))),'主动思考须引用已登记的复盘指标'),
  executor: z.enum(builtInExecutors).optional(),
  execution:executionPolicy.optional(),
  turnaround:z.strictObject({
    priorMax:z.number().int().min(0).max(9),pbPct:z.number().positive().max(100),discountPct:z.number().min(0).max(100),
    momentumPct:z.number().min(-100).max(100),armPct:z.number().positive(),pullPct:z.number().positive().max(100),
    protectedPct:z.number().positive().max(100),multiple:z.number().min(1),weakDays:z.number().int().positive(),
    lossPct:z.number().positive(),lagPct:z.number().positive(),warningPct:z.number().positive(),
    retainPct:z.number().positive().max(100),indexPct:z.number().positive(),
  }).optional(),
  assessment:z.strictObject({mode:z.literal('veto-v1'),thesis:nonempty.max(1800),entry:nonempty.max(1800),
    invalidation:nonempty.max(1800)}).optional(),
  nativeParameters:z.record(z.string(),z.number()).optional(),
  intraday: intradayRule.optional(),
  mechanical: mechanicalStrategy.optional(),
  composite: compositeStrategy.optional(),
}).superRefine((spec,ctx)=>{
  if(spec.turnaround&&(spec.executor!=='fscore'||!spec.nativeParameters?.minimumScore||!spec.execution?.fixedAllocationPct||
     spec.turnaround.protectedPct>spec.turnaround.pullPct))ctx.addIssue({code:'custom',message:'年度翻转要求独立财务评分、仓位和有效保护线'});
  if(spec.assessment&&!spec.mechanical&&spec.executor!=='fscore')
    ctx.addIssue({code:'custom',message:'该计算方式尚未声明模型审查证据'});
  if(spec.assessment&&!spec.execution?.fixedAllocationPct)
    ctx.addIssue({code:'custom',message:'模型审查需要明确固定仓位比例'});
  if(spec.executor==='rotation'||spec.id==='rotation'){
    const p=spec.execution;
    if(spec.id==='rotation'||spec.nativeParameters||!p||p.maxPositions!==186||p.maxSinglePct!==10.5||
       p.maxSectorPct!==30||p.maxTotalPct<30||Object.keys(p).length!==4)
      ctx.addIssue({code:'custom',message:'行业轮动须采用独立 ID、单行业上限30%、单票10.5%、最多186只，仅总仓上限可调（30～100%）'});
  }
  const builtIn=builtInExecutors.some(id=>id===spec.id);
  if(spec.intraday){
    if(builtIn||spec.executor||spec.mechanical||spec.composite||spec.nativeParameters||spec.assessment||spec.cadence!=='daily')
      ctx.addIssue({code:'custom',message:'盘中事件必须作为独立规则执行'});
    try{minuteExecution(spec.execution,spec.intraday);}catch(e){ctx.addIssue({code:'custom',message:e instanceof Error?e.message:'盘中仓位无效'});}
  }
  if(spec.executor&&(spec.mechanical||spec.composite||builtIn&&(spec.executor!==spec.id||!spec.nativeParameters)))
    ctx.addIssue({code:'custom',path:['executor'],message:'专用执行器副本须使用独立策略 ID'});
  if(spec.nativeParameters)validateFundNativeParameters(spec.executor,spec.nativeParameters,(field,message)=>
    ctx.addIssue({code:'custom',path:field?['nativeParameters',field]:['nativeParameters'],message}));
  const canonical=spec.executor??spec.id;
  const cadence=['earnings','cashflow','quality','fscore'].includes(canonical)?'financial':
    canonical==='sector'?'weekly':
    ['dividend','value','momentum','lowvol'].includes(canonical)?'monthly':'daily';
  if(spec.executor&&spec.cadence!==cadence)
    ctx.addIssue({code:'custom',path:['cadence'],message:'专用执行器沿用原策略周期'});
  if(!builtIn&&!spec.executor&&!spec.mechanical&&!spec.composite&&!spec.intraday)
    ctx.addIssue({code:'custom',path:['mechanical'],message:'策略没有可执行规则，请登记机械规则或接入共享策略引擎'});
  if(spec.composite&&(builtIn||spec.mechanical||spec.cadence==='financial'))
    ctx.addIssue({code:'custom',path:['composite'],message:'复合策略须独立登记，且使用日、周或月调仓'});
  if(spec.mechanical&&(builtIn||spec.cadence==='financial'))
    ctx.addIssue({code:'custom',path:['mechanical'],message:'机械规则只用于按日、周、月运行的新技术策略，不能覆盖现有执行器'});
  if(spec.mechanical)for(const metric of Object.keys(spec.mechanical.metrics)){
    if(!Object.hasOwn(spec.reviewFocus.metrics,metric))
      ctx.addIssue({code:'custom',path:['reviewFocus','metrics',metric],message:'该机械指标缺少工作台及复盘名称'});
  }
});
export type FundStrategy = z.infer<typeof fundStrategySchema>;

export function fundExecutor(spec: Pick<FundStrategy,'id'|'executor'>):string {
  return spec.executor??spec.id;
}
export function fundScanKey(spec:Pick<FundStrategy,'id'|'executor'|'nativeParameters'>):string {
  return spec.nativeParameters?spec.id+(spec.id===spec.executor?'__configured':''):fundExecutor(spec);
}

export function fundRuleTemplate(spec:FundStrategy){
  if(spec.mechanical||spec.composite||spec.nativeParameters)return spec;
  const executor=fundExecutor(spec) as NonNullable<FundStrategy['executor']>;
  const fields=nativeParameterDefinitions[executor];
  return fields?{...spec,executor,nativeParameters:Object.fromEntries(
    Object.entries(fields).map(([key,field])=>[key,field.default]))}:spec;
}
export function fundCatalog(root: string): FundStrategy[] {
  const file = join(root,'config','fund-strategies.json');
  if (!existsSync(file)) return [];
  const entries = z.array(fundStrategySchema).parse(JSON.parse(readFileSync(file,'utf8')));
  for (const key of ['id','botId'] as const) {
    if (new Set(entries.map(entry=>entry[key])).size!==entries.length) throw Error('策略目录标识重复');
  }
  return entries;
}

function parseBoards(compressed:Buffer):Record<string,WaveDay>{
  return JSON.parse(gunzipSync(compressed,{maxOutputLength:512*1024*1024}).toString('utf8')) as Record<string,WaveDay>;
}

// Intraday requests must not supply the first post-close settlement scan.
function scanExpiry(day:string,started:number){
  const close=Date.parse(day+'T15:00:00+08:00');
  return started<close?Math.min(close,started+180_000):started+180_000;
}

/** An entire batch shares the same read-only daily snapshot and indicator calculations. */
export class FundStrategyScan {
  private batches = new Map<string,{id:string;started:Date;expires:number;task:Promise<Record<string,WaveDay>>}>();
  private diagnoses = new Map<string,{expires:number; task:Promise<StrategyDiagnosis>}>();
  private industryRefresh?:Promise<void>;
  private industryRetryAfter=0;
  private dividendRefresh?:Promise<void>;
  private dividendRetryAfter=0;
  private operatingRefresh?:Promise<void>;
  private operatingRetryAfter=0;
  private earningsRefresh?:Promise<void>;
  private earningsRetryAfter=0;
  private openingScan?:{key:string;expires:number;task:Promise<Record<string,WaveDay>>};
  constructor(private root:string, private daily:string,private catalogFile=join(root,'config','fund-strategies.json'),
    private waveSource?:(day:string)=>Promise<WaveDay|undefined>,private replayValuationPath?:string,private isolateUnavailable=false,
    private sessionRiskFile?:(day:string)=>string|undefined) {}
  private rotationDirectory?:string;
  useRotationSource(path:string){this.rotationDirectory=path;}
  private latestRotation?:{date:string;expires:number;frame:Promise<RotationFrame>};
  async prepareRotation(from:string,end:string,directory:string,signal?:AbortSignal){
    await promisify(execFile)(this.python,['-B',join(this.root,'scripts','fund_rotation.py'),
      '--daily',this.daily,'--from',from,'--through',end,'--out',directory],
      {timeout:480000,maxBuffer:1024*1024,windowsHide:true,...(signal?{signal}:{})});
    this.rotationDirectory=directory;
  }
  private rotationFrame(day:string){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('无效的轮动交易日');
    const read=(dir:string):RotationFrame=>JSON.parse(gunzipSync(readFileSync(join(dir,day+'.json.gz'))).toString());
    if(this.rotationDirectory)return Promise.resolve(read(this.rotationDirectory));
    if(this.latestRotation?.date===day&&this.latestRotation.expires>Date.now())return this.latestRotation.frame;
    const frame=(async()=>{
      const dir=mkdtempSync(join(tmpdir(),'chives-rotation-'));
      try{
        const scan=new FundStrategyScan(this.root,this.daily);
        await scan.prepareRotation(day,day,dir);
        return read(dir);
      }finally{rmSync(dir,{recursive:true,force:true});}
    })();
    this.latestRotation={date:day,expires:Date.now()+3600000,frame};
    frame.catch(()=>{if(this.latestRotation?.frame===frame)delete this.latestRotation;});
    return frame;
  }
  private replayArguments(){
    return this.replayValuationPath?['--replay-valuation',this.replayValuationPath]:[];
  }
  useCatalog(file: string) {
    this.catalogFile=file;
    this.batches.clear();
    this.diagnoses.clear();
    delete this.openingScan;
  }
  private invalidate(day:string){
    this.batches.delete(day);
    for(const key of this.diagnoses.keys())if(key.startsWith(day+'/'))this.diagnoses.delete(key);
  }
  private get fundamentals(){
    const installation=basename(dirname(this.root))==='releases'?dirname(dirname(this.root)):this.root;
    return join(installation,'public-data','mechanical-cache','fundamentals');
  }
  private get python(){
    return fundStrategyPython(this.root);
  }
  private async withWaveSnapshot<T>(catalogFile:string,day:string,id:string|undefined,
    invoke:(args:string[])=>Promise<T>,include:(spec:FundStrategy)=>boolean=()=>true):Promise<T>{
    if(!this.waveSource)return invoke([]);
    const catalog=JSON.parse(readFileSync(catalogFile,'utf8')) as FundStrategy[];
    const needsWave=catalog.some(spec=>include(spec)&&(id===undefined||id===spec.id)&&spec.composite?.components.some(
      part=>'source' in part&&part.source.executor==='zhushenglang'));
    if(!needsWave)return invoke([]);
    const board=await this.waveSource(day).catch(()=>undefined);
    if(!board)return invoke([]);
    const directory=mkdtempSync(join(tmpdir(),'chives-composite-wave-'));
    try{
      const path=join(directory,'snapshot.json');
      writeFileSync(path,JSON.stringify(board),{flag:'wx',mode:0o600});
      return await invoke(['--wave-board',path]);
    }finally{rmSync(directory,{recursive:true,force:true});}
  }
  async refreshIndustries(day:string) {
    const directory=join(this.fundamentals,'industry');
    if(existsSync(directory)&&readdirSync(directory).some(file=>file.startsWith('sw2021-'+day+'_')&&file.endsWith('.json')))return;
    if(this.industryRefresh)return this.industryRefresh;
    if(this.industryRetryAfter>Date.now())return;
    this.industryRetryAfter=Date.now()+15*60_000;
    this.industryRefresh=promisify(execFile)(this.python,[
      join(this.root,'scripts','collect-fund-industries.py'),'--output',directory,
    ],{maxBuffer:128*1024,timeout:45_000,windowsHide:true})
      .then(()=>{this.invalidate(day);})
      .finally(()=>{delete this.industryRefresh;});
    return this.industryRefresh;
  }
  async refreshDividendData(day:string) {
    if(this.dividendRefresh)return this.dividendRefresh;
    if(this.dividendRetryAfter>Date.now())return;
    this.dividendRetryAfter=Date.now()+30*60_000;
    this.dividendRefresh=promisify(execFile)(this.python,[
      join(this.root,'scripts','collect-fund-dividend-data.py'),'--output',this.fundamentals,
    ],{maxBuffer:128*1024,timeout:180_000,windowsHide:true})
      .then(()=>{this.invalidate(day);})
      .finally(()=>{delete this.dividendRefresh;});
    return this.dividendRefresh;
  }
  async refreshOperatingData(day:string, strategies:{quality:boolean; fscore:boolean; value:boolean; valueHoldings:string[]}) {
    if(this.operatingRefresh)return this.operatingRefresh;
    if(this.operatingRetryAfter>Date.now())return;
    this.operatingRetryAfter=Date.now()+15*60_000;
    this.operatingRefresh=promisify(execFile)(this.python,[
      join(this.root,'scripts','collect-fund-operating-data.py'),'--output',this.fundamentals,
      '--daily',this.daily,'--trade-date',day,
      ...(strategies.quality?['--quality']:[]),
      ...(strategies.fscore?['--fscore']:[]),
      ...(strategies.value?['--value',...strategies.valueHoldings.flatMap(code=>['--value-holding',code])]:[]),
    ],{maxBuffer:256*1024,timeout:360_000,windowsHide:true})
      .then(({stdout})=>{
        if(!stdout.trim())return;
        this.invalidate(day);
        const receipt=JSON.parse(stdout.trim().split('\n').at(-1)!) as {valueRemaining?:number};
        if(receipt.valueRemaining)this.operatingRetryAfter=Date.now()+30_000;
      })
      .catch(error=>{
        // At 15:10 the daily importer may not have reached the local close yet.
        this.operatingRetryAfter=Date.now()+2*60_000;
        throw error;
      })
      .finally(()=>{delete this.operatingRefresh;});
    return this.operatingRefresh;
  }
  async refreshEarnings(day:string, begin:string, end:string, rapid=false) {
    if(this.earningsRefresh)return this.earningsRefresh;
    if(this.earningsRetryAfter>Date.now())return;
    this.earningsRetryAfter=Date.now()+(rapid?60_000:15*60_000);
    this.earningsRefresh=promisify(execFile)(this.python,[
      join(this.root,'scripts','collect-fund-earnings-data.py'),'--output',this.fundamentals,'--begin',begin,'--end',end,
    ],{maxBuffer:256*1024,timeout:360_000,windowsHide:true})
      .then(()=>{this.invalidate(day);})
      .finally(()=>{delete this.earningsRefresh;});
    return this.earningsRefresh;
  }
  async loadEarningsOpening(reference:string, session:string, now:()=>Date, rapid:boolean, after?:string, strategy='earnings') {
    const key=[reference,session,after??''].join('/');
    if(this.openingScan?.key===key&&this.openingScan.expires>Date.now())return (await this.openingScan.task)[strategy];
    const task=(async()=>{
      await this.refreshEarnings(reference,reference,session,rapid).catch(()=>undefined);
      return this.scanEarningsOpening(reference,session,now(),after);
    })();
    this.openingScan={key,expires:Date.now()+(rapid?50_000:180_000),task};
    return (await task)[strategy];
  }
  async readEarningsOpening(reference:string, session:string, asOf:Date, after?:string, strategy='earnings',
    evidenceSymbols:readonly string[]=[]){
    return (await this.scanEarningsOpening(reference,session,asOf,after,evidenceSymbols))[strategy];
  }
  private async scanEarningsOpening(reference:string, session:string, asOf:Date, after?:string,evidenceSymbols:readonly string[]=[]) {
    const catalogFile=this.catalogFile;
    const {stdout}=await this.withWaveSnapshot(catalogFile,reference,undefined,args=>promisify(execFile)(this.python,[
      join(this.root,'scripts','fund-strategy-scan.py'),this.daily,reference,
      catalogFile,this.fundamentals,
      '--compressed',...(this.isolateUnavailable?['--isolate-unavailable']:[]),'--opening-session',session,'--as-of',asOf.toISOString(),...(after?['--filings-after',after]:[]),
      ...(evidenceSymbols.length?['--opening-case-symbols',evidenceSymbols.join(',')]:[]),...this.replayArguments(),...args,
    ],{encoding:'buffer',maxBuffer:64*1024*1024,timeout:25_000,windowsHide:true}),usesFilingVote);
    return parseBoards(stdout);
  }
  async load(id:string,day:string,researchAsOf?:Date,onUsage?:(id:string,started:Date,available:boolean)=>void) {
    if(id==='rotation'){
      const frame=await this.rotationFrame(day);
      const file=researchAsOf&&this.isolateUnavailable?this.sessionRiskFile?.(day):undefined;
      const result=rotationBoard(day,frame,researchAsOf,file?JSON.parse(readFileSync(file,'utf8')):undefined);
      onUsage?.(id,new Date(),true);
      return result;
    }
    const key=researchAsOf?day+'/'+researchAsOf.toISOString():day;
    let batch=this.batches.get(key);
    const started=new Date();
    if (!batch || batch.expires<=+started) {
      const catalogFile=this.catalogFile;
      const riskFile=this.isolateUnavailable&&researchAsOf?this.sessionRiskFile?.(day):undefined;
      const task = this.withWaveSnapshot(catalogFile,day,undefined,args=>promisify(execFile)(this.python, [
        join(this.root,'scripts','fund-strategy-scan.py'),this.daily,day,
        catalogFile,this.fundamentals,'--compressed',...(this.isolateUnavailable?['--isolate-unavailable']:[]),
        ...(researchAsOf?['--research-as-of',researchAsOf.toISOString()]:[]),
        ...(riskFile?['--session-risk',riskFile]:[]),
        ...this.replayArguments(),...args,
      ],{encoding:'buffer',maxBuffer:64*1024*1024,timeout:90_000,windowsHide:true}))
        .then(result=>parseBoards(result.stdout));
      batch={id:randomUUID(),started,task,expires:scanExpiry(day,+started)};
      this.batches.set(key,batch);
      // Share failures within a polling round, then let the next round retry.
      const entry=batch;
      void task.catch(()=>{entry.expires=Math.min(entry.expires,Date.now()+30_000);});
      if(this.batches.size>5)this.batches.delete(this.batches.keys().next().value!);
    }
    let available=false;
    try{
      const result=await batch.task;
      available=true;
      const board=result[id];
      if(!board)throw Error('策略引擎未生成 '+id+' 在 '+day+' 的快照');
      return board;
    }finally{
      try{onUsage?.(batch.id,batch.started,available);}
      catch(error){console.warn('[strategy-scan-usage]',error instanceof Error?error.message:String(error));}
    }
  }
  async diagnose(id:string,day:string,codes:readonly string[]) {
    const symbols=[...new Set(codes)].sort().join(',');
    const key=[day,id,symbols].join('/');
    const cached=this.diagnoses.get(key);
    const started=Date.now();
    if(cached&&cached.expires>started)return cached.task;
    const catalogFile=this.catalogFile;
    const task=this.withWaveSnapshot(catalogFile,day,id,args=>promisify(execFile)(this.python, [
      join(this.root,'scripts','fund-strategy-scan.py'),this.daily,day,catalogFile,this.fundamentals,
      '--diagnose',id,symbols,...args,
    ],{maxBuffer:512*1024,timeout:35_000,windowsHide:true})).then(result=>JSON.parse(result.stdout) as StrategyDiagnosis);
    this.diagnoses.set(key,{expires:scanExpiry(day,started),task});
    void task.catch(()=>{if(this.diagnoses.get(key)?.task===task)this.diagnoses.delete(key);});
    if(this.diagnoses.size>48)this.diagnoses.delete(this.diagnoses.keys().next().value!);
    return task;
  }
}
