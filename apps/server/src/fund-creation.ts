import { planText } from './strategies/selection-plan.js';
import { searchInputs, scanIdentity } from './strategies/creation-inputs.js';
import type { Phase } from './strategies/creation-audit.js';
import { creationPolicy } from './bots/creation-policy.js';
import { needsDepth, windowLibrary } from './strategies/window-library.js';
import { DeskInputs } from './dashboard/desk-inputs.js';
import { previewExcerpt } from './settings/profile-excerpt.js';
import { preferences } from './settings/workbench.js';
import type { BotPortraitDto } from './api/protocol.js';
import { readFileSync } from 'node:fs';
import type { BotRegistry } from './bots/index.js';
import { discardWorkshopReservation, installFundPackage, previewFundPackage, readBotGuide, readInstalledFund, verifyInstallHistoryCases } from './bots/fund-install.js';
import { fundPackageDigest } from './bots/fund-package.js';
import { FundUsage } from './settings/fund-usage.js';
import type { ChivesConfig } from './config.js';
import { botWorkspace, resolveWorkspacePath, validateMessageAttachments } from './deliverables/index.js';
import { AppError } from './errors.js';
import { CapabilityCenter } from './harness/capability-center.js';
import { join as joinPath } from 'node:path';
import { Trials } from './ideas/trials.js';
import { installedStrategy } from './bots/fund-install.js';
import { runMinuteArchive } from './strategies/minute-archive.js';
import { creationScanCutoff, simulateCreation, historyWindow, verifiedCreation } from './strategies/creation-history.js';
import { mkdtempSync as trialTemp, writeFileSync as trialWrite, rmSync as trialRemove } from 'node:fs';
import { tmpdir as trialTmpdir } from 'node:os';
import { minuteService } from './bots/minute-workshop.js';
import { CreationStudio } from './bots/creation-studio.js';
import { creationRoute, creationModel } from './harness/creation-model.js';
import { MarketSync } from './market-sync.js';
import { HostDriver } from './harness/host.js';
import { ModelProviderStore } from './settings/model-provider.js';
import { CompanyActionStore } from './strategies/company-actions.js';
import { MarketCompass } from './dashboard/compass.js';
import { FundStrategyScan, fundScanKey, type FundStrategy } from './strategies/catalog.js';
import { replayInstallHistoryCases } from './strategies/fund-history-cases.js';
import { researchBooks } from './strategies/research-books.js';
import { readOpeningEvidence } from './strategies/opening-evidence.js';
import { readEarningsOpeningEvidence, readStrategyEvidence } from './strategies/strategy-evidence.js';
import { WaveFund, localTime } from './strategies/fund.js';
import { applyWaveParameters } from './strategies/wave-parameters.js';
import { planHistorical } from './strategies/fund-model.js';
import { SurgeBoard } from './strategies/surge.js';
import { Store } from './store/index.js';


// One set of trial, publication and installation checks for the host and the workbench.
type LocalFund=ReturnType<typeof readInstalledFund>;
type Publication=import('./bots/strategy-publication.js').PublicCopy;
type Services={
  config:ChivesConfig; now:()=>Date; store:Store; desk:DeskInputs; waves:SurgeBoard;
  fundRoot:string; installedStrategies:FundStrategy[]; registry:BotRegistry;
  localFunds:Map<string,LocalFund>; accounts:Map<string,WaveFund>; localFundCards:ReadonlyMap<string,unknown>;
  fundUsage:FundUsage; center:CapabilityCenter; companyActions:CompanyActionStore;
  modelProvider:ModelProviderStore; effectiveModel:()=>{model:string}; compass:MarketCompass;
  openingEvidenceDir:string; strategyEvidenceDirectory:string; trials:Trials|undefined; workshop:CreationStudio;
  displayFor:(id:string)=>{name:string}|undefined|null;
  reviewEnabled:(fund:LocalFund)=>boolean; portraitCatalog:()=>BotPortraitDto[];
  studyHistory:(instance:string)=>import('./api/protocol.js').StudyReview[];
  ensureAccount?:(id:string)=>void; activateInstalledFund:(id:string)=>void; capture:(id:string)=>void; requireLimits:boolean;
};
export function createFundCreation(services:Services) {
  const {config,now,store,desk,waves,fundRoot,installedStrategies,registry,localFunds,accounts,localFundCards,
    fundUsage,center,companyActions,modelProvider,effectiveModel,compass,openingEvidenceDir,strategyEvidenceDirectory,
    trials,workshop,displayFor,reviewEnabled,portraitCatalog,studyHistory,activateInstalledFund,capture,requireLimits}=services;
  function fundInstallContext(ownership:Pick<Parameters<typeof installFundPackage>[1],'ownerId'|'provenance'|'market'|'catalogWorkshop'|'cloneLimits'|'cloneProfile'|'workshopSource'>){
    return {installationRoot:fundRoot,repoRoot:config.repoRoot,now:now(),requireLimits,...ownership,
      reservedIds:[...registry.list().map(bot=>bot.id),...installedStrategies.map(spec=>spec.id)],
      reservedNames:registry.list().map(bot=>bot.name)};
  }
  function verifyCreationContext(requestBody:unknown,ownership:Parameters<typeof fundInstallContext>[0]){
    const context=fundInstallContext(ownership);
    return verifyInstallHistoryCases(requestBody,context,(strategy,cases)=>replayInstallHistoryCases({
      strategy,cases,repoRoot:config.repoRoot,daily:waves.daily,closedDates:desk.closedDates(now(),desk.dates.length),
      calendar:desk.dates,now:now(),
      opening:day=>readOpeningEvidence(openingEvidenceDir,day),
      loadWave:async day=>{
        const board=await waves.load(day);
        return board&&'picks' in board?board:undefined;
      },
    }));
  }
  async function runCreationTrial(spec:FundStrategy,binding:string,years:number,signal:AbortSignal,phase:Phase,progress?:(n:number,total:number)=>void,studyEnd?:string){
    if(spec.intraday)throw Error('盘中策略请使用分钟研究，不能套用日线撮合或建账');
    let dayIndex=0,dayCount=0;
    const key=fundScanKey(spec);
    const shared=phase==='delivery'?undefined:searchInputs.getStore();
    const started=shared?(shared.started??=now()):now();
    const through=studyEnd??desk.closedDates(started,desk.dates.length).at(-1)??'';
    const range=historyWindow(desk.dates,studyEnd??localTime(started).slice(0,10),through,years);
    const model=creationRoute.getStore()?.model??effectiveModel().model;
    const scan=scanIdentity(spec);
    const evidence=windowLibrary(config.repoRoot,waves.daily,
      joinPath(config.repoRoot,'runtime','research-factors','windows'),signal,'standard',undefined,through,
      (day,at,codes)=>companyActions.assess(day,at,codes));
    const windows=needsDepth(spec)?undefined:evidence;
    const temp=trialTemp(joinPath(trialTmpdir(),'chives-trial-'));
    try{
      const file=joinPath(temp,'catalog.json');
      trialWrite(file,JSON.stringify([spec]),{mode:0o600});
      const wave=async(day:string)=>{const b=await waves.load(day);return b&&'picks' in b?b:undefined;};
      const scanner=new FundStrategyScan(config.repoRoot,waves.daily,file,wave,undefined,true,day=>{
        const snapshot=evidence.sessionRisk(day);
        if(!snapshot)return undefined;
        const path=joinPath(temp,'risk-'+day+'.json');
        trialWrite(path,JSON.stringify(snapshot),{mode:0o600});
        return path;
      });
      return await simulateCreation(joinPath(config.dataDir,'creation-history'),
        binding,years,{
        ...range,phase,calendar:desk.dates,daily:waves.daily,repoRoot:config.repoRoot,strategy:spec.id,configuration:spec,
        ...(windows?{window:windows.load,windowStats:windows.stats}:{}),
        checkpoint:async()=>{progress?.(++dayIndex,dayCount);},
        preflight:async(dayList:readonly string[])=>{
          dayCount=dayList.length+1;
          if(windows)await windows.prepareTrial(dayList,range.from);
          else await evidence.prepareDistributions(through,range.from,dayList);
          if(spec.executor==='rotation'){
            const build=(path:string)=>scanner.prepareRotation(range.from,through,path,signal);
            if(shared)scanner.useRotationSource(await shared.rotationSource([scan,range.from,through,evidence.sessionRisk(through)?.sha256].join('/'),build));
            else await build(joinPath(temp,'rotation'));
          } },
        signal,
        earningsOpening:async(ref,day,at,after)=>{
          const old=readEarningsOpeningEvidence(strategyEvidenceDirectory,ref,day,at,after,key);
          if(old)return old;
          const board=await scanner.readEarningsOpening(ref,day,at,after,key);
          return board?{board,origin:'reconstructed'}:undefined;
        },
        load:async day=>{
          const archived=spec.executor!=='rotation'&&!spec.nativeParameters&&!spec.mechanical&&!spec.composite&&readStrategyEvidence(strategyEvidenceDirectory,key,day,waves.daily);
          if(archived)return archived;
          const original=key==='zhushenglang'?await wave(day):undefined;
          const cutoff=creationScanCutoff(day,started);
          const read=()=>scanner.load(key,day,cutoff);
          const board=original?applyWaveParameters(original,spec):shared?
            await shared.board(scan,day,cutoff,evidence.sessionRisk(day)?.sha256,read):await read();
          if(board?.coverage.status==='missing'){
            const {coverage}=board;
            const gap=spec.executor==='fscore'?'缺少当日可核验的行业分类、财报或估值，无法判断行业低估及财务评分。':'缺少有效市场资料。';
            throw Error(day+' '+('reason' in coverage?String(coverage.reason):gap)+' 有效 '+coverage.valid+' / '+coverage.expected+'，未使用未来资料补齐。');
          }
          return board?{board,origin:'reconstructed'}:undefined;
        },
        researchBooks:researchBooks(joinPath(config.repoRoot,'runtime','research-factors','hf-books')),
        opening:day=>readOpeningEvidence(openingEvidenceDir,day),openingOrigin:()=>'archived',
        verifiedOpeningRisk:day=>evidence.sessionRisk(day)?.sha256,
        corporateActions:evidence.corporateActions,
        plan:(input,runtime)=>planHistorical(modelProvider,model,spec,input,{...runtime,signal:AbortSignal.any([signal,runtime.signal])}),
      });
    }finally{evidence.close();trialRemove(temp,{recursive:true,force:true});}
  }
  function readBackCopy(fund:ReturnType<typeof readInstalledFund>,expected:Publication){
    if(readFileSync(joinPath(fund.paths.strategy,'workbench.json'),'utf8')!==planText(fund.strategy))
      throw Error('工作台的调研、买卖信号与定稿规则不一致。');
    const active=fund.revisions.active();
    for(const key of ['duties','persona'] as const){
      if(active[key]!==expected[key]||fund[key]!==expected[key]||readFileSync(joinPath(fund.paths.root,key+'.md'),'utf8')!==expected[key])
        throw Error('职责或人格与定稿不一致，请重新核验。');
    }
    if(active.introduction!==expected.introduction||active.guide!==expected.guide||
       !readBotGuide(fund).endsWith(expected.guide)||fund.introduction!==expected.introduction||
       readFileSync(joinPath(fund.paths.root,'introduction.md'),'utf8')!==expected.introduction)
      throw Error('本机简介或策略详解与已核验的交付稿不一致。');
  }
  async function installRequestedFund(requestBody:unknown, ownership:Parameters<typeof fundInstallContext>[0],signal?:AbortSignal,carry?:ReturnType<typeof verifiedCreation>,publication?:Publication) {
    let identity:ReturnType<typeof installFundPackage>;
    try {
      const context=await verifyCreationContext(requestBody,ownership);
      signal?.throwIfAborted();
      identity=installFundPackage(requestBody,carry?{...context,...carry,...(publication?{publication}:{})}:context);
    }catch(error){
      throw new AppError(400,'fund_install',error instanceof Error?error.message:String(error));
    }
    activateInstalledFund(identity.id);
    capture(identity.id);
    return identity;
  }

  async function dispatch(body:Record<string,unknown>,host:HostDriver,market:Pick<MarketSync,'uid'|'read'|'cloneSpec'>,
    sync:(id:string)=>Promise<boolean>){
    const owner={ownerId:market.uid,catalogWorkshop:true as const};
    const through=desk.closedDates(now(),desk.dates.length).at(-1)??'';
    const route=['read','detail','cancel','end','probe','reports','report'].includes(String(body.action))?undefined:creationModel(host.selected,effectiveModel().model);
    const policy=route?creationPolicy():undefined;
    const binding=(v:{requestId:string;package:Parameters<typeof fundPackageDigest>[0]},phase:Phase)=>
      JSON.stringify([market.uid,v.requestId,fundPackageDigest(v.package),route,policy!.digest,phase]);
    const handle=()=>workshop.handle(body,{
      ...(policy?{policy}:{}),
      ...(trials?{seed:(trial:string,digest:string)=>trials.seed(market.uid,trial,digest)}:{}),
      files:async paths=>{
        if(!preferences(store).attachmentsRead)throw Error('请先开启附件读取。');
        const root=botWorkspace(config.dataDir,'advisor');
        const files=validateMessageAttachments(root,paths);
        const texts=[];
        for(const file of files){
          if(file.size>4194304)throw Error('单份附件不能超过 4 MB。');
          const bytes=readFileSync(resolveWorkspacePath(root,file.path));
          const part=await previewExcerpt(config.repoRoot,{name:file.name,base64:bytes.toString('base64')});
          if(part.truncated)throw Error('附件内容过长，请摘录策略相关部分后重新发送。');
          texts.push('附件 '+file.name+'\n'+part.text);
        }
        return texts.join('\n\n');
      },
      calendar:desk.dates,minute:minuteService(config.repoRoot,desk.dates,through),owner:market.uid,through,discard:id=>discardWorkshopReservation(fundRoot,id),
      used:registry.list().map(b=>({id:b.id,name:displayFor(b.id)?.name??b.name,introduction:'',
        portrait:store.settings.get<string>('bot.portrait/'+b.id)??b.portrait_id??''})),
      ask:(message,signal)=>host.workshopTurn(message,signal),
      market,portraits:portraitCatalog().map(p=>p.id),
      previewTest:async value=>{
        if(!fundUsage.budget('*').enabled)throw Error('请先启用模拟账户预算。');
        return previewFundPackage(value,await verifyCreationContext(value,owner));
      },
      preview:async value=>{
        if(!fundUsage.budget('*').enabled||center.disabled().has('tools/fund_revision'))
          throw Error('请先启用模拟账户预算及每周策略复盘工具。');
        return previewFundPackage(value,await verifyCreationContext(value,owner));
      },
      studyWindow:async signal=>{
        const library=windowLibrary(config.repoRoot,waves.daily,joinPath(config.repoRoot,'runtime','research-factors','windows'),signal);
        try{
          const covered=await library.coveredThrough(through);
          const day=desk.dates.findLast(date=>date<=covered);
          if(!day)throw Error('暂无完整的历史撮合日期。');
          const range=historyWindow(desk.dates,day,day,3);
          return {...range,days:desk.dates.filter(date=>date>=range.from&&date<=day).length};
        }finally{library.close();}
      },
      run:(v,years,signal,research,progress,delivery,studyEnd)=>{
        const phase=delivery?'delivery':research?'research':'candidate';
        if(v.package.strategy.intraday)return runMinuteArchive({repo:config.repoRoot,root:joinPath(config.dataDir,'creation-history'),
          spec:installedStrategy(v.package,v.package.id,v.package.name),binding:binding(v,phase),calendar:desk.dates,asOf:through,
          years,signal,phase,progress});
        return runCreationTrial(installedStrategy(v.package,v.package.id,v.package.name),
          binding(v,phase),years,signal,phase,progress,studyEnd);
      },
      load:(v,t,delivery,studyEnd)=>{
        const phase=delivery?'delivery':'candidate';
        return verifiedCreation(joinPath(config.dataDir,'creation-history'),binding(v,phase),t,
          studyEnd??desk.closedDates(now(),desk.dates.length).at(-1)??'',phase);
      },
      benchmark:async dates=>{
        const rows=await Promise.all([...new Set(dates.map(d=>d.slice(0,4)))].map(y=>
          compass.benchmark(y+'-01-01',y+'-12-31',through)));
        return new Map(rows.flat().map(x=>[x.date,x.close]));
      },
      rehearse:async (value,carry,source)=>{
        const publisherId=source?.code.split('@')[1]?.split('/')[0];
        const context=await verifyCreationContext(value,source&&publisherId?{...owner,workshopSource:{pkg:source.pkg,publisherId}}:owner);
        const root=trialTemp(joinPath(trialTmpdir(),'chives-studio-preview-'));
        try{
          const identity=installFundPackage(value,{...context,installationRoot:root,...carry});
          const fund=readInstalledFund(root,identity.id);
          readBackCopy(fund,value.package);
          const account=new WaveFund(config.repoRoot,root,identity.id,fund.strategy.id,true,fund.strategy,identity.accountId,fund.paths.fund);
          const report=account.report(),last=carry.historicalClose.at(-1)!;
          const ready=account.running&&report.status==='running';
          if(!ready||report.replayThrough!==last.date||report.last?.equity!==last.equity||
            report.last?.cash!==last.cash||report.days!==carry.historicalClose.length||
            report.trades.length!==carry.historicalClose.reduce((n,d)=>n+d.trades.length,0)||
            account.strategySelectionHistory()?.dates.length!==report.days||!fund.originalCards?.layout?.length)
            throw Error('隔离试装未通过账户与选股历史核对。');
        }finally{trialRemove(root,{recursive:true,force:true});}
      },
      record:(id,rows)=>{
        const instance=localFunds.get(id)?.identity.instanceId;
        if(!instance)throw Error('尚未找到已安装的研究档案。');
        const prior=studyHistory(instance);
        if(!prior.some(r=>r.stage.includes('轮逐日回放'))){
          store.settings.set('fund.study.progress/'+instance,[...rows,...prior]);
          capture(id);
        }
      },
      sync,
      verify:(id,trial,expected)=>{
        services.ensureAccount?.(id);
        const fund=localFunds.get(id),account=accounts.get(id),report=account?.report();
        if(fund)readBackCopy(fund,expected);
        const ready=fund&&account?.running&&report?.status==='running'&&reviewEnabled(fund)&&
          center.active().strategies.includes(fund.strategy.id);
        if(!fund||!account||!ready||!localFundCards.has(id)||
          !report||account.strategySelectionHistory()?.dates.length!==trial.days||report.replayThrough!==trial.through||report.days<trial.days||
          report.last?.date===trial.through&&report.last.equity!==trial.equity)
          throw Error('账户已提交，自动运行、历史接续或周复盘尚未通过复核，请恢复后重试验收。');
      },
      install:async (value,signal,idea,source,trial,carry)=>{
        if(!trial||!carry)throw Error('缺少核验后的正式模拟数据');
        const preview=previewFundPackage(value,await verifyCreationContext(value,owner));
        if(preview.id!==value.package.id)throw Error('此 ID 已使用，请修改英文名并重新预览。');
        signal.throwIfAborted();
        const publisherId=source?.code.split('@')[1]?.split('/')[0];
        const created=await installRequestedFund(value,source&&publisherId?{...owner,workshopSource:{pkg:source.pkg,publisherId}}:owner,signal,carry);
        if(idea)store.settings.set('ideas.link/'+created.id+'/'+fundPackageDigest(value.package),idea);
        return created;
      },
    });
    return await (route?creationRoute.run(route,handle):handle());
  }
  return {verifyCreationContext,runCreationTrial,readBackCopy,installRequestedFund,dispatch};
}
