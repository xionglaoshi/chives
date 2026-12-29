import {evolutionVerdict} from '../strategies/fund-evolution.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { fundPackageDigest, fundPackageSchema, type FundPackage } from './fund-package.js';
import type { compareFundRules } from '../strategies/fund-revision-replay.js';
import { fundRuleCases } from '../strategies/fund-rule-cases.js';
import { fundHistoryCases } from '../strategies/fund-history-cases.js';
import { fundRuleVersions } from '../strategies/fund.js';
import { originalOpeningSource } from '../strategies/fund-execution.js';

const digestSchema=z.string().regex(/^[a-f0-9]{64}$/);
const texts={persona:z.string().trim().min(1).max(100_000),guide:z.string().trim().min(1).max(100_000),
  introduction:z.string().trim().min(1).max(500),
  duties:z.string().trim().min(1).max(12_000),review:z.string().trim().min(1).max(12_000)};
const changes=z.strictObject({persona:texts.persona.optional(),guide:texts.guide.optional(),
  introduction:texts.introduction.optional(),duties:texts.duties.optional(),review:texts.review.optional(),
  strategy:z.unknown().optional(),ruleCases:fundRuleCases.optional(),historyCases:fundHistoryCases.optional()});
const requestSchema=z.strictObject({
  base:digestSchema,
  reason:z.string().trim().min(3).max(2000),
  changes,
});
const proposalSource=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('market-update'),releaseId:z.uuid(),release:z.string(),digest:digestSchema}),
  z.strictObject({kind:z.literal('autonomous'),round:z.number().int().positive()}),
  z.strictObject({kind:z.literal('conversation'),taskId:z.uuid(),messageId:z.uuid()}),
  z.strictObject({kind:z.literal('historical-study'),from:z.iso.date(),through:z.iso.date(),evidence:digestSchema}),
  z.strictObject({kind:z.literal('settlement-review'),from:z.iso.date(),through:z.iso.date(),evidence:digestSchema}),
]);
export type FundProposalSource=z.infer<typeof proposalSource>;
const revisionSchema=z.strictObject({
  id:z.uuid(),created:z.iso.datetime(),base:digestSchema,baseHead:z.uuid().nullable(),digest:digestSchema,
  reason:z.string().trim().min(3).max(2000),package:fundPackageSchema,
  source:proposalSource.optional(),
});
const approvedRules=z.strictObject({id:z.uuid(),at:z.iso.datetime(),receipt:digestSchema,
  fromVersion:z.string().min(1),toVersion:z.string().min(1)});
const references=z.strictObject({revisions:z.array(z.strictObject({id:z.uuid(),at:z.iso.datetime(),
  receipt:digestSchema.optional(),effectiveDay:z.iso.date().optional()})),scheduled:approvedRules.optional(),
  dismissed:z.array(z.strictObject({id:z.uuid(),at:z.iso.datetime()})).optional()});
export type FundRevision=z.infer<typeof revisionSchema>;
type ReplayComparison=Awaited<ReturnType<typeof compareFundRules>>;
const replayHeader=z.strictObject({format:z.literal(1),id:z.uuid(),base:digestSchema,digest:digestSchema,
  at:z.iso.datetime(),from:z.iso.date(),through:z.iso.date(),status:z.enum(['verified','partial']),comparison:z.unknown()});
const receiptDigest=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const replayCoverage=z.object({requestedDays:z.number().int().min(2),settledDays:z.number().int(),
  checks:z.array(z.object({date:z.iso.date(),priced:z.literal(true),strategyData:z.literal(true),decisionComplete:z.literal(true),
    valuationHash:digestSchema})),
  observations:z.array(z.object({date:z.iso.date(),unquoted:z.literal(0),planned:z.number().int().min(0),
    origin:z.enum(['archived','supplied','fixture','missing']),source:z.string().nullable().optional(),openingHash:digestSchema.optional()})),
  earningsChecks:z.array(z.object({date:z.iso.date(),decisionComplete:z.literal(true),
    source:z.enum(['archived','reconstructed'])})).optional()});

function replayCoversRules(data:z.infer<typeof replayHeader>){
  const result=z.object({baseline:replayCoverage,proposal:replayCoverage}).safeParse(data.comparison);
  if(!result.success)return false;
  const {baseline,proposal}=result.data;
  return [baseline,proposal].every(run=>run.settledDays===run.requestedDays&&run.checks.length===run.requestedDays
    &&run.checks[0]?.date===data.from&&run.checks.at(-1)?.date===data.through
    &&run.checks.every((check,index)=>index===0||check.date>run.checks[index-1]!.date)
    &&run.observations.length===run.requestedDays-1
    &&run.observations.every((row,index)=>row.date===run.checks[index+1]?.date
      &&(row.planned===0||row.origin==='archived'&&row.source===originalOpeningSource&&!!row.openingHash))
    &&(!run.earningsChecks||(run.earningsChecks.length===run.requestedDays-1
      &&run.earningsChecks.every((row,index)=>row.date===run.checks[index+1]?.date))))
    &&baseline.checks.length===proposal.checks.length
    &&baseline.checks.every((check,index)=>check.date===proposal.checks[index]?.date
      &&check.valuationHash===proposal.checks[index]?.valuationHash)
    &&baseline.observations.every((row,index)=>row.openingHash===proposal.observations[index]?.openingHash);
}

function ruleApprovalIssue(draft:FundRevision,replay:z.infer<typeof replayHeader>){
  if((draft.source?.kind==='settlement-review'||draft.source?.kind==='historical-study')&&replay.from<=draft.source.through)
    return '自主复盘提案须用观察窗之后的独立交易日回放。';
  const provenance=z.object({valuationIssues:z.array(z.object({date:z.iso.date(),reason:z.string().min(1)})).optional()})
    .safeParse(replay.comparison);
  if(provenance.success&&provenance.data.valuationIssues?.length){
    const [first]=provenance.data.valuationIssues;
    return `${first!.date} ${first!.reason}，核对原始估值后方可批准。`;
  }
  if(!replayCoversRules(replay))
    return '隔离回放须覆盖两版同源估值、策略决策与全部计划订单所需的原始盘口。';
  return draft.source?evolutionVerdict(replay.comparison).issue:null;
}

function readFile(path:string){
  if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())throw Error('基金 Bot 版本文件不存在或不是普通文件');
  return JSON.parse(readFileSync(path,'utf8')) as unknown;
}

function atomicFile(path:string,value:unknown) {
  const temporary=path+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    renameSync(temporary,path);
    if(process.platform!=='win32'){
      const directory=openSync(join(path,'..'),'r');
      try{fsyncSync(directory);}finally{closeSync(directory);}
    }
  } finally { rmSync(temporary,{force:true}); }
}

export class FundRevisionStore {
  constructor(private readonly directory:string,private readonly original:FundPackage){
    if(!lstatSync(directory).isDirectory())throw Error('基金 Bot 版本目录无效');
  }
  private get currentFile(){ return join(this.directory,'history.json'); }
  private references():z.infer<typeof references> {
    return lstatSync(this.currentFile,{throwIfNoEntry:false}) ? references.parse(readFile(this.currentFile)) : {revisions:[]};
  }
  history() {
    return this.references().revisions;
  }
  scheduled(){
    return this.references().scheduled;
  }
  drafts(){
    const {revisions:history,dismissed}=this.references();
    const head=history.at(-1)?.id??null;
    const current=new Set([...history,...dismissed??[]].map(row=>row.id));
    const base=fundPackageDigest(this.active());
    return readdirSync(this.directory,{withFileTypes:true}).flatMap(entry=>{
      const id=entry.name.endsWith('.json')?entry.name.slice(0,-5):'';
      if(!entry.isFile()||current.has(id)||!z.uuid().safeParse(id).success)return [];
      const draft=this.get(id);
      return draft.baseHead===head&&draft.base===base?[{id,created:draft.created,reason:draft.reason,source:draft.source}]:[];
    }).sort((a,b)=>b.created.localeCompare(a.created)).slice(0,50);
  }
  private revisionFile(id:string) {
    return join(this.directory,z.uuid().parse(id)+'.json');
  }
  get(id:string):FundRevision {
    const result=revisionSchema.parse(readFile(this.revisionFile(id)));
    if(result.id!==id||fundPackageDigest(result.package)!==result.digest)
      throw Error('基金 Bot 提案摘要不一致');
    return result;
  }
  active():FundPackage {
    let current=this.original;
    let head:string|null=null;
    for(const row of this.history()){
      const next=this.get(row.id);
      if(next.baseHead!==head||next.base!==fundPackageDigest(current))throw Error('基金 Bot 版本链不连续');
      current=next.package;
      head=next.id;
    }
    return current;
  }
  propose(input:unknown,now:Date,source?:FundProposalSource):FundRevision {
    const request=requestSchema.parse(input);
    const current=this.active();
    if(request.base!==fundPackageDigest(current))throw Error('策略版本已变化，请重新生成提案');
    const pkg=fundPackageSchema.parse({...current,...request.changes,
      ...(request.changes.historyCases?{ruleCases:undefined}:{}),
      ...(request.changes.ruleCases?{historyCases:undefined}:{})});
    return this.storeDraft(current,pkg,request.reason,now,source);
  }
  private storeDraft(previous:FundPackage,pkg:FundPackage,reason:string,now:Date,source?:FundProposalSource):FundRevision {
    const base=fundPackageDigest(previous),digest=fundPackageDigest(pkg);
    if(previous.format!==pkg.format)throw Error('换版不能绕过原有审查模式');
    if(previous.strategy.execution&&!pkg.strategy.execution)throw Error('已经生效的交易上限不能移除，请明确新的数值');
    if(base===digest)throw Error('提案没有修改内容');
    if(pkg.id!==this.original.id||pkg.name!==this.original.name||pkg.release!==this.original.release
      ||pkg.strategy.id!==this.original.strategy.id||pkg.strategy.cadence!==this.original.strategy.cadence
      ||(pkg.strategy.executor??pkg.strategy.id)!==(this.original.strategy.executor??this.original.strategy.id))
      throw Error('提案不能替换 Bot 的出厂身份');
    if(source){
      for(const row of this.drafts()){
        if(JSON.stringify(row.source)!==JSON.stringify(source))continue;
        const existing=this.get(row.id);
        if(existing.digest===digest)return existing;
      }
    }
    const draft=revisionSchema.parse({id:randomUUID(),created:now.toISOString(),base,baseHead:this.history().at(-1)?.id??null,digest,reason,package:pkg,
      ...(source?{source}:{})});
    writeFileSync(this.revisionFile(draft.id),JSON.stringify(draft,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    return draft;
  }
  rollback(target:string|null,now:Date):FundRevision {
    const history=this.history();
    if(target!==null&&!history.some(row=>row.id===target))throw Error('只能恢复曾经启用的版本');
    const pkg=target===null?this.original:this.get(target).package;
    return this.storeDraft(this.active(),pkg,'恢复已启用的 Bot 版本',now);
  }
  pending(id:string):FundRevision {
    const {revisions,dismissed}=this.references();
    if(dismissed?.some(row=>row.id===id))throw Error('提案已关闭');
    const draft=this.get(id),head=revisions.at(-1)?.id??null;
    if(draft.baseHead!==head||draft.base!==fundPackageDigest(this.active()))
      throw Error('提案依据的版本已变化，请重新生成');
    return draft;
  }
  dismiss(id:string,now:Date){
    const state=this.references();
    const previous=state.dismissed?.find(row=>row.id===id);
    if(previous)return {status:'dismissed' as const,...previous};
    if(state.revisions.some(row=>row.id===id)||state.scheduled?.id===id)
      throw Error('已批准的提案不能关闭');
    this.pending(id);
    const dismissed={id,at:now.toISOString()};
    atomicFile(this.currentFile,{...state,dismissed:[...state.dismissed??[],dismissed]});
    return {status:'dismissed' as const,...dismissed};
  }
  saveReplay(id:string,from:string,through:string,comparison:ReplayComparison,now:Date){
    const draft=this.pending(id);
    const status=comparison.baseline?.complete&&comparison.proposal?.complete?'verified':'partial';
    const data=replayHeader.parse({format:1,id,base:draft.base,digest:draft.digest,at:now.toISOString(),
      from,through,status,comparison});
    const bytes=JSON.stringify(data)+'\n';
    const receipt=receiptDigest(bytes);
    const directory=join(this.directory,'replays');
    mkdirSync(directory,{recursive:true,mode:0o700});
    if(!lstatSync(directory).isDirectory())throw Error('策略回放回执目录无效');
    const path=join(directory,receipt+'.json');
    const temporary=join(directory,'.'+randomUUID()+'.tmp');
    try{
      writeFileSync(temporary,bytes,{flag:'wx',mode:0o600,flush:true});
      try{linkSync(temporary,path);}
      catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
        this.readReplay(id,receipt);
      }
    }finally{rmSync(temporary,{force:true});}
    const approvalIssue=ruleApprovalIssue(draft,data);
    const retrospective=draft.source?.kind==='settlement-review'&&from<=draft.source.through;
    const covered=retrospective&&!comparison.valuationIssues?.length&&replayCoversRules(data);
    return {receipt,status,readyForApproval:approvalIssue===null,approvalIssue,...(retrospective?{covered}:{})};
  }
  readReplay(id:string,receipt:string){
    const draft=this.get(id);
    const directory=join(this.directory,'replays');
    if(!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory())throw Error('找不到策略回放回执');
    const path=join(directory,digestSchema.parse(receipt)+'.json');
    if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())throw Error('找不到策略回放回执');
    const bytes=readFileSync(path);
    if(receiptDigest(bytes)!==receipt)throw Error('策略回放回执摘要不一致');
    const data=replayHeader.parse(JSON.parse(bytes.toString('utf8')));
    if(data.id!==draft.id||data.digest!==draft.digest||data.base!==draft.base)throw Error('回执不属于该提案');
    return data;
  }
  approve(id:string,now:Date):FundRevision {
    const draft=this.get(id),state=this.references(),{revisions:history,scheduled}=state;
    if(history.at(-1)?.id===id)return draft;
    if(scheduled)throw Error('已有交易规则等待生效');
    const previous=this.active();
    this.pending(id);
    if(fundRuleVersions(previous.strategy.id,previous.strategy).version!==
       fundRuleVersions(draft.package.strategy.id,draft.package.strategy).version)
      throw Error('交易规则变更需要先完成隔离回放和持仓规则衔接');
    atomicFile(this.currentFile,{...state,revisions:[...history,{id,at:now.toISOString()}]});
    return draft;
  }
  scheduleRules(id:string,receipt:string,versions:{from:string;to:string},now:Date){
    const state=this.references(),{revisions,scheduled}=state;
    if(revisions.at(-1)?.id===id&&revisions.at(-1)?.receipt===receipt)return {status:'active' as const,id,receipt};
    if(scheduled){
      if(scheduled.id===id&&scheduled.receipt===receipt)return {status:'scheduled' as const,...scheduled};
      throw Error('已有交易规则等待生效');
    }
    this.pending(id);
    if(versions.from===versions.to)throw Error('提案没有可执行交易规则变更');
    const replay=this.readReplay(id,receipt);
    const issue=ruleApprovalIssue(this.get(id),replay);
    if(issue)throw Error(issue);
    const approved=approvedRules.parse({id,receipt,at:now.toISOString(),fromVersion:versions.from,toVersion:versions.to});
    atomicFile(this.currentFile,{...state,scheduled:approved});
    return {status:'scheduled' as const,...approved};
  }
  recordAppliedRules(transition:{from:string;to:string;receipt:string;at:string;effectiveDay:string}){
    const {revisions,scheduled,dismissed}=this.references();
    if(!scheduled||scheduled.receipt!==transition.receipt||scheduled.fromVersion!==transition.from
      ||scheduled.toVersion!==transition.to||transition.at<scheduled.at)
      throw Error('模拟账本规则切换与已批准提案不匹配');
    this.pending(scheduled.id);
    atomicFile(this.currentFile,{dismissed,revisions:[...revisions,{
      id:scheduled.id,receipt:transition.receipt,at:transition.at,effectiveDay:transition.effectiveDay,
    }]});
  }
}
