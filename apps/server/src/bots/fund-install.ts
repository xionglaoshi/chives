import {planText} from '../strategies/selection-plan.js';
import {creationPolicy} from './creation-policy.js';
import {requireReplay} from '../strategies/creation-history.js';
import {saveSelectionHistory,type SelectionFrame} from '../strategies/selection-history.js';
import { assertFixedLimits } from '../api/execution.js';
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { z } from 'zod';
import { prepareWorkspace } from '../deliverables/workspace.js';
import { appliedFundRule, fundRuleVersions, localTime, WaveFund } from '../strategies/fund.js';
import { parseBotManifest } from './manifest.js';
import { FundRevisionStore } from './fund-revisions.js';
import { fundExecutor, fundStrategySchema } from '../strategies/catalog.js';
import { currentFundPackageFormat, fundFullId, fundIdentitySchema, fundMarketReferenceSchema, fundPackageDigest, fundPackageSchema, fundSourceSchema, type FundIdentity, type FundPackage } from './fund-package.js';
import { availableFundId, fundBotPaths, isLocalFundId } from './fund-paths.js';
import {prepareFundInstanceFiles, verifyFundInventory} from './fund-instance-files.js';
import {canVerifyFundRuleCases, verifyFundRuleCases} from '../strategies/fund-rule-cases.js';
import {prepareFundIntroVideo} from './fund-intro-video.js';
import type {FundHistoryCaseResults,FundHistoryCases} from '../strategies/fund-history-cases.js';
import {DEFAULT_REPO_ROOT} from '../config.js';

const ownerId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).nullable();
const nameSchema = z.string().trim().normalize().regex(/^\p{Script=Han}{3,10}$/u,'Bot 中文名须为 3～10 个汉字');
const requestSchema = z.strictObject({requestId:z.uuid(),name:nameSchema.optional(),package:z.unknown()});
const reservationSchema=fundIdentitySchema.pick({
  requestId:true,id:true,name:true,ownerId:true,packageDigest:true,restoredPrivate:true,market:true,origin:true,parent:true,
});
type FundReservation=z.infer<typeof reservationSchema>;
const draftPrefix='_fund-install-';
export function discardWorkshopReservation(root:string,requestId:string){
  const dir=join(root,'bots',draftPrefix+z.uuid().parse(requestId));
  if(lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())rmSync(dir,{recursive:true,force:true});
}
const ownerClaimSchema=z.strictObject({
  ownerId:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).refine(value=>value!=='chives','chives 归属只供官方开发版本'),
  receiptId:z.uuid(),instanceId:z.uuid(),fundId:z.string(),
});

export interface FundInstallContext {
  publication?:Pick<FundPackage,'guide'|'introduction'>;
  historicalClose?:import('../strategies/fund.js').FundDay[];
  selections?:SelectionFrame[];
  workshopSource?:{pkg:FundPackage;publisherId:string};
  cloneProfile?:{id:string;portrait:string;introduction:string};
  cloneLimits?:import('../api/execution.js').ExecutionPolicy;
  requireLimits?:boolean;
  installationRoot: string;
  repoRoot?: string;
  historyVerification?:{digest:string;results:FundHistoryCaseResults};
  /** Supplied by the host, outside the package or public request. */
  ownerId: string | null;
  /** Only set by the server for plans compiled against the bundled native catalog. */
  catalogWorkshop?:true;
  reservedNames: readonly string[];
  reservedIds: readonly string[];
  /** A verified catalog or entitlement provider supplies these. */
  provenance?: {origin:unknown;parent:unknown};
  restoredPrivate?:true;
  market?:unknown;
  now: Date;
}

// These working files follow the verified instance history, never the source catalog.
function publishStrategyFile(directory:string,name:string,content:string){
  const file=join(directory,name);
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(stat&&!stat.isFile())throw Error('Bot 策略文件必须为普通文件');
  if(stat&&readFileSync(file,'utf8')===content)return;
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
    writeFileSync(temporary,content,{flag:'wx',mode:0o600,flush:true});
    renameSync(temporary,file);
  }finally{rmSync(temporary,{force:true});}
}

export function readBotGuide(fund:ReturnType<typeof readInstalledFund>){
  const {root,strategy}=fund.paths;
  const file=join(strategy,'strategy.md');
  if(!lstatSync(root).isDirectory()||!lstatSync(strategy).isDirectory()||!lstatSync(file).isFile())
    throw Error('本机策略文件无效');
  return readFileSync(file,'utf8');
}

export function readInstalledFund(installationRoot: string, id: string) {
  const paths=fundBotPaths(installationRoot,id);
  const read=(path:string)=>{
    if (!lstatSync(path).isFile()) throw Error('基金 Bot 资料必须是普通文件');
    return readFileSync(path,'utf8');
  };
  if (!lstatSync(paths.root).isDirectory() || !lstatSync(paths.strategy).isDirectory() ||
      !lstatSync(paths.versions).isDirectory())
    throw Error('基金 Bot 目录无效');
  const identity=fundIdentitySchema.parse(JSON.parse(read(paths.identity)));
  if(identity.ownerBinding&&identity.ownerBinding.ownerId!==identity.ownerId)throw Error('基金 Bot 归属回执与身份不一致');
  const pkg=fundPackageSchema.parse(JSON.parse(read(join(paths.versions,'initial-package.json'))));
  if (fundPackageDigest(pkg)!==identity.packageDigest || id!==identity.id) throw Error('基金 Bot 包摘要不一致');
  verifyFundInventory(paths.root,identity);
  const revisions=new FundRevisionStore(paths.versions,pkg);
  const approved=revisions.scheduled();
  if(approved){
    const transition=appliedFundRule(paths.fund,identity.accountId,approved.receipt);
    if(transition)revisions.recordAppliedRules(transition);
  }
  const activePackage=revisions.active();
  const configuration=(candidate:FundPackage)=>identity.legacy?candidate.strategy:installedStrategy(candidate,id,identity.name);
  const strategy=configuration(activePackage);
  const manifest=identity.legacy?parseBotManifest(read(join(paths.versions,'legacy-bot.yaml')),paths.manifest):packageManifest(id,identity.name,activePackage);
  if(strategy.botId!==id||manifest.id!==id||manifest.name!==identity.name||
     manifest.strategies?.length!==1||manifest.strategies[0]!==strategy.id)
    throw Error('基金 Bot、策略及账户登记不一致');
  const rules=JSON.stringify(strategy,null,2)+'\n';
  const changed=!isDeepStrictEqual(strategy,configuration(pkg));
  const parameters={execution:strategy.execution,nativeParameters:strategy.nativeParameters,
    mechanical:strategy.mechanical,composite:strategy.composite,...(strategy.intraday?{intraday:strategy.intraday}:{})};
  const method=strategy.assessment;
  const methodGuide=method&&(changed||!activePackage.guide.includes('## 创建历史与方案比较'))?[
    '## 本版投资判断',method.thesis,'### 放行与观望',method.entry,'### 判断失效',method.invalidation,
    '### 本版执行条件',...(strategy.executor==='fscore'?['九项评分入场下限 '+strategy.nativeParameters?.minimumScore+' 分。']:[]),
    '模型只能放行或否决，固定目标仓位 '+strategy.execution?.fixedAllocationPct+'%。交易上限另行检查。',
    '下方保留创建时的说明。历史示例中的数值不覆盖当前执行条件。',
  ].join('\n\n')+'\n\n':'';
  const guide=changed?['## 当前生效的交易规则','本机策略已换版。以下参数优先于原说明中的示例和阈值。',
    '```json\n'+JSON.stringify(parameters,null,2)+'\n```','## 策略说明',activePackage.guide].join('\n\n'):activePackage.guide;
  if(!identity.legacy)publishStrategyFile(paths.root,'introduction.md',activePackage.introduction);
  publishStrategyFile(paths.strategy,'strategy.json',rules);
  publishStrategyFile(paths.strategy,'workbench.json',planText(strategy));
  publishStrategyFile(paths.strategy,'strategy.md',methodGuide+guide);
  return {identity,strategy,manifest,persona:activePackage.persona,introduction:activePackage.introduction,
    duties:activePackage.duties,review:activePackage.review,introVideo:activePackage.introVideo,
    guide:activePackage.guide,originalPersona:pkg.persona,originalCards:pkg.cards,paths,revisions,configuration,activeDigest:fundPackageDigest(activePackage)};
}

export function approveInstalledFundRules(fund:ReturnType<typeof readInstalledFund>,id:string,receipt:string,now:Date){
  const proposal=fund.revisions.get(id);
  const next=fund.configuration(proposal.package);
  const previous=fund.strategy;
  assertFixedLimits(previous.execution,next.execution);
  const from=fundRuleVersions(previous.id,previous),to=fundRuleVersions(next.id,next);
  if(next.id!==previous.id||next.botId!==previous.botId||from.executor!==to.executor||next.cadence!==previous.cadence)
    throw Error('交易规则修订必须沿用策略标识、执行器和调仓周期');
  return fund.revisions.scheduleRules(id,receipt,{from:from.version,to:to.version},now);
}

export function applyScheduledFundRules(fund:ReturnType<typeof readInstalledFund>,account:WaveFund,calendar:readonly string[],now:Date){
  const scheduled=fund.revisions.scheduled();
  if(!scheduled)return false;
  const recover=appliedFundRule(fund.paths.fund,fund.identity.accountId,scheduled.receipt);
  if(recover){
    fund.revisions.recordAppliedRules(recover);
    account.onCommitted?.();
    return true;
  }
  const stamp=localTime(now);
  const today=stamp.slice(0,10);
  if(!calendar.includes(today)||today<=localTime(new Date(scheduled.at)).slice(0,10)||stamp>=today+'T09:00')return false;
  const prior=calendar[calendar.indexOf(today)-1];
  if(prior&&fund.strategy.cadence==='monthly'&&prior.slice(0,7)===today.slice(0,7))return false;
  if(prior&&fund.strategy.cadence==='weekly'){
    const monday=(date:string)=>{
      const time=new Date(date+'T00:00:00Z');
      return +time-(time.getUTCDay()+6)%7*86_400_000;
    };
    if(monday(prior)===monday(today))return false;
  }
  const proposal=fund.revisions.pending(scheduled.id);
  const next=fund.configuration(proposal.package);
  account.activateRules(fund.strategy,next,today,calendar,scheduled.receipt,now);
  const transition=appliedFundRule(fund.paths.fund,fund.identity.accountId,scheduled.receipt);
  if(!transition)throw Error('模拟账本未保存规则切换');
  fund.revisions.recordAppliedRules(transition);
  // The ledger save precedes the revision pointer. Publish the matched pair
  // immediately, even when rebuilding the scanner or the registry later fails.
  account.onCommitted?.();
  return true;
}

export function installedFundIds(installationRoot: string): string[] {
  const directory=join(installationRoot,'bots');
  if (!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory()) return [];
  return readdirSync(directory,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&isLocalFundId(entry.name)&&
    lstatSync(join(directory,entry.name,'identity.json'),{throwIfNoEntry:false})!==undefined).map(entry=>entry.name);
}

function readIdentities(root: string): FundIdentity[] {
  return readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&!entry.name.startsWith('_'))
    .flatMap(entry=>{
      const file=join(root,entry.name,'identity.json');
      const stat=lstatSync(file,{throwIfNoEntry:false});
      if (!stat) return [];
      if (!stat.isFile()) throw Error('基金 Bot 身份文件必须是常规文件');
      const identity=fundIdentitySchema.parse(JSON.parse(readFileSync(file,'utf8')));
      if (identity.id!==entry.name) throw Error('基金 Bot 身份和目录不匹配');
      return [identity];
    });
}

function readFundReservations(root:string,installed:readonly FundIdentity[]){
  const complete=new Set(installed.map(row=>row.requestId));
  return readdirSync(root,{withFileTypes:true}).flatMap(entry=>{
    if(!entry.isDirectory()||!entry.name.startsWith(draftPrefix))return [];
    const id=entry.name.slice(draftPrefix.length);
    if(!z.uuid().safeParse(id).success||complete.has(id))return [];
    const path=join(root,entry.name,'reservation.json');
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(!stat)return [];
    if(!stat.isFile())throw Error('基金 Bot 创建预留记录无效');
    const reservation=reservationSchema.parse(JSON.parse(readFileSync(path,'utf8')));
    if(reservation.requestId!==id)throw Error('基金 Bot 创建预留目录与请求编号不一致');
    return [reservation];
  });
}

export function installedStrategy(pkg:FundPackage,id:string,name:string) {
  const strategy=pkg.strategy;
  const executor=!(strategy.mechanical||strategy.composite||strategy.intraday)?strategy.executor??strategy.id:undefined;
  return fundStrategySchema.parse({...strategy,id,botId:id,name,...(executor?{executor}:{})});
}

function packageManifest(id:string,name:string,pkg:FundPackage) {
  const components=pkg.strategy.composite?.components??[];
  const executors=[fundExecutor(pkg.strategy),...components.flatMap(part=>'source' in part?[part.source.executor]:[])];
  const skills=new Set(['technical-signals','research-conventions','stock-analysis','daily-review','risk-boundary',
    'portfolio-risk-review','quant-backtest-review']);
  for(const executor of executors){
    if(['dividend','cashflow','fscore','quality','earnings','value'].includes(executor))skills.add('financial-statement');
    if(executor==='sector'||executor==='quality'||executor==='fscore')skills.add('sector-overview');
    if(executor==='earnings')skills.add('earnings-analysis');
    if(executor==='earnings'||executor==='gap')skills.add('premarket-check');
  }
  return parseBotManifest(stringify({
      id,name,english_name:id,permanent:false,role:pkg.strategy.summary,portrait_id:pkg.portrait,
      persona:'persona.md',avatar:{emblem:'peak',tone:'gold'},model:'default',
      skills:[...skills],
      mcp:['cn_market','strategy','cn_l2'],strategies:[id],strategy_alerts:false,
      tools:{code:'sandboxed',write:'workspace-only'},
      can_delegate_to:[],routines:[],memory:{user:'read',bot:'read-write'},background:false,
      trading_guard:false,panels:['strategy:'+id],
    }),id+'/bot.yaml');
}

export function prepareFundInstall(raw:unknown,context:FundInstallContext){
  const request = requestSchema.parse(raw);
  const source = fundPackageSchema.parse(request.package);
  const profile=context.cloneProfile;
  const original=context.cloneLimits?fundPackageSchema.parse({...source,strategy:{...source.strategy,execution:context.cloneLimits}}):source;
  const pkg=profile?fundPackageSchema.parse({...original,portrait:profile.portrait,introduction:profile.introduction}):original;
  if(context.requireLimits&&!pkg.strategy.execution)throw Error('创建前请明确单票上限、总仓上限和最多持股数（strategy.execution）。');
  const digest = fundPackageDigest(pkg);
  const owner = ownerId.parse(context.ownerId);
  const market=context.market===undefined?undefined:fundMarketReferenceSchema.parse(context.market);
  const adapted=context.catalogWorkshop&&context.workshopSource;
  const ancestor=adapted&&fundSourceSchema.parse({id:adapted.pkg.id,publisherId:adapted.publisherId,release:adapted.pkg.release,digest:fundPackageDigest(adapted.pkg)});
  const provenance = ancestor?{parent:ancestor,origin:ancestor}:context.provenance && {
    origin:fundSourceSchema.parse(context.provenance.origin),
    parent:fundSourceSchema.parse(context.provenance.parent),
  };
  if(context.restoredPrivate&&(!owner||owner==='chives'||market||provenance))throw Error('私仓恢复归属不符');
  if(market&&(!owner||!provenance))throw Error('市场安装缺少归属或来源');
  if (!ancestor && provenance && (provenance.parent.digest!==fundPackageDigest(source) ||
    provenance.parent.id!==pkg.id || provenance.parent.release!==pkg.release)) {
    throw new Error('发行包与已核验来源不一致');
  }

  const directory = dirname(fundBotPaths(context.installationRoot,pkg.id).root);
  const directoryStat=lstatSync(directory,{throwIfNoEntry:false});
  if(directoryStat&&!directoryStat.isDirectory())throw Error('Bot 目录必须是实体目录');
  const installed = directoryStat?readIdentities(directory):[];

  const existing = installed.find(row=>row.requestId===request.requestId);
  const reservations=directoryStat?readFundReservations(directory,installed):[];
  const pending=reservations.find(row=>row.requestId===request.requestId);
  const allocated=existing??pending;
  // A cross-channel retry may omit the alias chosen on first installation.
  const name=request.name??(market?allocated?.name:undefined)??pkg.name;
  if(allocated){
    const originalOwner=existing?.ownerBinding?null:allocated.ownerId;
    if(allocated.restoredPrivate!==context.restoredPrivate||allocated.packageDigest!==digest||originalOwner!==owner||allocated.name!==name||
      !isDeepStrictEqual(allocated.parent,provenance?.parent)||!isDeepStrictEqual(allocated.origin,provenance?.origin)||
      !isDeepStrictEqual(allocated.market,market)){
      throw Error('请求编号已用于另一项操作');
    }
    return {existing,pending,id:allocated.id,name,digest,owner,pkg,market,provenance,directory,request};
  }

  if(pkg.format<currentFundPackageFormat&&!provenance)
    throw Error('新建基金 Bot 须使用格式 '+currentFundPackageFormat+' 的创建包。已有账户与已核验的历史发行包可继续使用。');

  if ([...context.reservedNames,...installed.map(row=>row.name),...reservations.map(row=>row.name)].some(row=>row.trim().normalize()===name)) {
    throw Error('基金 Bot 中文名已被占用，请换一个名称');
  }
  const id=availableFundId(profile?.id??pkg.id,value=>context.reservedIds.includes(value)||reservations.some(row=>row.id===value)||
    lstatSync(join(directory,value),{throwIfNoEntry:false})!==undefined);
  if(profile&&profile.id!==id)throw Error("该英文名已使用，请更换。");
  return {existing:undefined,pending:undefined,id,name,digest,owner,pkg,market,provenance,directory,request};
}

export function previewFundPackage(raw:unknown,context:FundInstallContext){
  const prepared=prepareFundInstall(raw,context);
  const {id,name,digest,owner,pkg,existing}=prepared;
  const displayOwner=existing?.ownerId??owner;
  installedStrategy(pkg,id,name);
  packageManifest(id,name,pkg);
  const cases=checkCreationRuleCases(prepared,context);
  return {id,name,digest,ownerId:displayOwner,fullId:fundFullId({id,ownerId:displayOwner}),release:pkg.release,existing:!!existing,
    strategyTitle:pkg.strategy.title,pending:!!prepared.pending,format:pkg.format,...(cases?{ruleCases:cases}:{})};
}

function checkCreationRuleCases(prepared:ReturnType<typeof prepareFundInstall>,context:FundInstallContext){
  if(prepared.existing)return;
  const {pkg}=prepared;
  if(pkg.historyCases){
    if(context.historyVerification?.digest!==prepared.digest)throw Error('创建包的历史案例尚未通过本机校验');
    return context.historyVerification.results;
  }
  if(pkg.ruleCases)return verifyFundRuleCases(context.repoRoot??DEFAULT_REPO_ROOT,pkg.strategy,pkg.ruleCases);
  if(pkg.format>=currentFundPackageFormat&&((!context.provenance&&!context.catalogWorkshop)||canVerifyFundRuleCases(pkg.strategy)))
    throw Error('创建包须提供入场、拒买、退出和缺数的可运行策略案例');
}

export async function verifyInstallHistoryCases(raw:unknown,context:FundInstallContext,
  verify:(strategy:FundPackage['strategy'],cases:FundHistoryCases)=>Promise<FundHistoryCaseResults>):Promise<FundInstallContext>{
  const {existing,pkg,digest}=prepareFundInstall(raw,context);
  if(existing||!pkg.historyCases)return context;
  const results=await verify(pkg.strategy,pkg.historyCases);
  return {...context,historyVerification:{digest,results}};
}

function withFundInstallLock<T>(directory:string,install:()=>T):T {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const file=join(dirname(directory),'.fund-install.sqlite');
  const previous=lstatSync(file,{throwIfNoEntry:false});
  if(previous&&!previous.isFile())throw Error('基金 Bot 创建锁必须是普通文件');
  const fd=openSync(file,'a',0o600);
  closeSync(fd);
  const lock=new DatabaseSync(file);
  try{
    lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
    const result=install();
    lock.exec('COMMIT');
    return result;
  }finally{
    // Closing releases the lock even if an operation threw or the commit failed.
    lock.close();
  }
}

function flushCreationDirectory(directory:string,recursive=false){
  if(process.platform==='win32')return;
  if(recursive){
    for(const entry of readdirSync(directory,{withFileTypes:true})){
      if(entry.isDirectory())flushCreationDirectory(join(directory,entry.name),true);
      else if(entry.isFile()){
        const file=openSync(join(directory,entry.name),'r');
        try{fsyncSync(file);}finally{closeSync(file);}
      }
    }
  }
  const fd=openSync(directory,'r');
  try{fsyncSync(fd);}finally{closeSync(fd);}
}

export function bindFundOwner(installationRoot:string,id:string,verifiedClaim:unknown,now:Date){
  const claim=ownerClaimSchema.parse(verifiedClaim);
  const paths=fundBotPaths(installationRoot,id);
  return withFundInstallLock(dirname(paths.root),()=>{
    const fund=readInstalledFund(installationRoot,id);
    const {identity}=fund;
    if(claim.instanceId!==identity.instanceId||claim.fundId!==identity.id)
      throw Error('已验证归属回执与本机实例不一致');
    if(identity.ownerBinding?.receiptId===claim.receiptId&&identity.ownerId===claim.ownerId)return identity;
    if(identity.ownerId!==null)throw Error('该基金 Bot 已经绑定归属');
    const ledger=new WaveFund(installationRoot,installationRoot,id,fund.strategy.id,true,
      fund.strategy,identity.accountId,paths.fund);
    ledger.report();
    const bound=fundIdentitySchema.parse({...identity,ownerId:claim.ownerId,
      ownerBinding:{ownerId:claim.ownerId,receiptId:claim.receiptId,at:now.toISOString()}});
    const temporary=join(paths.root,'.owner-binding-'+randomUUID()+'.tmp');
    try{
      writeFileSync(temporary,JSON.stringify(bound,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
      renameSync(temporary,paths.identity);
      flushCreationDirectory(paths.root);
    }finally{rmSync(temporary,{force:true});}
    return bound;
  });
}

export function installFundPackage(raw: unknown, context: FundInstallContext): FundIdentity {
  const checked=prepareFundInstall(raw,context);
  if(checked.pkg.strategy.intraday&&(!context.historicalClose||context.restoredPrivate))throw Error('分钟研究须经独立定稿与逐笔核验才能正式建账');
  const {directory}=checked;
  const cases=checkCreationRuleCases(checked,context);
  return withFundInstallLock(directory,()=>{
    const prepared=prepareFundInstall(raw,context);
    if(prepared.existing){
      const scratch=join(directory,draftPrefix+prepared.request.requestId);
      if(lstatSync(scratch,{throwIfNoEntry:false})?.isDirectory())rmSync(scratch,{recursive:true});
      return prepared.existing;
    }
    const {id,name,pkg}=prepared;
    if(context.historicalClose||!context.restoredPrivate){
      requireReplay(context.historicalClose,context.selections,installedStrategy(pkg,id,name),creationPolicy().digest);
    }
    return commitFundInstall(prepared,context,cases);
  });
}

function commitFundInstall(prepared:ReturnType<typeof prepareFundInstall>,context:FundInstallContext,
  cases:ReturnType<typeof checkCreationRuleCases>):FundIdentity{
  const {id,name,digest,owner,pkg,market,provenance,directory,request,pending}=prepared;
  const paths=fundBotPaths(context.installationRoot,id);
  const strategy=installedStrategy(pkg,id,name);
  const scratch=join(directory,draftPrefix+request.requestId);
  const interrupted=lstatSync(scratch,{throwIfNoEntry:false});
  if(interrupted&&!interrupted.isDirectory())throw Error('基金 Bot 创建暂存目录无效');
  if(!pending){
    if(interrupted)rmSync(scratch,{recursive:true});
    mkdirSync(scratch,{mode:0o700});
    const reservation:FundReservation=reservationSchema.parse({
      requestId:request.requestId,id,name,packageDigest:digest,ownerId:owner,restoredPrivate:context.restoredPrivate,...provenance,...(market?{market}:{}),
    });
    const temporary=join(scratch,'reservation.tmp');
    writeFileSync(temporary,JSON.stringify(reservation)+'\n',{flag:'wx',mode:0o600,flush:true});
    renameSync(temporary,join(scratch,'reservation.json'));
    flushCreationDirectory(scratch);
    flushCreationDirectory(directory);
  }
  const staging=join(scratch,'instance');
  // Retry rebuilds unpublished files while keeping the allocated identity and name.
  rmSync(staging,{recursive:true,force:true});
  mkdirSync(staging,{mode:0o700});
  try {
    const write=(file:string,value:string)=>writeFileSync(join(staging,file),value,{flag:'wx',mode:0o600,flush:true});
    mkdirSync(join(staging,'strategy'),{mode:0o700});
    write('bot.yaml',stringify(packageManifest(id,name,pkg)));
    mkdirSync(join(staging,'versions'),{mode:0o700});
    write('versions/initial-package.json',JSON.stringify(pkg,null,2)+'\n');
    write('persona.md',pkg.persona);
    write('duties.md',pkg.duties);
    write('review.md',pkg.review);
    if(strategy.reviewFocus.thinking)write('thinking.yaml',stringify(strategy.reviewFocus.thinking));
    // Keep the original signed package intact on direct clones. The first
    // version of the public text is installed atomically with the account.
    if(context.publication&&(pkg.guide!==context.publication.guide||pkg.introduction!==context.publication.introduction)){
      const revisions=new FundRevisionStore(join(staging,'versions'),pkg);
      const draft=revisions.propose({base:digest,reason:'按定稿模拟结果撰写策略详解和简介',changes:context.publication},context.now);
      revisions.approve(draft.id,context.now);
    }
    write('introduction.md',context.publication?.introduction??pkg.introduction);
    write('strategy/strategy.md',context.publication?.guide??pkg.guide);
    if(pkg.introVideo)prepareFundIntroVideo(staging,pkg.introVideo);
    write('strategy/strategy.json',JSON.stringify(strategy,null,2)+'\n');
    write('strategy/workbench.json',planText(strategy));
    if(readFileSync(join(staging,'strategy','workbench.json'),'utf8')!==planText(strategy))
      throw Error('工作台调研、买卖信号或依据模板回读不一致');
    const scenarios=pkg.ruleCases??pkg.historyCases;
    if(scenarios&&cases){
      mkdirSync(join(staging,'strategy','tests'),{mode:0o700});
      write('strategy/tests/cases.json',JSON.stringify(scenarios,null,2)+'\n');
      write('strategy/tests/receipt.json',JSON.stringify({packageDigest:digest,results:cases},null,2)+'\n');
    }
    prepareWorkspace(join(staging,'workspace'),{now:context.now});
    const account=new WaveFund(context.installationRoot,staging,id,strategy.id,true,strategy,undefined,join(staging,'fund'));
    account.change('clone',context.now,context.historicalClose);
    const accountId=account.report().id;
    if(!accountId)throw Error("模拟账户缺少标识");
    if(context.selections&&context.historicalClose)
      saveSelectionHistory(account.directory,accountId,context.historicalClose,context.selections);
    const identity=fundIdentitySchema.parse({
      format:1,id,name,ownerId:owner,instanceId:randomUUID(),requestId:request.requestId,
      accountId,installedAt:context.now.toISOString(),packageDigest:digest,release:pkg.release,restoredPrivate:context.restoredPrivate,...provenance,...(market?{market}:{}),
    });
    write('identity.json',JSON.stringify(identity,null,2)+'\n');
    prepareFundInstanceFiles(staging,identity,pkg.cards);
    flushCreationDirectory(staging,true);
    if(lstatSync(paths.root,{throwIfNoEntry:false}))throw Error('基金 Bot 目标目录已被占用，请重新提交同一请求');
    renameSync(staging,paths.root);
    flushCreationDirectory(directory);
    flushCreationDirectory(context.installationRoot);
    rmSync(scratch,{recursive:true});
    return identity;
  } finally {
    rmSync(staging,{recursive:true,force:true});
  }
}
