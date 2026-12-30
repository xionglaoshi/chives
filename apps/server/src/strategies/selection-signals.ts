import {DatabaseSync} from 'node:sqlite';
import type {FundSignalCheck,FundSignalProof,WaveStock} from '../api/protocol.js';
import type {FundStrategy} from './catalog.js';
import type {FundDay,Position,WaveFund} from './fund.js';
import type {FollowUp,Earnings} from './fund-local-study.js';
import {controls,universeIssue} from './fund-limits.js';
import {selectionPlan,type SelectionPlan} from './selection-plan.js';
import {clock,evidence,finite,show,percent,morningChecks,turnaroundChecks,surpriseChecks,recordedChecks,type Grid} from './signal-evidence.js';

type Order=FundDay['pending'][number];
type Facts=ReturnType<WaveFund['workbenchContext']>;
export type PreviousReading={date:string;minute:number;hot?:number;values:Record<string,number>};
export type HistoryBars=Record<string,Bar[]>;
export type Projection={research:Row[];plans:Row[];sell:Row[];holding:Row[];planInfo:string};
export type SignalSource=Facts&{
  prepared?:string;scan?:string;projected?:Projection;previous?:Record<string,PreviousReading>;
  history?:HistoryBars;collectHistory?:boolean;
  earnings?:Earnings|undefined;spec:FundStrategy;daily:string;calendar:readonly string[];now:Date;version:string|undefined;running:boolean};
type Candidate={code:string;name:string;qualified:boolean;detail:WaveStock};
type Row={name:string;code:string;category:string;date:string;price?:number|null;signal?:string;reason?:string;
  proof:FundSignalProof;volumeRatio?:number|null;budget?:number;shares?:number};
type Data=NonNullable<WaveStock['evidence']>;
type Bar={date:string;px:number;hi:number};
const ratio=(v:number,base:number)=>base>0?100*(v/base-1):null;
function tradingAge(days:readonly string[],first:string,last:string){
  const start=days.indexOf(first),end=days.indexOf(last);
  return start>=0&&end>=start?end-start:undefined;
}
function stamp(v:number){
  const t=String(v);
  return t.slice(0,4)+'-'+t.slice(4,6)+'-'+t.slice(6);
}
function orderInfo(o?:Order){
  if(!o)return '尚未下单';
  return (o.side==='买入'?'买单':'卖单')+'待执行'+(o.budget?'，预算 '+show(o.budget,' 元'):o.reduce?'，减持 '+o.reduce+' 股':'')+'。'+o.reason;
}
function labelMissing(rows:FundSignalCheck[],state?:string){
  for(const c of rows){
    if(c.passed!==null)continue;
    c.status=c.stage==='调研'?'资料缺失':state??(c.actual==='未留存'?'未留存':'缺少数据');
    c.actual=c.actual.replaceAll('待核','—');
    c.target=c.label==='强于或持平沪深300'&&c.target.includes('待核')?'≥ 同分钟指数涨幅':
      c.label==='仍可交易'&&c.target.includes('待核')?'低于当日涨停价':c.target.replaceAll('待核','—');
    c.why=c.why.replaceAll('待核','暂无读数');
  }
}

function morningState(ctx:SignalSource,now:string,inside:boolean,observed:boolean,v?:Record<string,number>){
  const rule=ctx.spec.intraday!;
  const date=now.slice(0,10),time=now.slice(11),start=clock(rule.start),last=clock(rule.last);
  if(!inside)return '仅观察';
  if(!ctx.running)return '账户未运行';
  if(!ctx.calendar.includes(date))return date>(ctx.calendar.at(-1)??'')?'日历未覆盖':'休市';
  if(time<start)return '未到时段';
  if(time>last)return '时段已过';
  if(!observed&&ctx.minute?.date===date&&ctx.minute.minute>=rule.start&&clock(ctx.minute.minute)<time)return '信号过期';
  if(!v)return '行情缺失';
  if(v.quote)return v.prefilter===0?'未过初筛':'分钟缺失';
  return '已核验';
}

function priorCheck(plan:SelectionPlan,code:string,item:PreviousReading){
  const prior=evidence();
  morningChecks(prior,plan,code,{}, {...item,stocks:new Map([[code,item.values]])});
  const checks=prior.rows.filter(c=>c.stage!=='调研'&&c.passed!==null);
  const buys=checks.filter(c=>c.stage==='买入');
  const summary=(item.values.quote?'报价初筛':'分钟实测')+'，可核 '+buys.length+' 项，满足 '+buys.filter(c=>c.passed).length+' 项';
  return {at:item.date+' '+clock(item.minute),summary,checks};
}

function proof(grid:Grid,ctx:SignalSource,asOf:string,source:string,reason:string,side:'买入'|'卖出',confirmed:boolean,order?:Order):FundSignalProof{
  const checks=grid.rows;
  if(!ctx.running)grid.test('限制','模拟账户','未运行','运行中',false,'恢复运行后才会处理后续信号。');
  const signals=checks.filter(c=>c.stage===side),hits=signals.filter(c=>c.passed).length;
  const blocked=checks.filter(c=>c.stage==='限制'&&c.passed===false).map(c=>c.label);
  const missing=signals.filter(c=>c.passed===null).map(c=>c.label);
  const waiting=signals.filter(c=>c.passed===false).map(c=>c.label);
  const morning=ctx.spec.intraday,scan=side==='买入'&&morning?.version==='morning-v1'&&!hits&&missing.length===signals.length;
  const next=order?'等待模拟撮合，成交数量以调仓记录为准。':[
    blocked.length?(side==='买入'?'未通过':'部分路径未通过')+blocked.join('、')+'。':'',
    blocked.includes('新财报资格')?'等下一份年报重新筛选，同一份年报不会重复触发买单。':
    scan?(blocked.includes('策略范围')?'仅跟踪触板情况，策略不在该范围内买入。':'等交易日 '+clock(morning.start)+' 至 '+clock(morning.last)+' 的实际分钟行情，再核对买点。'):
    confirmed?'策略已确认'+(side==='买入'?'买点，仍须核对预算和名额。':'退出信号，执行以账户委托为准。'):
      side==='卖出'?(hits?'已出现'+signals.filter(c=>c.passed).map(c=>c.label).join('、')+'。':'')+'各退出路径分别判断，减仓或清仓以完整条件为准。':
      waiting.length?'还在等待'+waiting.join('、')+'。':'需由策略完成全部入场检查。',
    blocked.includes('信号时效')?'等待新的财报事件或符合规则的重试机会。':'',
    blocked.includes('市场环境')?'市场恢复至常规或强势且解除长期偏冷后复核。':'',
    !scan&&!confirmed&&missing.length?'尚缺'+missing.join('、')+'的有效读数。':'',
  ].join('');
  labelMissing(checks);
  return {checks,asOf,source,reason,next,hits,total:signals.length,order:orderInfo(order),version:ctx.version??ctx.spec.title};
}

function positionChecks(g:Grid,p:Position,ctx:SignalSource,plan:SelectionPlan,asOf:string,stock:WaveStock|undefined,bars:Bar[]){
  const closed=ctx.days.at(-1),day=ctx.live??closed;
  const age=tradingAge(ctx.calendar,p.bought,asOf),rule=plan.limits,policy=rule.execution,minute=rule.intraday;
  const priced=p.close>0&&!day?.gaps.some(v=>v.includes(p.code.slice(0,6)));
  const gain=priced?ratio(p.close*p.shares,p.cost):null;
  const weight=priced&&day?.equity?100*p.shares*p.close/day.equity:undefined;
  const close=closed?.positions.find(v=>v.code===p.code&&v.bought===p.bought);
  const settled=close&&close.close>0&&!closed?.gaps.some(v=>v.includes(p.code.slice(0,6)))?close:undefined;
  const ret=settled?ratio(settled.close*settled.shares,settled.cost):null;
  const px=settled&&settled.factor>0?settled.close*settled.factor:undefined;
  const days=finite(age)?age+1:undefined;
  g.test('调研','持仓成本',show(p.cost/p.shares,' 元/股'),show(p.shares,' 股'),true,'总成本 '+show(p.cost,' 元')+'，按当前估值浮动 '+show(gain,'%')+'。');
  if(minute?.version==='morning-v1'){
    const h=ctx.prior?.positions[p.code];
    const due=h?.sealed===true?minute.sealedBy:h?.sealed===false?minute.otherBy:null;
    const time=ctx.minute?.minute;
    const active=!!ctx.live&&p.bought<ctx.live.date;
    const quote=ctx.minute?.held;
    const r=active&&time&&priced&&quote?.code===p.code?quote.gain:null;
    g.test('限制','可卖日期',p.bought+' 买入','下个交易日起',active,'当日买入不能卖出。当日未卖完的部分顺延。');
    const canTrim=quote&&!quote.trimmed&&quote.initial>=200;
    g.check('卖出','浮盈减半',canTrim?r:null,'gte',minute.trimGain,'至少两手才按整手减半，已减过的余仓不重复减半。','%');
    if(quote&&!canTrim)g.test('限制','减半资格',quote.trimmed?'本次已减半':'不足两手','至少两手且未减过',false,'只限制浮盈减半，清仓条件仍有效。');
    g.check('卖出','弱势预警',r,'lte',-minute.softLoss,'开盘后同时低于开盘价和分时均价才清仓。','%');
    g.test('限制','弱势清仓确认',quote?show(quote.price,' 元'):'待核',
      quote?'低于开盘 '+show(quote.open,' 元')+' 和均价 '+show(quote.mean,' 元'):'低于开盘价和分时均价',
      quote?quote.price<quote.open&&quote.price<quote.mean:null,'只有弱势预警触发且价格同时低于两条线时才执行。');
    if(active&&h?.delayed)g.test('卖出','延迟余仓','前次未卖完','有延迟余仓',true,'遇到可成交行情继续申请卖出。');
    g.check('卖出','硬止损',r,'lte',-minute.hardLoss,'达到止损线即申请卖出全部余仓。','%');
    g.test('卖出','到时退出',time?clock(time):'待下一交易时段',due?clock(due):'封板 '+clock(minute.sealedBy)+'，未封板 '+clock(minute.otherBy),
      active&&time&&due?time>=due:null,'按上一日是否封板选择截止时间，委托后的下一分钟尝试成交。');
    return;
  }
  if(stock&&plan.kind!=='surprise'&&!rule.turnaround)recordedChecks(g,stock,true,plan);
  const limit=policy?.maxHoldingSessions??rule.mechanical?.maxHoldingSessions??rule.composite?.maxHoldingSessions;
  if(limit)g.check('卖出','持有期限',days,'gte',limit,'从买入交易日起计。',' 日');
  if(policy?.stopLossPct)g.check('卖出','收盘止损',ret,'lte',-policy.stopLossPct,'使用结算市值与持仓总成本比较。','%');
  if(policy?.takeProfitPct)g.check('卖出','收盘止盈',ret,'gte',policy.takeProfitPct,'达到策略指定的收益线。','%');
  if(policy?.trailingStopPct)g.check('卖出','收盘高点回撤',finite(ret)&&settled?.peakReturn?100-(100+ret)/settled.peakReturn:null,
    'gte',policy.trailingStopPct,'相对持有期最高收益倍数。','%');
  const state=settled?.protection,entry=state?.entry,target=state?.reference??p.entry?.target;
  if(rule.turnaround){
    const t=rule.turnaround;
    const high=bars.filter(b=>b.date>=p.bought&&b.date>=(ctx.calendar[ctx.calendar.indexOf(asOf)-19]??''));
    const top=high.length&&high[0]?.date===asOf?Math.max(...high.map(v=>v.date===p.bought?v.px:v.hi)):null;
    const draw=top&&px?100*(1-px/top):null;
    const mean=bars.length>=120&&bars[0]?.date===asOf?bars.slice(0,120).reduce((n,b)=>n+b.px,0)/120:null;
    g.check('卖出','估值兑现',px,'gte',target?target*t.multiple:null,'复权收盘价达到初始比较价的 '+t.multiple+' 倍。',' 元');
    g.test('限制','利润保护',state?.armed?'已启动':'未启动','曾盈利 '+t.armPct+'%',state?.armed??null,'启动后才按持有期内最近 20 个交易日的高点判断回撤。');
    g.check('卖出','高点回落',state?.armed?draw:null,'gte',state?.tight?t.protectedPct:t.pullPct,'达到比较价后收紧保护线。','%');
    const loss=px&&entry?ratio(px,entry):null;
    const excess=finite(loss)&&closed?.benchmark&&state?.priorIndex?loss-100*(closed.benchmark/state.priorIndex-1):null;
    g.check('卖出','长期亏损',loss,'lte',-t.lossPct,'持有满 '+t.weakDays+' 日，且跑输指数并跌破 120 日线才退出。','%');
    g.check('卖出','落后沪深300',excess,'lte',-t.lagPct,'与长期亏损和均线条件一起判断。',' 个百分点');
    g.check('卖出','跌破 120 日线',px,'lt',mean,'以复权收盘价判断长期趋势。',' 元');
    g.test('限制','长期退出期限',show(days,' 日'),'≥ '+t.weakDays+' 日',finite(days)?days>=t.weakDays:null,'仅适用于长期落后退出。');
    g.check('卖出','仓位预警',weight,'gt',28,'开盘按真实报价复核，超限时减至约 24%。','%');
    g.check('卖出','市场防御',closed?.defense,'gte',1,'一级减弱势仓位，二级目标减半，已达目标不重复减持。');
  }else if(plan.kind==='surprise'){
    const m=stock?.evidence?.mechanicalMetrics;
    g.check('卖出','成本止损',px,'lte',entry?entry*.88:null,'用买入成交价及当时复权因子确定，跌幅达到 12% 时清仓。',' 元');
    g.check('卖出','估值修复',px,'gte',target,'通常减至初始数量的 75%，强市允许延迟兑现。',' 元');
    g.check('卖出','估值上沿',px,'gte',target?target*1.25:null,'非强势环境下进一步减至初始数量的 40%。',' 元');
    g.check('卖出','仓位集中',weight,'gt',29,'结算时复核，超过上限减至约 23.5%。','%');
    const regime=m?.regime;
    g.test('卖出','大盘转弱',finite(regime)?['恐慌','防御','常规','强势'][regime]??'待核':'待核','防御或恐慌',finite(regime)?regime<2:null,
      '防御时压缩敞口，跌破 60 日线且低于成本则清仓。恐慌或负面预告也可触发退出。');
    g.test('限制','估值兑现时机',regime===3?'强市，第 '+show(age)+' 日':finite(regime)?'非强市':'待核','非强市，或持有满 180 日',
      finite(regime)?regime!==3||(finite(age)&&age>=180):null,'强市未满 180 日暂缓兑现，估值上沿的减持只在非强市执行。');
    g.check('限制','利润保护确认',px,'lt',m?.avg,'回吐达到阈值后，跌破 20 日均线才减仓。',' 元');
    const peak=Math.max(0,...ctx.days.slice(-190).filter(d=>d.date>=p.bought).map(d=>{
      const pos=d.positions.find(v=>v.code===p.code);return pos?pos.close*pos.factor:0;
    }));
    g.check('卖出','利润回吐',peak&&px&&entry&&peak>=entry*1.2?100*(1-px/peak):null,'gte',
      finite(m?.regime)?15*(m.regime===3?1.35:m.regime<2?.8:1):null,'曾盈利 20% 后启动，同时跌破均价才执行保护。','%');
  }
}

export function projectSelection(ctx:SignalSource,entries:Candidate[],board:WaveStock[],watch:FollowUp[],orders:Order[],positions:Position[]){
  const spec=ctx.spec,plan=selectionPlan(spec),closed=ctx.days.at(-1),date=closed?.date??'';
  const current=ctx.live??closed;
  const byCode=new Map(entries.map(v=>[v.code,v]));
  const seen=new Map(watch.map(v=>[v.code,v]));
  const buys=new Map(orders.filter(v=>v.side==='买入').map(v=>[v.code,v]));
  const holds=new Map(positions.filter(v=>v.shares>0).map(v=>[v.code,v]));
  const sells=new Map(orders.filter(v=>v.side==='卖出'&&holds.has(v.code)).map(v=>[v.code,v]));
  const research:Row[]=[],plans:Row[]=[],sell:Row[]=[],holding:Row[]=[];
  const now=new Date(+ctx.now+28800000).toISOString().slice(0,16);
  const moment=ctx.minute;
  const elapsed=moment?Number(now.slice(11,13))*60+Number(now.slice(14))-moment.minute:Infinity;
  const valid=moment&&ctx.live?.date===moment.date&&now.startsWith(moment.date)&&elapsed>=0&&elapsed<=1;
  const minute=valid?moment:undefined;
  const rule=spec.intraday;
  const buying=rule?.version==='morning-v1'&&minute&&minute.minute>=rule.start&&minute.minute<=rule.last&&
    now.slice(11)<=clock(rule.last)&&ctx.calendar.includes(minute.date)?minute:undefined;
  const nextDate=ctx.calendar.includes(date)?ctx.calendar[ctx.calendar.indexOf(date)+1]:undefined;
  const blocked=controls(spec.execution,ctx.calendar,nextDate,ctx.days)?.blocked??[];
  const calendar=ctx.calendar;
  const codes=new Set([...(plan.kind==='morning'&&watch.length?[]:byCode.keys()),...seen.keys(),...buys.keys()]);
  const quotes=new Map(board.map(s=>[s.code,s]));
  let db:DatabaseSync|undefined,read:ReturnType<DatabaseSync['prepare']>|undefined;
  function series(code:string,count:number):Bar[]{
    const key=code+'/'+count;
    if(ctx.history&&(!ctx.collectHistory||ctx.history[key]))return ctx.history[key]??[];
    try{
      db??=new DatabaseSync(ctx.daily,{readOnly:true});
      read??=db.prepare('SELECT date,close*adj_factor px,high*adj_factor hi FROM bars WHERE code=? AND date<=? AND volume>0 ORDER BY date DESC LIMIT ?');
      const rows=read.all(code,date,count) as Bar[];
      if(ctx.history)ctx.history[key]=rows;
      return rows;
    }catch{return [];}
  }
  try{
    for(const code of codes){
      const o=buys.get(code),c=byCode.get(code),w=seen.get(code),s=c?.detail;
      const isMorning=plan.kind==='morning';
      const useWatch=!!w&&(isMorning||!s||s.evidence?.mechanicalMetrics?.reviewOnly===1);
      const e:Data=(useWatch?w.evidence:s?.evidence)??o?.evidence??{};
      const m=e.mechanicalMetrics??{};
      const name=w?.name??s?.name??o?.name??code;
      const grid=evidence();
      let reason=w?.reason||s?.reason||plan.research.watch,category=w?.category??'观察中';
      let possible=true,source=plan.research.source,asOf=date;
      let state:string|undefined;
      const confirmed=!!c?.qualified&&!m.reviewOnly&&(!isMorning||!!buying&&!!s?.evidence?.knownAt?.startsWith(buying.date));
      if(holds.has(code)&&!o&&!isMorning)continue;
      if(isMorning){
        const reading=buying?.stocks.get(code);
        const inside=w?.category==='主板观察';
        possible=inside&&!!reading;
        state=morningState(ctx,now,inside,!!buying,reading);
        if(!w)state='触板资料缺失';
        else if(inside&&m.referenceReady===0&&!reading)state='初筛资料不全';
        source=reading?(reading.quote?'日线与盘中报价，分钟待确认':'日线与实际观测分钟'):'沪深日线与当日证券状态';
        asOf=reading&&buying?buying.date+' '+clock(buying.minute):m.closeDay?stamp(m.closeDay):w?.date??date;
        grid.test('调研','最近触板',w?.date??'—',show(m.limitPrice,' 元'),w?true:null,w?'按当日证券状态和最高价核实。':'缺少日线触板依据。');
        grid.test('限制','策略范围',w?.category??'待核','允许交易的主板股',inside,'板块、风险警示与允许名单按当前策略核对。');
        if(w){
          grid.test('调研','最近收盘价',show(m.latestClose,' 元'),m.closeDay?stamp(m.closeDay):'最近交易日',
            finite(m.latestClose)?true:null,'与触板日价格分列，盘中按实时报价判断。');
          if(inside){
            grid.test('调研','近五日均量',show(m.avg5,' 万股'),'已收盘交易日',finite(m.avg5)?true:null,'计算盘中量比的历史基数。');
            grid.test('调研','近一年日均量',show(m.avgYear,' 万股'),'截至最近收盘',finite(m.avgYear)?true:null,'用于比较当日累计成交量。');
            grid.test('调研','收盘参考市值',show(m.referenceCap,' 亿元'),m.capDay?'股本 '+stamp(m.capDay):'股本资料',
              finite(m.referenceCap)?true:null,'按最近收盘价和已知股本估算，盘中另核实际市值。');
          }
        }
        morningChecks(grid,plan,code,e,buying);
        if(!inside&&!w)reason='已留存早盘记录，缺少最近触板的日线明细。';
        if(holds.has(code))possible=false;
      }else if(plan.kind==='turnaround'){
        const rule=spec.turnaround!;
        if(!o&&(!w&&m.turn!==1||!finite(e.fscore)||e.fscore<(spec.nativeParameters?.minimumScore??0)))continue;
        if(!o&&finite(m.dd252)&&finite(m.return60)&&m.dd252*100<rule.discountPct&&m.return60*100>rule.momentumPct&&
          !(finite(m.sinceScreen)&&m.sinceScreen<=0))continue;
        const observed=w?.date??date;
        source='年报与行业估值 '+observed+' · 价格复核 '+date;
        reason='年报九项评分 '+show(e.fscore,' 分')+'，经营由弱转强。'+
          (finite(m.dd252)&&finite(m.return60)?'较一年高点回落 '+show(percent(m.dd252),'%')+'，近 60 日涨跌 '+show(percent(m.return60),'%')+'。':'价格资料待补，保留财务观察。');
        turnaroundChecks(grid,e,plan);
        if(e.knownAt)source+=' · '+(e.reportPeriod??'')+' 年报披露于 '+e.knownAt;
      }else if(plan.kind==='surprise'){
        if(!o&&(!m.event_day||!m.w17_ready||!finite(m.growth)||m.growth<.5||!finite(m.room)||m.room<.5))continue;
        const event=m.event_day?stamp(m.event_day):'';
        const age=m.event_age??tradingAge(calendar,event,date);
        const metrics={...m};
        // Use the local comparison only for the exact archived event. It cannot grant entry.
        const extra=ctx.earnings?.date===date&&ctx.earnings.snapshot===closed?.snapshot?ctx.earnings.stocks[code]:undefined;
        if(extra&&extra.event===m.event_day&&finite(m.growth)&&Math.abs(extra.profit/extra.prior-1-m.growth)<1e-6){
          metrics.profit=extra.profit;metrics.prior_profit=extra.prior;metrics.half_profit=extra.half;
          metrics.half_growth=extra.profit/extra.half-1;
        }
        if(!o&&finite(e.target)&&finite(e.adjusted)&&e.adjusted>=e.target)continue;
        if(!finite(m.previous5)&&e.adjusted){
          // Older scans stored highs, whereas the breakout uses the preceding five closes.
          const today=calendar.indexOf(date),earlier=calendar[today-10],start=calendar.indexOf(event);
          const index=ctx.days.slice(-12).find(d=>d.date===earlier)?.benchmark;
          const bars=series(code,75),lookup=new Map(bars.map(b=>[b.date,b.px]));
          const past=earlier&&lookup.get(earlier),base=lookup.get(event),initial=start>=20&&lookup.get(calendar[start-20]!);
          const prior=today>=5?calendar.slice(today-5,today).map(d=>lookup.get(d)):[];
          if(bars[0]?.date===date&&Math.abs(bars[0].px-e.adjusted)<.0001){
            if(past&&index&&closed?.benchmark)metrics.relative10=e.adjusted/past-closed.benchmark/index;
            if(prior.length===5&&prior.every(finite))metrics.previous5=Math.max(...prior);
            if(base&&initial)metrics.initial20=base/initial-1;
          }
        }
        const inWindow=surpriseChecks(grid,{...e,mechanicalMetrics:metrics},age);
        source='定期报告 '+(e.knownAt??'披露日待核')+' · 事件日 '+event+' · 收盘复核';
        reason='滚动盈利同比改善 '+show(percent(m.growth),'%')+'，事件日估值修复空间 '+show(percent(m.room),'%')+'。'+
          '当时股价尚未充分反映改善，继续核对突破和大盘环境。';
        if(!inWindow)category='仅跟踪';
      }else if(s)recordedChecks(grid,s,false,plan);
      const ban=universeIssueSafe(spec,code,e.sector);
      if(ban){possible=false;grid.test('限制','股票池',ban,'符合策略范围',false,'此项限制交易资格。');}
      if(blocked.includes('*')&&!isMorning)grid.test('限制','调仓日','非调仓日或日历待核','策略允许的交易日',false,'日线信号继续跟踪，到下个调仓日复核。');
      if(blocked.includes(code))grid.test('限制','卖后冷却','冷却中','冷却结束',false,'近期卖出后暂不重复买入。');
      if(plan.plans.match==='any'&&confirmed&&!grid.rows.some(x=>x.stage==='买入'&&x.passed))grid.test('买入','策略买点','已确认','完整信号',true,s?.reason||'原始筛选结果已记录可买入事件。');
      if(!grid.rows.some(x=>x.stage==='调研'))grid.test('调研','策略观察',s?.events.join('、')||'委托记录','纳入观察',true,reason);
      if(!grid.rows.some(x=>x.stage==='买入'))for(const label of plan.plans.signals)
        grid.test('买入',label,'未留存','策略确认',null,'原始记录缺少逐项值，保留可查事件，等待策略再次计算。');
      if(spec.execution&&holds.size>=spec.execution.maxPositions&&!holds.has(code))
        grid.test('限制','持仓名额',holds.size+' 只','少于 '+spec.execution.maxPositions+' 只',false,'等待已有持仓退出。');
      const omission=closed?.omissions.find(x=>x.code===code);
      if(omission&&!o)grid.test('限制','本次决策',omission.reason,'获得预算',false,'模拟账户记录的本次未执行原因。');
      const detail=proof(grid,ctx,asOf,source,reason,'买入',confirmed,o);
      if(state&&rule){
        detail.state=state;
        for(const check of detail.checks)if(check.stage==='调研'&&check.passed===true&&check.label!=='窗口内触板天数')check.status='已核实';
        const last=ctx.previous?.[code];
        if(last&&(!buying?.stocks.has(code)||buying.minute!==last.minute||buying.date!==last.date)){
          detail.lastVerified=priorCheck(plan,code,last);
        }
        for(const check of detail.checks)if(check.passed===null&&check.stage!=='调研'){
          check.status=state==='已核验'?(check.label==='封板综合评分'?'未出评分':'行情缺失'):state;
        }
        if(state!=='已核验'&&!o){
          const why:Record<string,string>={
            '仅观察':'该股不在策略交易范围内。',
            '初筛资料不全':m.missingLimit?'日线确认曾触板。早盘初筛未能核实 '+stamp(m.missingLimit)+' 的涨停价，暂不计算后续信号。':
              m.missingBar?'缺少 '+stamp(m.missingBar)+' 的交易日线，早盘初筛需要连续 21 个交易日的数据。':
              '日线确认曾触板，早盘初筛所需的连续行情、触板依据或股本资料未能全部核实。',
            '未过初筛':'报价未通过开盘、涨幅或市值等初筛，后续分钟条件未计算。',
            '分钟缺失':'已有报价，缺少可核验的完整分钟数据。',
            '行情缺失':'尚未取得该股有效行情，无法判定买点。',
            '信号过期':'最近的分钟读数已失效，等待新行情。',
            '时段已过':'今天的选股时段已结束，历史读数不计入当前计划。',
            '未到时段':'开盘后才能核对当日量价和市场强度。',
          };
          detail.next=(why[state]??state+'。')+(state==='仅观察'?'':'交易日 '+clock(rule.start)+' 至 '+clock(rule.last)+' 核验。');
        }
      }
      // A confirmed event or an order cannot substitute for a missing price check.
      const all=plan.plans.match==='all';
      const inPlan=all?(possible||!!o)&&detail.total===plan.plans.signals.length&&detail.hits===detail.total:
        !!o||possible&&(confirmed||detail.hits>0);
      if(all)detail.reason+=plan.plans.scope;
      const limited=grid.rows.some(c=>c.stage==='限制'&&c.passed===false);
      const status=o?'待执行':limited?'买入受限':confirmed?'已达买点':'等待买点';
      const row={code,name,date:w?.date??date,category:w||category==='仅跟踪'?category:inPlan?status:category,
        price:w?w.price:s?.price??null,volumeRatio:s?.volumeRatio??null,reason,proof:detail};
      if((!holds.has(code)||isMorning)&&(w||c))research.push(row);
      if(inPlan)plans.push({...row,price:isMorning?minute?.stocks.get(code)?.price??null:row.price,category:status,signal:o?.signal??asOf,...(o?.budget?{budget:o.budget}:{})});
    }
    for(const [code,p] of holds){
      const o=sells.get(code),grid=evidence();
      const previous=ctx.transitions?.find(t=>t.from===(p.ruleVersion??ctx.transitions?.[0]?.from));
      const active=previous?selectionPlan(previous.previous):plan;
      const stock=previous?undefined:quotes.get(code)??closed?.evidence.find(s=>s.code===code);
      const exited=stock?.events.some(v=>v==='策略退出'||v==='主升浪移出');
      positionChecks(grid,p,{...ctx,minute},active,date,stock,active.kind==='turnaround'?series(code,120):[]);
      if(exited&&!grid.rows.some(x=>x.stage==='卖出'&&x.passed))grid.test('卖出','策略退出','已触发','退出事件',true,stock?.reason||'策略已确认该股的退出条件。');
      if(!grid.rows.some(x=>x.stage==='卖出'))for(const label of active.sell.signals)
        grid.test('卖出',label,'未留存','策略确认',null,'此笔持仓缺少对应版本的收盘信号，下一次策略计算后复核。');
      const why=o?.reason||stock?.reason||'买入于 '+p.bought+'，持有 '+p.shares+' 股。按持仓适用的退出路径逐项检查。';
      const detail=proof(grid,ctx,minute?minute.date+' '+clock(minute.minute):date,
        '模拟持仓与'+(minute?'实测分钟':'收盘信号')+(previous?' · 沿用入场版本':''),why,'卖出',!!exited,o);
      if(previous)detail.version=previous.from;
      const row={code,name:p.name,category:o?'待卖出':exited?'退出信号':detail.hits?'出现信号':'持仓跟踪',
        date:current?.date??date,signal:o?.signal??detail.asOf,price:p.close,shares:p.shares,reason:why,proof:detail};
      holding.push(row);
      if(o||detail.hits)sell.push(row);
    }
  }finally{db?.close();}
  const priority=(x:Row)=>x.category==='待执行'||x.category==='待卖出'?3:x.category==='已达买点'||x.category==='退出信号'?2:1;
  const sort=(a:Row,b:Row)=>priority(b)-priority(a)||b.proof.hits-a.proof.hits||a.code.localeCompare(b.code);
  let planInfo='';
  if(!plans.length&&rule?.version==='morning-v1'){
    const state=morningState(ctx,now,true,!!buying);
    const count=research.filter(r=>r.category==='主板观察').length;
    const window='交易日 '+clock(rule.start)+' 至 '+clock(rule.last);
    const measured=research.filter(r=>r.category==='主板观察'&&r.proof.checks.some(c=>c.stage==='买入'&&c.passed!==null)).length;
    planInfo=state==='未到时段'||state==='休市'?state+'，'+window+' 按实时行情核验。':
      state==='时段已过'?'今日选股时段已结束，历史信号已失效。下个'+window+' 重新核验。':
      !buying?state+'，暂无有效分钟信号。'+window+' 核验。':
      '范围内 '+count+' 只，取得信号读数 '+measured+' 只，暂无有效买入计划。';
  }
  if(planInfo&&ctx.scan)planInfo+=' '+ctx.scan;
  return {research,plans:plans.sort(sort),sell:sell.sort(sort),holding,planInfo};
}
function universeIssueSafe(s:FundStrategy,code:string,sector?:string){
  return s.execution?universeIssue(s.execution,code,sector):undefined;
}
