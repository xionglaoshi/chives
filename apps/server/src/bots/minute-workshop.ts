import {randomUUID} from 'node:crypto';
import {minuteExecution,overnightExample,minuteScope,type IntradayRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import {minuteCoverage,minuteRoot,csi300} from '../strategies/minute-tape.js';
import {clock} from '../strategies/minute-engine.js';
import {runMinuteStudy,verifyStudy} from '../strategies/minute-replay.js';
import type {Ready} from './studio-results.js';
import {compileWorkshop,type Draft} from './workshop.js';
import {fundPackageDigest} from './fund-package.js';

export const sampleAllocation={fixedAllocationPct:20,maxSinglePct:20,maxTotalPct:100,maxPositions:5};
export function minuteInterest(text:string){
  return /尾盘|分时|盘中|分钟线|早盘|14[：:]30/.test(text);
}
export function matchesOvernight(text:string){
  return [/尾盘|14[：:]30/,/隔夜|次日/,/回踩/,/均线|均价/,/新高/,/涨停/,/主板/,/量比/,/换手/,/市值/].every(re=>re.test(text));
}
export function rulesText(r:IntradayRule,p:ExecutionPolicy){
  if(r.version==='morning-v1')return {
    thesis:'检验近期触板股早盘回踩后的隔夜动量。成本后失去溢价或跌停受阻时需复核。',
    universe:'沪深主板非风险警示股票，前 '+r.limitDays+' 日曾触板，市值 '+r.capMin+' 至 '+r.capMax+' 亿元。',
    signals:'昨日封板池高开占比至少 '+r.openingBreadth+'%，开盘涨幅 ≤ '+r.gapMax+'%，当日涨幅 > '+r.gainAbove+'% 且未封板。不弱于沪深300，指数 ≥ '+r.indexMin+'%。当日量至少为年均量的 '+r.volumePct+'%，量比 ≥ '+r.minRatio+'。按分钟超额涨幅降序、代码升序。',
    entry:clock(r.start)+' 至 '+clock(r.last)+'，创高后回落不超过 '+r.pullPct+'%，自高点起不破分时均价，偏离 ≤ '+r.devPct+'%。逐月训练综合评分 ≥ '+r.minScore+'，隔离两个交易日。',
    sizing:'单票上限 '+p.maxSinglePct+'%，总仓上限 '+p.maxTotalPct+'%，最多 1 只。超过前四分钟均量 '+r.burst+' 倍限 '+r.burstPct+'%，否则量价分低于 '+r.pvFloor+' 限 '+r.weakPct+'%。',
    exit:'次日浮盈达到 '+r.trimGain+'% 先卖一半，昨日封板 '+clock(r.sealedBy)+'、未封板 '+clock(r.otherBy)+' 退出余仓。亏损达到 '+r.softLoss+'% 且同时低于开盘和均价，或亏损达到 '+r.hardLoss+'% 提前清仓。',
    rhythm:'仅空仓每天尝试买入一次，卖出当天不回购同股，下一分钟撮合，受阻余仓顺延。',
    risk:'成交参与率上限 '+r.capacityBps/100+'%，分钟估算单边滑点 '+r.slipBps+' 基点。缺成交证据不视为实测。'+(r.unknownFillPct?'仅作敏感性分析时，量价可核且没有锁板，但盘口缺失无法估计成交概率时按 80% 测算，另记假设次数。已知零对手量不得成交。':''),
    review:'逐周检查隔夜溢价、板上排队、未成交、滑点、封板率与回撤。研究不改已有账户。',
  };
  return {
    thesis:'检验主板活跃个股在尾盘回踩后，次日能否延续强势。若成本后没有溢价，假设不成立。',
    universe:'仅研究沪深主板，排除风险警示和缺少必要股本、涨停、历史成交量的记录。',
    signals:'前 '+r.limitDays+' 个交易日曾'+(r.limitStyle==='hit'?'触及涨停':'收盘涨停')+'。涨幅 '+r.changeLow+'% 至不足 '+r.changeHigh+
      '%，量比至少 '+r.minRatio+'，换手 '+r.turnLow+'% 至 '+r.turnHigh+'%，总市值 '+r.capMin+' 至 '+r.capMax+' 亿元，强于同步'+(r.benchmark==='csi300'?'沪深300':'主板等权')+'涨幅。',
    entry:clock(r.start)+' 至 '+clock(r.last)+' 确认，当日各连续交易分钟'+(r.support==='low'?'最低价':'收盘价')+'不低于累计成交均价。先创日内新高，随后回踩均价上方 '+r.touchPct+'% 以内，连续确认 '+r.confirmBars+' 分钟。下一分钟才可撮合。',
    exit:'下一交易日 '+clock(r.exitFrom)+' 起，较早盘已见高点回落 '+r.pullbackPct+'% 或 '+clock(r.exitBy)+' 到期发出卖单。'+
      (r.holdLimit?'缩量或一字涨停可延后，例外失效时退出。':'不设续持例外。'),
    sizing:'固定分配 '+p.fixedAllocationPct+'%，单票上限 '+p.maxSinglePct+'%，总仓上限 '+p.maxTotalPct+'%，最多 '+p.maxPositions+' 只。',
    rhythm:'相同分钟按实时量比排序，每股每日只发一次买单，不加仓，卖出当日不买回。',
    risk:'缺行情不买，卖出受阻跨日继续处理。参与率上限 '+r.capacityBps/100+'%，滑点 '+r.slipBps+' 个基点。'+minuteScope,
    review:'核对信号时钟、成交依据、缺数、成本、收益、最大回撤、跨日失败和未平仓记录。',
  };
}
// Only a user-confirmed, fully visible set of parameters can create a research draft.
export function researchDraft(d:Draft,rule:IntradayRule,execution:ExecutionPolicy){
  if(d.source||d.seed||d.mode!=='new')throw Error('不能用盘中研究覆盖已有策略来源');
  const answers=rulesText(rule,minuteExecution(execution,rule));
  d.answers=answers;d.composite=false;
  d.plan={kind:'intraday',title:rule.version==='morning-v1'?d.profile.name+' · 早盘隔夜动量':'主板尾盘回踩与次日退出',intraday:rule,execution,layout:[
    {id:'watch',label:'涨停观察'},{id:'tracking',label:'强势筛选'},{id:'qualified',label:'回踩确认'},
    {id:'holding',label:'隔夜持仓'},{id:'risk',label:'退出受阻'},{id:'exited',label:'已退出'}]};
  delete d.problem;delete d.advice;
  d.ready={requestId:randomUUID(),package:compileWorkshop(d,[])};
}
export function minuteService(root:string,calendar:readonly string[],through:string){
  const dir=minuteRoot(root);
  function coverage(years:number,benchmark:IntradayRule['benchmark']=overnightExample.benchmark){
    const data=minuteCoverage(dir,calendar,through,years,false,benchmark);
    return {...data,example:rulesText(overnightExample,sampleAllocation),
      checks:[['主板、涨停、量比、换手与总市值','可计算'],['同步强弱、分时均价、新高后回踩','可计算'],
        ['隔夜可售、冲高回撤、续持及延迟退出','可计算'],[benchmark==='csi300'?'沪深300及个股分钟行情':'主板等权及个股分钟行情',data.ready?'已覆盖':'待补数据'],
        ...(data.tail?[[data.through+' 后尚有 '+data.tail+' 个交易日未回放','成交额估算 '+data.estimated+' 日，缺分钟线 '+data.unavailable+' 日']]:[]),
        ['收盘竞价、逐笔封单和排队成交','缺盘口证据'],['分钟成交及续持判断','仅研究']]};
  }
  async function run(value:Ready,years:number,signal:AbortSignal,progress:(n:number,total:number)=>void){
    const strategy=value.package.strategy,rule=strategy.intraday,execution=minuteExecution(strategy.execution,rule);
    const range=coverage(years,rule?.benchmark);
    if(!rule||!range.ready)throw Error('尚未备齐分钟规则或数据');
    const dates=calendar.filter(d=>d>=range.from&&d<=range.through),binding=fundPackageDigest(value.package);
    const [trial]=await runMinuteStudy({dir,dates,years,signal,progress,binding,paths:rule.version==='morning-v1'?256:32,requireBooks:rule.version==='morning-v1',
      plans:[{label:'确认口径',rule,execution}]});
    verifyStudy(trial!,dates,binding);
    return trial!;
  }
  function benchmark(dates:string[]){
    const series=csi300(dir);
    return new Map(dates.map(day=>[day,series.get(day)!.close]));
  }
  return {coverage,run,benchmark};
}
