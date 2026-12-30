import type { FundReview, WaveDay, WaveStock } from '../api/protocol.js';
import type { FundStrategy } from './catalog.js';
import type { FundDay } from './fund.js';
import { fundThinking } from './fund-thinking.js';

type Check = FundReview['checks'][number];
type Observation = NonNullable<FundReview['focus']>['observations'][number];
type Proposal = FundReview['proposals'][number];
export type ReviewInputs = {execution?:FundStrategy['execution'];benchmark?:number; industries?:Record<string,string>; industrySource?:string; thinkingEnabled?:boolean};

const percent=(value:number)=>(value*100).toFixed(2)+'%';
const money=(value:number)=>value.toFixed(2)+' 元';
const check=(label:string,detail:string,state:Check['state']='已核对'):Check=>({label,detail,state});
const missing=(label:string,detail:string)=>check(label,detail,'待核');

function focusedRows(board:WaveDay,day:FundDay,signals:WaveStock[],watch:WaveStock[],focus:NonNullable<FundStrategy['reviewFocus']>) {
  const byCode=new Map(board.stocks.map(stock=>[stock.code,stock]));
  const rows=new Set([...day.positions.map(position=>byCode.get(position.code)),...signals.slice(0,5),...watch.slice(0,5)]);
  return [...rows].flatMap(stock=>{
    if(!stock)return [];
    const values={...stock.evidence,...stock.evidence?.mechanicalMetrics,gap:stock.gap,volumeRatio:stock.volumeRatio,
      ma10_count:stock.main?.ma10_count,ma10_obs_left:stock.main?.ma10_obs_left};
    const indexed:Record<string,unknown>=values;
    const metrics:Observation['metrics']={};
    for(const [field,label] of Object.entries(focus.metrics)){
      const value=indexed[field];
      if(typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))metrics[label]=value;
    }
    return [{code:stock.code,name:stock.name,events:stock.events,metrics,
      source:stock.evidence?.source??'当日策略快照 '+board.version}];
  });
}

export function closeReview(day:FundDay,board:WaveDay,history:FundDay[],strategy:string,version:string,
  focus:FundStrategy['reviewFocus']|undefined,inputs:ReviewInputs={}):FundReview {
  const wave=strategy==='zhushenglang';
  const watch=board.stocks.filter(stock=>wave?!!stock.first&&!stock.first.t_star&&stock.gap!=null&&stock.gap>=0&&stock.gap<=.03:
    stock.events.includes('观察'));
  const signals=board.stocks.filter(stock=>stock.events.some(event=>wave?/^(启动|优先级[一二]确定)$/.test(event):event==='可买入'));
  const coverage=board.coverage;
  const usable=coverage.status==='complete'&&coverage.expected>0&&coverage.valid/coverage.expected>=.95&&!coverage.componentIssues?.length;
  const current=new Map(board.stocks.map(stock=>[stock.code,stock]));
  const heldCodes=new Set(day.positions.map(position=>position.code));
  const uncovered=day.positions.filter(position=>{
    const stock=current.get(position.code);
    return !stock||stock.price==null||(!wave&&(!stock.evidence||stock.evidence.score==null
      ||strategy==='dividend'&&stock.evidence.cashFlowCoverage==null));
  });
  const buys=day.pending.filter(order=>order.side==='买入');
  const sells=day.pending.filter(order=>order.side==='卖出');
  const failed=day.trades.filter(trade=>trade.price===null);
  const partial=day.trades.filter(trade=>trade.status==='部分成交');
  const candidates=focusedRows(board,day,signals,watch,focus??{title:'策略信号',metrics:{}});
  const lastSells:FundDay['trades']=[];
  for(let i=history.length;i>=0&&lastSells.length<3;i--){
    const trades=(i===history.length?day:history[i]!).trades;
    for(let j=trades.length-1;j>=0&&lastSells.length<3;j--){
      const trade=trades[j]!;
      if(trade.side==='卖出'&&trade.price!==null)lastSells.unshift(trade);
    }
  }
  const comparableSells=lastSells.length===3&&lastSells.every(trade=>trade.realizedPnl!==undefined);
  const streakLoss=comparableSells&&lastSells.every(trade=>trade.realizedPnl!<0);
  let peak=1_000_000,deepest=0;
  for(const record of history){
    if(record.equity===null)continue;
    peak=Math.max(peak,record.equity);
    deepest=Math.max(deepest,1-record.equity/peak);
  }
  const drawdown=day.equity===null?null:Math.max(0,1-day.equity/peak);
  const recent=[...history.slice(-5),day];
  const comparableBenchmark=recent.length===6&&recent.every(record=>record.benchmark&&record.benchmark>0&&record.equity&&record.equity>0);
  const fiveLag=comparableBenchmark&&recent.slice(1).every((record,i)=>
    record.equity!/recent[i]!.equity!<record.benchmark!/recent[i]!.benchmark!);
  const limit=inputs.execution;
  const threshold=limit?.maxSectorPct??40;
  const industryFor=(position:FundDay['positions'][number])=>limit?.maxSectorPct?position.entry?.sector:inputs.industries?.[position.code];
  const classification=limit?.maxSectorPct?'入场信号的申万一级行业':inputs.industrySource??'已知分类';
  const weights=new Map<string,number>();
  for(const position of day.positions){
    const industry=industryFor(position);
    if(industry)weights.set(industry,(weights.get(industry)??0)+position.shares*position.close);
  }
  const concentrated=[...weights].filter(([,value])=>day.equity&&value/day.equity>=threshold/100);
  const concentration=day.positions.length===0?check('行业集中度','没有持仓'):
    concentrated.length?check('行业集中度',concentrated.map(([industry,value])=>industry+' '+percent(value/day.equity!)).join('、')+
      ' · '+classification,'触发'):
    day.equity===null||day.positions.some(position=>!industryFor(position))?
      missing('行业集中度','持仓行业或估值证据缺失'):check('行业集中度','各行业均低于模拟资产的'+threshold+'% · '+classification);
  const limits:Check[]=[];
  if(limit){
    const values=day.positions.map(pos=>pos.close*pos.shares);
    if(!day.equity||day.gaps.length)limits.push(missing('强制仓位限制','收盘估值待核，暂停新增买入'));
    else{
      const total=values.reduce((sum,n)=>sum+n,0)/day.equity;
      const single=Math.max(0,...values)/day.equity;
      const over=single>limit.maxSinglePct/100||total>limit.maxTotalPct/100||values.length>limit.maxPositions||
        !!limit.maxSectorPct&&concentrated.some(([,value])=>value>day.equity!*threshold/100);
      limits.push(check('强制仓位限制','最大单票 '+percent(single)+' / '+limit.maxSinglePct+'% · 总仓 '+percent(total)+
        ' / '+limit.maxTotalPct+'% · 持股 '+values.length+' / '+limit.maxPositions+' 只'+(over?' · 超限期间禁买，不据此卖出':''),
        over?'触发':'已核对'));
    }
  }
  const proposals:Proposal[]=[];
  function propose(cause:string,title:string,days:string[],test:string){
    const id=[strategy,version,cause,...days].join('/');
    if(!history.some(record=>record.closeReview?.proposals.some(previous=>previous.id===id)))
      proposals.push({id,title,days,test,status:'待独立回测'});
  }
  if(streakLoss)propose('losing-sales','复核最近三笔亏损卖出的信号和退出时点',lastSells.map(trade=>trade.date),
    '对照原策略版本，在独立窗口用相同盘口、费用和调仓周期重放，逐笔核对信号与实际成交。');
  if(fiveLag)propose('benchmark-lag','复核连续五个交易日落后中证全指全收益的原因',recent.map(record=>record.date),
    '固定原策略版本与交易成本，用独立样本分别核对空仓、行业敞口及买卖时点对相对收益的影响。');
  const recentAttempts=recent.slice(-3);
  if(recentAttempts.length===3&&recentAttempts.every(record=>record.trades.some(trade=>trade.price===null
    &&(/盘口|行情过期|行情与价格限制/.test(trade.status)))))propose('execution-evidence','检查近三个结算日的开盘行情缺口',
      recentAttempts.map(record=>record.date),'用独立的开盘盘口逐笔重放，核对报价时效、停牌和数据覆盖。');
  const thinking=inputs.thinkingEnabled===false?[]:fundThinking({policy:focus?.thinking,day,history,version,complete:usable,watch,entries:signals,
    positions:day.positions.flatMap(position=>{const row=current.get(position.code);return row?[row]:[];}),
    drawdown:drawdown!==null&&drawdown>deepest,
    composite:board.stocks.some(row=>row.evidence?.mechanicalMetrics?.composite_buy_points!=null)});
  return {strategy,version,date:day.date,snapshot:day.snapshot,checks:[
    check('数据覆盖',[coverage.valid+' / '+coverage.expected,coverage.status,...coverage.componentIssues??[]].join(' · '),usable?'已核对':'待核'),
    check('策略快照',board.generated?board.date+' · '+board.version:'缺少有效策略快照',board.generated?'已核对':'待核'),
    usable?check('观察名单',watch.length+' 只'):missing('观察名单','数据未齐，已有记录 '+watch.length+' 只'),
    usable?check('买入信号',signals.length+' 只'):missing('买入信号','数据未齐，已有记录 '+signals.length+' 只'),
    check('策略条件',focus?.title??'观察、入场及退出',candidates.some(row=>Object.keys(row.metrics).length)?'已核对':'待核'),
    uncovered.length?missing('持仓条件',uncovered.map(position=>position.code).join('、')):check('持仓条件',day.positions.length+' 只已核对'),
    day.gaps.length?missing('估值与公司行动',day.gaps.join('、')):check('估值与公司行动',(day.corporateActions?.length??0)+' 条公司行动'),
    check('机械退出',board.stocks.filter(stock=>heldCodes.has(stock.code)&&stock.events.includes(wave?'主升浪移出':'策略退出'))
      .length+' 只持仓触发',usable?'已核对':'待核'),
    check('买入计划',buys.length+' 项，共预留 '+money(buys.reduce((total,order)=>total+(order.budget??0),0))),
    check('待退出委托',sells.length+' 项'),
    check('未买说明',day.omissions.length+' 项，逐只理由见未买记录'),
    check('未成交',failed.length+' 笔'+(failed.length?' · '+[...new Set(failed.map(trade=>trade.status))].join('、'):''),failed.length?'触发':'已核对'),
    check('部分成交',partial.length+' 笔，逐笔余量见委托记录'),
    check('现金',money(day.cash)),
    comparableSells?check('连续卖出亏损',streakLoss?'最近三笔均亏损':'最近三笔未出现连续亏损',streakLoss?'触发':'已核对'):
      missing('连续卖出亏损','带有账本成本依据的最近三笔卖出未齐'),
    drawdown===null?missing('回撤纪录','当日估值缺失'):
      check('回撤纪录',percent(drawdown),drawdown>deepest?'触发':'已核对'),
    comparableBenchmark?check('中证全指全收益对照',fiveLag?'最近五个交易日均落后':'最近五日未连续落后',fiveLag?'触发':'已核对'):
      missing('中证全指全收益对照','六个连续结算点的净值及指数收盘值未齐'),
    concentration,...limits,
  ],...(focus?{focus:{title:focus.title,observations:candidates}}:{}),...(thinking.length?{thinking}:{}),proposals};
}

// Read-only checks. No review, chat preference or user holding is input to sizing.
export function review(day:FundDay,board:WaveDay,history:FundDay[]){
  const count=(event:string)=>board.stocks.filter(s=>s.events.includes(event)).length;
  const lines:string[]=[];
  const watch=board.stocks.filter(s=>s.first&&!s.first.t_star&&s.gap!=null&&s.gap>=0&&s.gap<=.03);
  lines.push('新增首板 '+count('首板')+' 只，距突破线不超过 3% 的观察股 '+watch.length+' 只。',
    '启动 '+count('启动')+' 只，优先级一 '+count('优先级一确定')+' 只，优先级二 '+count('优先级二确定')+' 只。',
    '支撑跌破 '+count('支撑跌破')+' 只，支撑收复 '+count('支撑收复')+' 只。');
  for(const p of day.positions){
    const s=board.stocks.find(s=>s.code===p.code);
    if(s?.events.includes('MA10跌破'))lines.push(p.name+' 第 '+(s.main?.ma10_count??'待核')+' 次跌破 MA10，'+p.trend+'。');
    if(s?.events.includes('MA10修复'))lines.push(p.name+' 已收复 MA10。');
  }
  const buys=day.pending.filter(p=>p.side==='买入');
  lines.push('计划买入 '+buys.length+' 只，退出 '+(day.pending.length-buys.length)+' 只，未买 '+day.omissions.length+' 只。');
  if(!buys.length&&day.cash>0)lines.push(day.omissions.length?'保留现金，见未买记录。':'没有新的可用信号，保留现金。');
  const trades=[...history,day].flatMap(d=>d.trades);
  const sales=trades.filter(trade=>trade.side==='卖出'&&trade.price!==null);
  const values=[...history,day].map(d=>d.equity).filter((n):n is number=>n!==null);
  let peak=1e6,deepest=0;
  for(const v of values.slice(0,-1)){peak=Math.max(peak,v);deepest=Math.max(deepest,1-v/peak);}
  if(day.equity!==null&&1-day.equity/peak>deepest)lines.push('最大回撤创新高 '+((1-day.equity/peak)*100).toFixed(2)+'%。');
  for(const t of day.trades)if(t.price===null)lines.push(t.name+' '+t.side+'未成交 · '+t.status);
  for(const signal of ['启动','优先级一确定','优先级二确定']){
    const matched=sales.filter(trade=>trades.findLast(buy=>buy.code===trade.code&&buy.side==='买入'&&buy.price!==null
      &&buy.date<trade.date)?.reason.startsWith(signal)).slice(-10);
    if(matched.length===10&&matched.every(trade=>trade.realizedPnl!==undefined)&&matched.filter(trade=>trade.realizedPnl!<0).length>=7)
      lines.push(signal+' 最近十笔至少七笔亏损，建议复核信号，规则保持不变。');
  }
  return lines;
}
