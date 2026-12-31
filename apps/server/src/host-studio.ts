import { DeskInputs } from './dashboard/desk-inputs.js';
import { existsSync, readFileSync } from 'node:fs';
import { buildCatalog, loadBots } from './bots/index.js';
import { installedFundIds, readInstalledFund } from './bots/fund-install.js';
import { readFundCards } from './bots/fund-instance-files.js';
import { fundInstallationRoot } from './bots/fund-paths.js';
import { expandLegacyFundPersona, loadFundOperatingTexts } from './bots/fund-operating-texts.js';
import { FundUsage } from './settings/fund-usage.js';
import { CapabilityCenter } from './harness/capability-center.js';
import { dirname, join as joinPath } from 'node:path';
import { Trials } from './ideas/trials.js';
import { CreationStudio } from './bots/creation-studio.js';
import { MarketSync } from './market-sync.js';
import { HostDriver } from './harness/host.js';
import { ModelProviderStore } from './settings/model-provider.js';
import { CompanyActionStore } from './strategies/company-actions.js';
import { MarketCompass } from './dashboard/compass.js';
import { fundCatalog, fundExecutor } from './strategies/catalog.js';
import { WaveFund } from './strategies/fund.js';
import { SurgeBoard } from './strategies/surge.js';
import { StrategyService } from './strategies/index.js';
import { Store } from './store/index.js';
import { loadConfig } from './config.js';
import { HostJob } from './bots/host-job.js';
import { createFundCreation } from './fund-creation.js';
import { awaitingRegistration, queueHostFund } from './host-registration.js';

type LocalFund=ReturnType<typeof readInstalledFund>;

// No createApp(), HTTP listener, service recovery, trading loop or market uploader.
// Only the normal workbench owns live accounts and the publication queue.
export async function runHostStudio(body:Record<string,unknown>,reply:(value:unknown)=>void){
  const config=loadConfig();
  const {repoRoot:root,dataDir:data}=config;
  const now=()=>new Date();
  const store=Store.open(data);
  const job=new HostJob(data,reply);
  let provider:HostDriver|undefined,client:MarketSync|undefined;
  try{
    const host=provider=new HostDriver(root,data,config.gatewayUrl,'studio');
    const market=client=new MarketSync(data,()=>[],undefined,process.env.CHIVES_MACHINE_SEED);
    const fundUsage=new FundUsage(store.db);
    const modelProvider=new ModelProviderStore(store,data,config.dshHome,host);
    host.modelRuntime=bot=>modelProvider.runtime(undefined,bot);
    const desk=new DeskInputs(store,root,data);
    const strategies=new StrategyService({baseUrl:process.env.CHIVES_STRATEGY_URL??'http://127.0.0.1:18979',now:()=>now().getTime()});
    const waves=new SurgeBoard(root,strategies,store,now);
    const companyActions=new CompanyActionStore(joinPath(dirname(dirname(waves.daily)),'corporate-actions'));
    const compass=new MarketCompass(process.env.CHIVES_COMPASS_URL??'http://127.0.0.1:18976',{baseUrl:config.gatewayUrl,timeoutMs:5000},waves.daily,now);
    const openingEvidenceDir=joinPath(data,'fund-opening-evidence');
    const strategyEvidenceDirectory=joinPath(data,'fund-strategy-evidence');
    const trials=body.idea&&process.env.CHIVES_DISABLE_IDEAS!=='1'
      ?new Trials(store.db,root,waves.daily,()=>desk.closedDates(now(),desk.dates.length).at(-1)??'',openingEvidenceDir):undefined;
    const fundRoot=fundInstallationRoot(data),ids=installedFundIds(fundRoot);
    const exclude=new Set([...ids,...(config.botsDir===joinPath(root,'bots')?installedFundIds(root):[])]);
    const installedStrategies=fundCatalog(root).filter(spec=>{
      if(!config.legacyFundTemplates||!existsSync(joinPath(config.botsDir,spec.botId,'bot.yaml'))||
        !existsSync(joinPath(data,'funds',spec.botId,'account.json')))exclude.add(spec.botId);
      return !exclude.has(spec.botId);
    });
    const catalog=buildCatalog(root);
    const registry=loadBots(config.botsDir,catalog,installedStrategies,exclude);
    const displayFor=(id:string)=>store.settings.get<{name:string;introduction:string}>('fund.display/'+id);
    const localFunds=new Map<string,LocalFund>(),accounts=new Map<string,WaveFund>();
    const localFundCards=new Map<string,ReturnType<typeof readFundCards>>();
    const texts=loadFundOperatingTexts(root);
    function register(id:string){
      const fund=readInstalledFund(fundRoot,id);
      if(installedStrategies.some(spec=>spec.id===fund.strategy.id||spec.botId===id))throw Error('策略标识与本机登记冲突。');
      const display=displayFor(id);
      registry.registerFund(display?{...fund.manifest,name:display.name}:fund.manifest,
        expandLegacyFundPersona(fund.persona,fund.originalPersona,fund.identity.legacy?texts[fundExecutor(fund.strategy)]:undefined));
      installedStrategies.push(fund.strategy);
      localFunds.set(id,fund);
      return fund;
    }
    for(const id of ids)register(id);
    const center=new CapabilityCenter(store,data,catalog,()=>registry.list());
    function activateInstalledFund(id:string){
      if(accounts.has(id))return;
      const fund=localFunds.get(id)??register(id);
      if(fund.identity.ownerId!==market.uid)throw Error('本机身份与拟交付账户不一致。');
      const account=new WaveFund(root,data,id,fund.strategy.id,true,fund.strategy,fund.identity.accountId,fund.paths.fund);
      account.report();
      accounts.set(id,account);
      localFundCards.set(id,readFundCards(fund.paths.root));
    }
    function reviewEnabled(fund:LocalFund){
      const {id,instanceId}=fund.identity;
      const setting=store.settings.get<{enabled?:boolean;deleted?:boolean}>('fund.weekly/'+instanceId);
      return !setting?.deleted&&setting?.enabled!==false&&registry.isHired(id)&&!!accounts.get(id)?.running&&
        fundUsage.budget('*').enabled&&fundUsage.budget(instanceId).enabled&&!center.disabled().has('tools/fund_revision');
    }
    function marketConfirmed(id:string){
      const row=market.status().bots.find(b=>b.bot===id);
      return !!row&&typeof row.seq==='number'&&row.seq>0&&row.seq===row.ack;
    }
    let changed=false;
    const creation=createFundCreation({config,now,store,desk,waves,fundRoot,installedStrategies,registry,localFunds,accounts,localFundCards,
      fundUsage,center,companyActions,modelProvider,effectiveModel:()=>({model:host.name}),compass,openingEvidenceDir,strategyEvidenceDirectory,
      trials,workshop:new CreationStudio(data,job),displayFor,reviewEnabled,activateInstalledFund,requireLimits:true,
      portraitCatalog:()=>JSON.parse(readFileSync(joinPath(root,'apps/web/public/bot-portraits/catalog.json'),'utf8')),
      studyHistory:instance=>store.settings.get<import('./api/protocol.js').StudyReview[]>('fund.study.progress/'+instance)??[],
      // The host publishes a registration only after installation and readback.
      capture:()=>{changed=true;},ensureAccount:activateInstalledFund});
    const result=await creation.dispatch(body,host,market,async id=>{
      const instance=localFunds.get(id)!.identity.instanceId;
      if(changed||!marketConfirmed(id))queueHostFund(data,market.uid,id,instance);
      return !awaitingRegistration(data,instance)&&marketConfirmed(id);
    });
    if('created' in result&&typeof result.created==='string'){
      const id=result.created, fund=localFunds.get(id);
      if(fund&&fund.identity.ownerId===market.uid&&!result.committing&&!result.problem){
        const pending=awaitingRegistration(data,fund.identity.instanceId);
        return {...result,registrationPending:pending,marketConfirmed:!pending&&marketConfirmed(id)};
      }
    }
    return result;
  }finally{
    job.close();
    await provider?.shutdown();
    await client?.close();
    store.close();
  }
}
