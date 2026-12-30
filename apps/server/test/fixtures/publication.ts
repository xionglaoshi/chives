export const profileText='我擅长从年报中寻找经营改善、股价还在低位的企业，赚估值回升带来的价差。我会调研盈利和现金流同步改善的公司，等月末评分达到要求后再买入，持有期间留意融资压力，条件失效或风险超过预算时就卖出。';
export function articleFixture(primary='P1',compare=['P1','P2']){
 return {
  logic:'企业的经营现金流可能早于市场信心好转。把同行定价和盈利恢复放在一起观察，可以判断目前价格是否仍然包含此前的悲观预期，以及这种折价能否持续收窄。',
  flow:['研究财务改善','核实估值','月末确认','风险退出'],
  screen:[{condition:'年报数据完整',why:'缺少现金流时很难判断利润的质量。'}],
  plan:'看年报评分和现金流是否同时改善，再将同行估值偏低的股票放入计划。',
  buy:'在月末收盘确认信号，按评分排序，下一交易日以有效盘口尝试买入，避免将当日收盘价作为成交价。',
  allocation:'每个标的预算为净值的十分之一，给判断失误留下余地，组合最多持有五只。',
  hold:'财务改善没有中断时继续持有，经营状况转弱时先降低风险，等待下一次合适的机会。',
  sell:'若发现持续亏损或现金流恶化，则在下个可交易时点按计划退出全部持仓。流动性紧张可能使卖单无法完成，次日还要再次检查。',
  history:primary+' 是本次定稿。研究时先比较了不同的风险限制，再对入场条件进行复核。当前窗口只观察到有限的价格序列，不能认定长期收益已经得到验证。',
  sensitivity:'本次比较不足以将结果的变化归因给某一个参数，仍要观察市场环境与交易成本的影响。',
  risks:'历史样本中的几只股票可能主导全期结果，未来遇到不同的行情时，原有参数可能失效。',
  compare,references:['value','tests'],
 };
}
export function publicationReply(q:string){
 if(q.startsWith('撰写策略详解')){
   const id=q.match(/"primary":"([^"]+)"/)?.[1]??'P1';
   const candidates=[...q.matchAll(/"id":"([^"]+)","累计收益百分数"/g)].map(m=>m[1]!);
   return JSON.stringify(articleFixture(id,candidates.slice(0,4)));
 }
 if(q.startsWith('提炼 Bot 简介'))return profileText;
 if(q.startsWith('独立审校策略文案'))return '{"approved":true,"issues":[]}';
 return;
}
