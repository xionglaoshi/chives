export const advisorSchedule = 'advisor-hourly-v1';

/** Research questions for the hourly advisor. The reviewer requires evidence of the trigger. */
export const advisorTopics = [
  ['opportunity', '策略新入选', '最新策略快照出现新入选，核查筛选依据与不满足条件的对照。'],
  ['opportunity', '独立策略交集', '至少两个版本明确且独立的策略最近同时入选同一证券，核查共同驱动。'],
  ['opportunity', '估值变化', '估值变动且最近基本面可比，检查是否由价格、盈利预测或口径变化引起。'],
  ['opportunity', '经营改善', '披露财报、订单或经营数据后发现较前期改善，核查可持续性。'],
  ['opportunity', '行业景气', '行业数据、广度或成交结构发生相互支持的新变化，核查传导。'],
  ['opportunity', '关注条件变化', '用户关注证券首次满足此前明确的研究条件，核对当时条件。'],
  ['risk', '重要技术信号', '持仓或自选出现已核实的新技术信号，补充盯盘原消息没有的风险判断。'],
  ['risk', '经营恶化', '新财报出现现金流或盈利质量恶化等变化，核查影响。'],
  ['risk', '负面公告', '披露减持、监管、诉讼或其他重大公告，核对实际影响。'],
  ['risk', '敞口集中', '可用持仓和行业数据表明集中度变化或超过用户已确认的边界。'],
  ['risk', '原判断失效', '用户已有投资判断的失效条件出现，引用原判断和新证据。'],
  ['risk', '临近事件', '已公告的财报、解禁、股东会或分红日期临近，核对可验证事项。'],
  ['event', '重大政策', '新公布政策且能指出与行业或持仓的传导关系，引用原文。'],
  ['event', '行业监管', '新公布监管或产业规定改变经营约束，核对适用对象和生效时间。'],
  ['event', '市场突发', '国内外重要事件有可靠来源，核对市场或公司影响路径。'],
  ['event', '宏观变动', '利率、汇率或商品价格变动超出近期波动范围，核对跨市场联系。'],
  ['review', '投资行为复盘', '已登记实际行为与用户已确认偏好出现可核实的差异。'],
  ['review', '模拟基金变化', '可比较的策略账本出现重要业绩或回撤变化，结合交易解释。'],
  ['review', '到期研究验证', '历史研究到了验证点，检查当时的事实、条件及当前结果。'],
  ['review', '待补研究依据', '未完成事项出现新证据或新的可执行验证办法。'],
] as const;

export const advisorHours=[10,11,13,14];
export function advisorHour(at: Date,tradingDay?:(day:string)=>boolean): number | undefined {
  const local=new Date(+at+8*3600_000),hour=local.getUTCHours();
  const open=tradingDay?tradingDay(local.toISOString().slice(0,10)):![0,6].includes(local.getUTCDay());
  return open&&advisorHours.includes(hour)&&(hour!==11||local.getUTCMinutes()<30)?hour:undefined;
}

export const advisorFocus = [
  '隔夜市场与政策','开盘与行业机会','持仓及自选风险','上午市场和资金',
  '待验证机会','个股与行业新变化','收盘风险','基金经理策略与账本',
  '公告和政策研究','组合与过去判断复盘',
] as const;
