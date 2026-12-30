import type {FundSignalCheck,WaveStock} from '../api/protocol.js';
import type {SelectionPlan} from './selection-plan.js';
import type {MorningReadings} from './morning.js';

export type Metric=number|null|undefined;
type Stage=FundSignalCheck['stage'];
type Operator='gt'|'gte'|'lt'|'lte'|'eq';
const ops={gt:'>',gte:'≥',lt:'<',lte:'≤',eq:'='};
export const finite=(x:Metric):x is number=>x!=null&&Number.isFinite(x);
export const show=(v:Metric,unit='')=>finite(v)?String(Number(v.toFixed(unit==='%'?3:4)))+unit:'待核';
export const percent=(x:Metric)=>finite(x)?100*x:undefined;
export const clock=(minute:number)=>String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
export function evidence(){
  const rows:FundSignalCheck[]=[];
  const test=(stage:Stage,label:string,actual:string,target:string,passed:boolean|null,why:string)=>{
    rows.push({stage,label,actual,target,passed,why});
  };
  function check(stage:Stage,label:string,value:Metric,op:Operator,target:Metric,why:string,unit=''){
    const valid=finite(value)&&finite(target);
    const passed=!valid?null:op==='gt'?value>target:op==='gte'?value>=target:op==='lt'?value<target:op==='lte'?value<=target:value===target;
    test(stage,label,show(value,unit),ops[op]+' '+show(target,unit),passed,why);
  }
  return {rows,test,check};
}
export type Grid=ReturnType<typeof evidence>;

export function recordedChecks(g:Grid,stock:WaveStock,exit:boolean,plan:SelectionPlan){
  const rule=plan.limits.mechanical,m=stock.evidence?.mechanicalMetrics;
  const composite=plan.kind==='composite',wave=plan.limits.executor==='zhushenglang';
  if(!composite&&rule&&plan.kind==='mechanical'&&m){
    const keys=exit?['sell'] as const:['observe','buy'] as const;
    for(const k of keys)for(const [i,r] of rule[k].entries()){
      const right=typeof r.right==='string'?m[r.right]:r.right;
      g.check(k==='sell'?'卖出':k==='buy'?'买入':'调研',k==='sell'?plan.sell.signals[i]!:k==='buy'?plan.plans.signals[i]!:'观察条件 '+(i+1)+' · '+r.left,
        m[r.left],r.op,finite(right)?right*(r.multiplier??1):null,
        k==='observe'?'决定是否进入观察池。':k==='buy'?'跟踪入场信号，仍要核对完整组合及调仓日。':'检查持仓是否已出现离场迹象。');
    }
    if(!exit)for(const c of stock.entryChecks??[])if(c.stage==='股票池'||c.label.startsWith('日历确认')){
      g.test('限制',c.label,c.passed==null?'待核':c.passed?'是':'否','是',c.passed,'资格与调仓约束不参与信号计数。');
    }
    return;
  }
  for(const c of (exit?stock.exitChecks:stock.entryChecks)??[]){
    const gate=/^(日历确认|处于月末或有新财报|复合规则调仓周期|子规则证据完整)/.test(c.label);
    if(composite&&!exit&&c.stage==='买入'&&!gate&&!c.label.includes('入场有效票')&&!c.label.includes('复合规则通过'))continue;
    if(composite&&exit)continue;
    const stage=gate?'限制':exit?'卖出':c.stage==='买入'&&(!composite||c.label.includes('入场有效票'))?'买入':
      c.stage==='观察'?'调研':'限制';
    if(wave&&c.threshold===0)continue;
    const actual=c.operator?show(c.actual):c.passed==null?'待核':c.passed?'是':'否';
    g.test(stage,c.label,actual,c.operator?ops[c.operator]+' '+show(c.threshold):'是',c.passed,
      stage==='限制'?'资格与调仓约束，单独满足不产生交易信号。':stage==='调研'?'用于筛选需要跟踪的企业。':
        stage==='买入'?'来自本次入场筛选，仍须满足完整买点。':'按原策略的退出组合复核。');
  }
  if(composite&&exit&&m)
    plan.limits.composite?.components.forEach((part,i)=>g.check('卖出',part.label+' 退出票',m['__exit_'+i],'eq',1,'单票出现即可跟踪，最终卖出遵循组合投票。'));
  if(!exit&&wave){
    const signals=stock.events.filter(e=>/^(启动|优先级[一二]确定)$/.test(e));
    g.test('买入','阶段事件',signals.join('、')||'未启动','启动或整理确认',signals.length>0,'只有策略确认的阶段事件才构成入场信号。');
    for(const label of plan.plans.signals)if(!g.rows.some(c=>c.stage==='买入'&&c.label===label))
      g.test('买入',label,'未留存','达到策略阈值',null,'本次筛选缺少已启用的入场检查。');
  }
}

type Data=NonNullable<WaveStock['evidence']>;
export function turnaroundChecks(g:Grid,e:Data,plan:SelectionPlan){
  const rule=plan.limits.turnaround!,m=e.mechanicalMetrics;
  g.check('调研','年报九项评分',e.fscore,'gte',plan.limits.native?.minimumScore,'经营、现金流和资产负债表需要同时改善。',' 分');
  if(e.previousFscore!=null||e.fscoreChecks){
    g.test('调研','此前陷入困境',(e.previousFscore!=null?'上期 '+e.previousFscore+' 分':'上期评分缺失')+
      (finite(e.priorRoa)?'，资产收益率 '+show(percent(e.priorRoa),'%'):''),
      '上期 ≤ '+rule.priorMax+' 分或上期资产收益率 ≤ 0',m?.turn===1?true:e.previousFscore!=null&&e.previousFscore<=rule.priorMax?true:null,
      '识别经营由弱转强的企业，避免把持续优秀误当成困境反转。');
    const components=[
      ['positiveRoa','资产收益率为正',finite(e.roa)?'本期资产收益率 '+show(percent(e.roa),'%')+'。':'核实是否恢复盈利。'],
      ['positiveCfo','经营现金流为正',finite(e.cfoTtm)?'本期经营现金流净额 '+show(e.cfoTtm/1e8,' 亿元')+'。':'检查经营活动是否带来现金净流入。'],
      ['roaImproved','资产收益率改善','比较连续两期的资产获利能力。'],
      ['cfoExceedsProfit','经营现金流超过利润',finite(e.profitTtm)?'本期利润 '+show(e.profitTtm/1e8,' 亿元')+'。':'比较现金流和利润，检验盈利质量。'],
      ['leverageReduced','长期负债占比下降','债务负担减轻有助于持续经营。'],
      ['liquidityImproved','流动比率上升','检查短期偿债能力是否增强。'],
      ['noEquityIssuance','没有增发股本','观察经营改善是否依赖新增股本。'],
      ['marginImproved','毛利率提高','检查主业的盈利能力是否改善。'],
      ['turnoverImproved','资产周转率上升','检查同样的资产是否能带来更多销售收入。'],
    ] as const;
    for(const [key,label,why] of components){
      const yes=e.fscoreChecks?.[key];
      g.test('调研',label,yes==null?'未留存':yes?'是':'否','是则计 1 分',yes??null,why+'按九项合计评分。');
    }
  }else g.test('调研','由弱转强','已进入年报改善名单','通过经营改善筛选',true,'旧观察档仅保留总分和估值分位，不能据此复原逐项年报数据。');
  if(finite(m?.sinceScreen))g.check('调研','财务筛选后涨跌',percent(m.sinceScreen),'lte',0,
    '用复权收盘价比较。筛选后未涨、距年内高点仍有折价、近 60 日偏弱，满足一项即可跟踪。','%');
  g.check('买入','市净率行业分位',percent(e.pbSectorPct),'lte',rule.pbPct,'市净率 '+show(m?.pb)+' 倍。行业从低到高排序，分位越低，相对估值越便宜。','%');
  g.check('买入','距一年高点回落',percent(m?.dd252),'gte',rule.discountPct,'检查企业改善后股价是否仍有折价。','%');
  g.check('买入','近 60 日涨跌幅',percent(m?.return60),'lte',rule.momentumPct,'避免经营改善已被前期上涨充分反映。','%');
  g.test('限制','新财报资格',m?.reviewOnly?'仅跟踪旧筛选':'本期筛选','有效的新年报信号',m?.reviewOnly?false:e.knownAt?true:null,
    '旧年报可以持续观察，价格变化不能重复触发同一份年报的买单。');
}

export function surpriseChecks(g:Grid,e:Data,age:Metric){
  const m=e.mechanicalMetrics??{},px=e.adjusted;
  const base=m.event_base??(finite(e.target)&&finite(m.room)?e.target/(1+Math.min(1.5,m.room)):null);
  const profit=finite(m.profit)?'事件对应的推算盈利 '+show(m.profit/1e8,' 亿元')+'。':'';
  g.check('调研','滚动盈利同比改善',percent(m.growth),'gte',50,'按月末市值与滚动市盈率推算。'+profit+
    (finite(m.prior_profit)?'去年同期参照值 '+show(m.prior_profit/1e8,' 亿元')+'。':''),'%');
  g.check('调研','较半年前盈利改善',percent(m.half_growth),'gte',10,'核对近期改善是否持续。'+
    (finite(m.half_profit)?'半年前参照值 '+show(m.half_profit/1e8,' 亿元')+'。':''),'%');
  g.check('调研','事件日估值修复空间',percent(m.room),'gte',50,'以历史市盈率中位数和 65 倍的较低者为参照。','%');
  g.check('调研','事件日前 20 日涨幅',percent(m.initial20),'lte',2,'筛掉公布业绩前已明显上涨的股票。','%');
  g.check('买入','站上 20 日均线',px,'gt',m.current20??m.avg,'检查股价是否重新走强。',' 元');
  g.check('买入','高于昨收',px,'gt',m.prior_close??m.prev,'确认今天仍有向上的价格动量。',' 元');
  g.check('买入','突破前五日收盘高点',px,'gte',m.previous5,'检查是否突破近期成交区间。',' 元');
  g.check('买入','十日跑赢或持平沪深300',percent(m.relative10),'gte',0,'用个股十日涨幅减去指数同期涨幅，排除单纯随大盘反弹。',' 个百分点');
  g.check('限制','估值仍有空间',px,'lt',e.target,'与初始估值目标比较，使用相同复权口径。',' 元');
  const retry=finite(m.trigger_age)&&m.trigger_age>0&&m.trigger_age<=10&&m.trigger_paused===1;
  g.check('限制','相对事件日涨幅',finite(px)&&base?100*(px/base-1):null,'lte',retry?10:8,'避免估值修复后再追高。受阻后重试上限为 10%。','%');
  g.test('限制','信号时效',finite(age)?'第 '+age+' 个交易日':'待核','第 1 至 40 日首次突破或受阻后 10 日内重试',
    retry||!finite(age)?retry||null:age>0&&age<=40,'首个突破时点和允许的重试由原策略核验。');
  if(finite(m.trigger_age))g.test('限制','首次突破',m.trigger_age<0?'尚未出现':m.trigger_age===0?'今天':m.trigger_age+' 个交易日前',
    '首次突破或允许重试',m.trigger_age<=0||retry,'已经使用的财报事件不能反复买入。');
  if(finite(age)&&age>15)g.test('限制','第 15 日后的趋势确认',show(px,' 元'),'高于昨收和 20 日均线',
    finite(px)&&finite(m.avg)&&finite(m.prev)?px>Math.max(m.avg,m.prev):null,'事件发生较久时须重新确认价格动量。');
  const gate=m.regime===0?'市场恐慌':m.regime===1?'市场防御':m.regime===3?'强势':'常规';
  g.test('限制','市场环境',m.w17_ready===1?gate+(m.cold?'、长期偏冷':''):'待核','常规或强势且未长期偏冷',
    m.w17_ready===1&&finite(m.regime)?m.regime>=2&&!m.cold:null,'大盘偏弱时继续观察，暂停新开仓。');
  return retry||finite(age)&&age>0&&age<=40&&!(finite(m.trigger_age)&&m.trigger_age>0);
}

export function morningChecks(g:Grid,plan:SelectionPlan,code:string,e:Data,minute?:MorningReadings){
  const r=plan.limits.intraday;
  if(r?.version!=='morning-v1')return;
  const v=minute?.stocks.get(code);
  g.check('调研','窗口内触板天数',e.mechanicalMetrics?.touchCount,'gte',1,'最近 '+r.limitDays+' 个已收盘交易日，盘中打开涨停也计入。',' 天');
  g.test('限制','选股时段',minute?clock(minute.minute):'无当期分钟','交易日 '+clock(r.start)+' 至 '+clock(r.last),
    minute?minute.minute>=r.start&&minute.minute<=r.last:null,'只有真实观测到的分钟才能确认买点。');
  g.check('限制','昨日封板股高开占比',minute?.hot,'gte',r.openingBreadth,'衡量昨天强势股的延续程度。','%');
  g.check('限制','开盘涨幅',v?.gap,'lte',r.gapMax,'不追开盘已经大幅跳高的股票。','%');
  g.test('限制','总市值',show(v?.cap,' 亿元'),r.capMin+' 至 '+r.capMax+' 亿元',finite(v?.cap)?v.cap>=r.capMin&&v.cap<=r.capMax:null,'限定策略验证过的市值范围。');
  g.check('买入','当日涨幅',v?.gain,'gt',r.gainAbove,'用当前价格和昨收比较，寻找再次走强的股票。','%');
  g.check('买入','强于或持平沪深300',v?.gain,'gte',v?.index,'比较同一分钟涨幅。','%');
  g.check('限制','沪深300涨幅',v?.index,'gte',r.indexMin,'大盘跌幅过大时不入场。','%');
  g.check('买入','累计量占年均量',v?.volume,'gte',r.volumePct,'核实当日成交是否活跃。','%');
  g.check('买入','量比',v?.ratio,'gte',r.minRatio,'核对当前成交节奏。');
  g.test('买入','创高后回踩',show(v?.pull,'%'),'大于 0 且 ≤ '+r.pullPct+'%',finite(v?.pull)?v.pull>0&&v.pull<=r.pullPct:null,'回踩太深说明买盘承接不足。');
  g.test('买入','分时均价支撑',show(v?.dev,'%'),'创高后未破均价且偏离 ≤ '+r.devPct+'%',finite(v?.dev)?!!v.support&&v.dev<=r.devPct:null,'分时均价 '+show(v?.vwap,' 元')+'。观察回落时能否守住平均成交成本。');
  g.check('限制','仍可交易',v?.price,'lt',v?.up,'涨停价只用于核对交易限制，触板不代表已成交。',' 元');
  g.check('买入','封板综合评分',v?.seal,'gte',r.minScore,'通过量价和行业筛选后才会计算评分。');
}
