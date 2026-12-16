import type {StrategyBoardStage} from '@chives/server/protocol';

type StrategyStages = readonly [string, string, string, string, string];
const strategyStages:Record<string,StrategyStages>={
  turtle:['接近通道上沿','通道突破复核','收盘突破','通道与保护线','接近前 55 日高点，等待收盘越过上沿。'],
  squeeze:['带宽收缩','收缩形态复核','放量上轨突破','布林带与量比','连续三个检查日处于低带宽区，等待放量越过上轨。'],
  pullback:['回踩趋势线','回踩后续复核','缩量收复','回踩位置与量比','趋势仍向上，价格已触及二十日均线。'],
  bollinger:['跌出下轨','下轨偏离复核','收回布林带','保护位与中轨','收盘偏离下轨，等待下一日回到带内。'],
  spring:['试破支撑','支撑形态复核','收复原支撑','信号低点与通道','日内探破前二十日低点，等待收盘和阳线确认。'],
  gap:['向上跳空','跳空缺口复核','放量守住缺口','缺口与量比','开盘跳过昨日最高价，等待全天未补缺。'],
  nr7:['七日窄幅','窄幅后续复核','放量离开窄幅','窄幅边界与量比','昨日振幅为前七日最低，等待收盘越过其高点。'],
  momentum:['进入强势前列','相对强弱复核','月末动量入选','动量分位与均线','剔除最近二十日后，历史涨幅仍居市场前列。'],
  lowvol:['落入低波区','低波趋势复核','月末低波入选','波动分位与均线','六十日波动率位于市场较低一端。'],
  reversal:['进入超跌池','超跌后续复核','反弹突破昨高','弱势分位与反弹线','此前五日收益在市场最弱的一端，等待收盘越过昨高。'],
  ma:['收盘重回均线','站线后续核查','确认放量启动','上行均线与量比','价格从各自二十日均线下方重新穿回上方。'],
  volume:['出现异常放量','放量后续复核','确认强势收盘','量比与信号区间','成交量至少为此前二十日均量的三倍。'],
  dividend:['分红初筛','分红资格复核','月末股息入选','股息与现金覆盖','至少五个完整年度分红，且历史股息率通过观察线。'],
  quality:['盈利质量达标','质量条件复核','质量及估值入选','盈利、现金与估值','近五年盈利和净资产收益率先通过质量初筛。'],
  fscore:['初见财务修复','改善证据复核','新报告高分入选','财务评分与市净率','在同行低市净率区内寻找财务评分改善的企业。'],
  earnings:['盈利出现惊喜','盈利证据复核','当批公告入选','盈利惊喜与公告批次','标准化盈利变化达到观察线，等待核验本期及同批名次。'],
  sector:['行业开始领先','行业强度复核','周末强势入选','行业广度与个股名次','行业综合强度进入前列，再找组内领先股票。'],
  cashflow:['现金流初筛','现金流资格复核','现金流收益率入选','现金流收益率与转化','三年自由现金流均为正，本期收益率达到观察线。'],
  value:['双估值偏低','双估值复核','确认低估企稳','五年估值与利润','近期经营底线合格，市盈率与市净率同时处在历史低位。'],
};
export function workbenchStageLabels(id:string){
  if(id==='zhushenglang'){
    const cards:{id:StrategyBoardStage;label:string;description:string}[]=[
      {id:'watch',label:'今日关注',description:'当日策略精选名单。'},
      {id:'tracking',label:'蓄势待发',description:'首板后仍在整理，尚未确认启动。'},
      {id:'qualified',label:'突破启动',description:'出现启动、二板或优先级确认，含仍在确认阶段的股票。'},
      {id:'holding',label:'主升浪中',description:'当前在主升浪池中，按趋势排名显示。'},
      {id:'risk',label:'风险变化',description:'出现跌破、移出、破位、收复或修复事件。'},
      {id:'planned',label:'买入候选',description:'符合策略买入条件，实际计划以模拟账户的持仓与预算为准。'},
      {id:'exited',label:'策略退出',description:'触发策略退出，实际卖出计划以模拟账户的持仓为准。'},
    ];
    return {cards,metric:'池内评分'};
  }
  const [watch,tracking,qualified,metric,description]=strategyStages[id]??
    ['规则初筛','持续满足初筛','满足入场规则','规则证据','达到此策略的观察条件。'];
  const cards:{id:StrategyBoardStage;label:string;description:string}[]=[
    {id:'watch',label:watch,description},
    {id:'tracking',label:tracking,description:'上一交易日进入观察或候选。今日仍需复核，暂未进入候选或触发退出。'},
    {id:'qualified',label:qualified,description:'已经满足策略买入条件，等待账户决定是否分配资金。'},
    {id:'planned',label:'买入待执行',description:'模拟账本已生成买入计划，待撮合。'},
    {id:'holding',label:'账本持仓',description:'模拟账户实际持有，区分本日买入与原有持仓。'},
    {id:'risk',label:'退出信号',description:'已跟踪或持有的股票触发退出条件，或已有卖出计划。'},
    {id:'exited',label:'已卖出',description:'对应账本日已模拟卖出且无剩余持仓。'},
  ];
  return {cards,metric};
}
