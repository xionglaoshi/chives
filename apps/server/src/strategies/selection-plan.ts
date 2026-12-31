import type {FundStrategy} from './catalog.js';
import {nativeParameterDefinitions} from './fund-native-parameters.js';
import {ruleDigest} from './mechanical-strategy.js';

export function selectionPlan(s:FundStrategy){
  const morning=s.intraday?.version==='morning-v1'?s.intraday:undefined;
  const annual=s.turnaround,rule=s.mechanical;
  const kind=morning?'morning':annual?'turnaround':rule?.version==='v17'&&rule.metrics.w17_gate?'surprise':
    rule?'mechanical':s.composite?'composite':'native';
  const label=(name:string)=>s.reviewFocus.metrics[name]||name;
  const formula=(r:NonNullable<typeof rule>['buy'][number])=>label(r.left)+' '+
    ({gt:'>',gte:'≥',lt:'<',lte:'≤',eq:'='})[r.op]+' '+(typeof r.right==='string'?label(r.right):r.right)+
    (r.multiplier!=null?' × '+r.multiplier:'');
  const nativeKey=s.executor??s.id;
  const fields=kind==='native'&&Object.hasOwn(nativeParameterDefinitions,nativeKey)?nativeParameterDefinitions[nativeKey]:undefined;
  const parameters=Object.entries(fields??{}).map(([key,f])=>f.label+' '+(s.nativeParameters?.[key]??f.default));
  const watch=s.executor==='rotation'?'行业触发冷门放量、弱转强或温和突破，排除反复探底、三年涨幅过大、套牢过多或资料不足的股票，观察两只龙头及一至四只绩优股。':morning?'最近 '+morning.limitDays+' 个已收盘交易日曾触板，含打开涨停。范围外只观察。':
    annual?'年报评分达到 '+s.nativeParameters?.minimumScore+' 分且经营转好，价格仍有折价、近 60 日表现落后或上次财务筛选后未涨。':
    kind==='surprise'?'定期报告披露后盈利改善，事件日估值仍有修复空间，前期股价尚未充分反应。':
    rule?'观察条件同时满足。'+rule.observe.map(formula).join('，'):s.composite?
      '按子策略的有效期和权重汇总。'+s.composite.components.map(x=>x.label+' '+x.weight+'%').join('，'):
      [s.principle,s.rules,parameters.length?'生效参数为'+parameters.join('、')+'。':''].filter(Boolean).join('');
  const wave=['阶段事件'];
  if((s.nativeParameters?.minimumEntryVolumeRatio??0)>0)wave.push('当日成交量相对前五日均量');
  if((s.nativeParameters?.minimumTrendScore??0)>0)wave.push('主升浪趋势评分');
  const buy=s.executor==='rotation'?['行业启动与市场风险','三项排除条件','五日融资强度及分位','龙头及绩优股组合','试仓、确认或同角色补位','行业及组合预算']:morning?['当日涨幅','相对强度','累计成交量','量比','创高后回踩','均价支撑','封板评分']:
    annual?['市净率行业分位','距一年高点回落','近 60 日涨跌幅']:
    kind==='surprise'?['站上 20 日均线','高于昨收','突破前五日收盘高点','十日相对强度']:
    rule?rule.buy.map(formula):s.composite?s.composite.components.map(x=>x.label+' 买入票'):
    nativeKey==='zhushenglang'?wave:[s.reviewFocus.title+'的逐项买入检查'];
  const sell=s.executor==='rotation'?['试仓连续双弱','行业保护','上涨动力消失','个股资金流出','成本保护','弱行业让位']:morning?['次日浮盈减半','弱势退出','止损','到时退出','延迟余仓']:
    annual?['估值兑现','保护线回撤','长期落后','市场减仓','仓位上限']:
    kind==='surprise'?['风险退出','仓位上限','估值兑现','估值上沿','利润保护','到期']:
    rule?rule.sell.map(formula):s.composite?s.composite.components.map(x=>x.label+' 卖出票'):[s.reviewFocus.title+'的退出检查','策略退出'];
  const execution=s.execution;
  if(execution?.stopLossPct)sell.push('收盘止损');
  if(execution?.takeProfitPct)sell.push('收盘止盈');
  if(execution?.trailingStopPct)sell.push('收盘回撤');
  if(execution?.maxHoldingSessions)sell.push('持有期限');
  const inputs={kind,execution,mechanical:rule,native:s.nativeParameters,executor:kind==='native'?nativeKey:s.executor,composite:s.composite,
    intraday:s.intraday,turnaround:annual,assessment:s.assessment};
  return {schema:1,kind,rule:ruleDigest(inputs,s.cadence),cadence:s.cadence,
    update:s.executor==='rotation'?'每日收盘重算，次日开盘撮合。行业缺数时仅复核个股风险。':morning?'收盘后滚动触板池，交易窗口按实际观测的分钟更新。':
      annual?'月末更新财务筛选，每日收盘复核价格。':'按策略周期更新筛选，账户变更后刷新持仓与委托。',
    research:{watch,source:s.executor==='rotation'?'申万一级行业、沪深300、两融、财务披露与模拟账本':morning?'交易日历、日线和已观测分钟':annual?'年报、行业估值和日线':'策略快照与模拟账本'},
    plans:{match:'all',signals:buy,scope:kind==='turnaround'?
      '三项估值和价格条件全部满足才列入。旧年报仅供跟踪，缺少新财报资格时标为买入受限。':
      '全部买入条件满足才列入计划。能否下单还要核对交易限制。'},
    sell:{match:'any',signals:sell,scope:'仅限仍持有的股票。出现退出、减仓信号或卖单。'},
    evidence:['来源和时点','入列原因','当前值','策略条件','判断','尚缺条件与限制','委托状态','会话引用'],
    limits:inputs};
}
export type SelectionPlan=ReturnType<typeof selectionPlan>;

export function planText(s:FundStrategy){
  const p=selectionPlan(s);
  if(!p.research.watch.trim()||!p.update.trim()||!p.research.source.trim()||!p.evidence.length||![...p.plans.signals,...p.sell.signals].every(v=>v.trim())||
     !p.plans.signals.length||!p.sell.signals.length)throw Error('缺少工作台调研、买卖信号或依据规则');
  return JSON.stringify(p,null,2)+'\n';
}
