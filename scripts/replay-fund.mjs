import { readFileSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FundStrategyScan, fundCatalog, fundExecutor, fundScanKey } from '../apps/server/dist/strategies/catalog.js';
import { CompanyActionStore } from '../apps/server/dist/strategies/company-actions.js';
import { replayFund } from '../apps/server/dist/strategies/fund-replay.js';
import { readOpeningEvidence } from '../apps/server/dist/strategies/opening-evidence.js';
import { fundEvidenceKey, readEarningsOpeningEvidence, readStrategyEvidence } from '../apps/server/dist/strategies/strategy-evidence.js';
import { applyWaveParameters } from '../apps/server/dist/strategies/wave-parameters.js';
import { MarketCompass } from '../apps/server/dist/dashboard/compass.js';
import { fundRuleVersions, localTime } from '../apps/server/dist/strategies/fund.js';
import { isLocalFundId, fundInstallationRoot } from '../apps/server/dist/bots/fund-paths.js';
import { installedFundIds, readInstalledFund } from '../apps/server/dist/bots/fund-install.js';
import { usesFilingVote } from '../apps/server/dist/strategies/composite-strategy.js';

const {positionals,values}=parseArgs({allowPositionals:true,options:{'research-as-of':{type:'string'}}});
const [strategy, from, through, quotesFile, benchmarkFile] = positionals;
if (!strategy || !from || !through || positionals.length>5) {
  process.stderr.write('用法 node scripts/replay-fund.mjs <策略ID> <首个交易日> <最后交易日> [开盘观测JSON] [指数收盘JSON] [--research-as-of 带时区的取得截止时点]\n');
  process.exit(2);
}
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const installation=basename(dirname(root))==='releases'?dirname(dirname(root)):root;
const local=join(installation,'public-data','mechanical-cache');
const daily=process.env.CN_DAILY_STORE_DB||join(local,'marketdata','daily.sqlite');
const dataDir=resolve(process.env.CHIVES_DATA_DIR??join(installation,'user-data'));
const fundRoot=fundInstallationRoot(dataDir);
const bundled=fundCatalog(root).find(row=>row.id===strategy);
const botId=isLocalFundId(strategy)?strategy:bundled?.botId;
const localFund=botId&&installedFundIds(fundRoot).includes(botId)?readInstalledFund(fundRoot,botId):undefined;
const configuration=localFund?.strategy??bundled;
if(!configuration)throw Error('策略未登记');
const executor=fundExecutor(configuration);
const scanKey=fundScanKey(configuration);
const version=fundRuleVersions(configuration.id,configuration).version;
const revised=localFund?.revisions.history().some(row=>row.effectiveDay)?version:undefined;
const runtimeCatalog=join(dataDir,'fund-strategy-catalog.json');
if(localFund&&executor!=='zhushenglang'){
  const registered=existsSync(runtimeCatalog)&&JSON.parse(readFileSync(runtimeCatalog,'utf8'))
    .find(row=>row.id===configuration.id);
  if(!registered||fundRuleVersions(registered.id,registered).version!==version)
    throw Error('本机运行目录的策略版本尚未同步，请启动 Chives 后重试');
}
const calendar=JSON.parse(readFileSync(process.env.CHIVES_TRADING_CALENDAR||join(root,'config','trade_calendar.json'),'utf8'));
const strategyEvidence=join(dataDir,'fund-strategy-evidence');
const quotesPath=quotesFile?resolve(quotesFile):join(dataDir,'fund-opening-evidence');
const quotes=quotesFile&&!statSync(quotesPath).isDirectory()?JSON.parse(readFileSync(quotesPath,'utf8')):null;
function opening(date){
  if(quotes)return quotes[date];
  return readOpeningEvidence(quotesPath,date);
}
const now=()=>new Date();
const localClock=localTime(now()), today=localClock.slice(0,10);
const closedDay=calendar.findLast(day=>day<today||day===today&&localClock.slice(11)>='15:00');
if(!closedDay||!calendar.includes(from)||!calendar.includes(through)||from>through||through>closedDay)
  throw Error('请选择已经收盘的有效起止交易日');
const researchDate=values['research-as-of'];
const researchAsOf=researchDate===undefined?undefined:new Date(researchDate);
if(researchAsOf&&(executor==='zhushenglang'||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(researchDate)
  ||!(+researchAsOf>=Date.parse(through+'T23:59:59+08:00')&&+researchAsOf<=+now())))
  throw Error('共享策略的研究取得时点须带时区，且位于最后一个回放日结束后至当前之间');
const supplied=benchmarkFile?JSON.parse(readFileSync(resolve(benchmarkFile),'utf8')):undefined;
if(benchmarkFile&&(supplied?.code!=='H00985'||!supplied.closes))throw Error('基准文件须包含 H00985 代码和 closes 日期点位表');
const benchmark=supplied?.closes??{};
if(!benchmarkFile){
  const compass=new MarketCompass('http://127.0.0.1:18976',
    {baseUrl:process.env.CHIVES_GATEWAY_URL??'http://127.0.0.1:18972',timeoutMs:5000},daily,now);
  const firstYear=Number(from.slice(0,4)),lastYear=Number(through.slice(0,4));
  for(let year=firstYear;year<=lastYear&&String(year)<=closedDay.slice(0,4);year++){
    const start=year===firstYear?from:year+'-01-01';
    const end=year===lastYear?through:year+'-12-31';
    for(const row of await compass.benchmark(start,end,closedDay))benchmark[row.date]=row.close;
  }
}
function waveSnapshot(date){
  const file=join(local,'surge-picks',date+'.json');
  return existsSync(file)?JSON.parse(readFileSync(file,'utf8')):undefined;
}
const scanner=new FundStrategyScan(root,daily,localFund?runtimeCatalog:undefined,async date=>waveSnapshot(date));
const actions=new CompanyActionStore(join(local,'corporate-actions'));
const report=await replayFund({repoRoot:root,
  strategy:configuration.id,configuration,calendar,from,through,daily,
  load:async date=>{
    if(researchAsOf)return {board:await scanner.load(scanKey,date,researchAsOf),origin:'reconstructed'};
    const archived=readStrategyEvidence(strategyEvidence,fundEvidenceKey(configuration.id,revised),date,daily);
    if(archived)return archived;
    if(executor!=='zhushenglang')return {board:await scanner.load(scanKey,date),origin:'reconstructed'};
    const board=waveSnapshot(date);
    return board?{board:applyWaveParameters(board,configuration),origin:'reconstructed'}:undefined;
  },
  opening,
  openingOrigin:()=>quotesFile?'supplied':'archived',
  ...(executor==='earnings'||usesFilingVote(configuration)?{
    earningsOpening:async(reference,session,asOf,after)=>{
      const version=fundRuleVersions(configuration.id,configuration).boardVersion;
      const archived=readEarningsOpeningEvidence(strategyEvidence,reference,session,asOf,after,scanKey,fundEvidenceKey(scanKey,revised),version);
      if(archived||!researchAsOf)return archived;
      const board=await scanner.readEarningsOpening(reference,session,asOf,after,scanKey);
      return board?{board,origin:'reconstructed'}:undefined;
    },
  }:{}),
  corporateActions:(date,at,codes)=>actions.assess(date,at,codes),
  benchmark:date=>Number.isFinite(benchmark[date])&&benchmark[date]>0?benchmark[date]:undefined,
  benchmarkSource:benchmarkFile?'提供的中证全指全收益 H00985收盘文件':'Chives 数据站 · 中证全指全收益 H00985日线',
});
process.stdout.write(JSON.stringify(report,null,2)+'\n');
