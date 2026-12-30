import {FundLabView,LabHeadline,type LabData} from './FundLabView';
import { useEffect, useState, useRef, type ReactNode, type PointerEvent } from 'react';
import { fundPerformancePeriods, type BotSummary, type FundOrderBasis, type FundPerformanceSummary, type FundReview } from '@chives/server/protocol';
import { botPortraitUrl } from './BotPortraitPicker';
import { StockQuoteLink, StockTextLinks } from './StockQuoteLink';
import { desk } from './deskApi';
import { formatStrategyComparison } from './strategyChecks';
import './FundView.css';

type Order = {code:string; name:string; signal:string; side:string; reason:string; budget?:number; strategyBasis?:FundOrderBasis};
type Draw={probability:number;draw:number;filled:boolean;bid:number|null;ask:number|null;at:string;limit:boolean};
export function Decision({value}:{value:Draw|undefined}){
  if(!value)return null;
  const {bid,ask,probability,draw,filled,at,limit}=value;
  return <small>{bid===null?'成交容量估算':(limit?'限价排队':'五档盘口')+'　买 '+bid+' 股 / 卖 '+ask+' 股'}
    {'　'+new Date(at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}
    {'　成交概率 '+(100*probability).toFixed(2)+'%　骰值 '+draw.toFixed(6)+'　'+(filled?'通过':'未通过')}</small>;
}
export type Trade = Order & {date:string; status:string; shares:number; price:number|null; cost:number;
  draw?:Draw;matching?:{draw?:Draw;requestedShares:number;referencePrice:number;slippageBps:number;gross:number};remainder?:string};
type Omission={code:string;name?:string;reason:string;symbols?:Record<string,string>};
type ReviewEntry={date:string;lines:string[];details?:FundReview};
type Distribution={date:string;stage:'confirmed'|'paid'|'shares-pending'|'shares-credited';shares:number;amount:number;action:{id:string;code:string;source:string}};
const distributionLabel:Record<Distribution['stage'],string>={
  confirmed:'已确认应收',paid:'已到账','shares-pending':'送转待上市','shares-credited':'送转已到账',
};
type SimulatedPortfolio={gain:number;drawdown:number;exits:number;missingOpen:number;carriedMarks:number};
export type Fund = Partial<FundPerformanceSummary> & {
  ideaEvidence?:{id:string;revision:number;trial:string;digest:string;mode:string};
  minutePending?:boolean;
  replayThrough?:string;
  initial:number; days:number; drawdown:number|null; status:'new'|'running'|'paused'|'archived';note?:string;version?:string;
  lab?:LabData;
  backtestAccuracyKey?:string|null;
  ruleTransitions?:{from:string;to:string;effectiveDay:string}[];
  reservedBuyBudget?:number;
  reviews:ReviewEntry[];
  plannedOpening?:{date:string;checkedAt:string};
  last:null | {date:string; cash:number; equity:number|null; pending:Order[]; gaps:string[]; omissions:Omission[];
    receivables?:{amount:number}[];
    positions:{name:string;code:string;shares:number;cost:number;close:number|null;trend:string;
      lockedDistributions?:{shares:number;action:{id:string;listingDate:string}}[]}[]};
  study?:{through:string;start:string;coverage?:{bars:number;unknown:number};portfolio:Record<string,Record<string,SimulatedPortfolio>>;study:Record<string,Record<string,{days:number;base:number;candidate:number;missing:number}>>};
  pilot?:{message:string};
  research?:{eligible:number;completed:number;leading:number;activity:boolean;entries:{
    date:string;status:string;hypothesis:string;signals?:string;plans:number;omitted:number;failed:number;excess:number|null;questions:string[]
  }[]};
  liveAsOf?:string; benchmarkBaseDate?:string;
  curve:{date:string;equity:number|null;asOf?:string}[]; benchmark?:{date:string;close:number;asOf?:string}[]; trades:Trade[];corporateActions?:Distribution[];
};
const money = (n:number) => n.toLocaleString('zh-CN',{maximumFractionDigits:2});
const percent = (n:number|null) => n === null ? '—' : (n*100).toFixed(2)+'%';
const tradeSides=['买入','卖出'] as const;
const sharePrice = (amount:number|null) => amount!=null&&Number.isFinite(amount) ? amount.toFixed(2) : '—';
const shanghaiClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const shanghaiDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short'});

function JournalDate({label,dates,value,onChange}:{
  label:string;dates:string[];value:string;onChange:(date:string)=>void;
}){
  const options=[...new Set([...dates,value])].sort().reverse();
  const perPage=10;
  const page=Math.floor(options.indexOf(value)/perPage);
  const total=Math.ceil(options.length/perPage);
  const start=page*perPage;
  return <div className="fund-journal__picker">
    <select className="fund-journal__date" aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>
      {options.slice(start,start+perPage).map(date=><option key={date}>{date}</option>)}
    </select>
    {total>1&&<div className="fund-journal__paging" role="group" aria-label={label+'分页'}>
      <button type="button" disabled={page===0} onClick={()=>onChange(options[start-perPage]!)}>较新</button>
      <span aria-live="polite" aria-label={`第 ${page+1} 页，共 ${total} 页`}>{page+1} / {total}</span>
      <button type="button" disabled={page+1===total} onClick={()=>onChange(options[start+perPage]!)}>较早</button>
    </div>}
  </div>;
}

export function FundOrderExplanation({order}: {order: Order}) {
  const {strategyBasis: basis, signal, side, reason} = order;
  if (side === '卖出') return <small className="fund-record__reason">退出依据 · {signal} · {reason}</small>;
  return <>
    {basis?.events.length ? <small className="fund-record__basis">策略信号 · {signal} · {basis.events.join('、')}</small>
      : <small className="fund-record__basis">{signal} · 未找到对应的原始策略信号</small>}
    {basis?.checks.length ? basis.checks.map((check, i) => {
      const comparison = formatStrategyComparison(check);
      return <small key={i} className="fund-record__basis">
        {check.label}{comparison && ` · ${comparison}`}{check.passed !== true && (check.passed === null ? ' · 待核' : ' · 未满足')}
      </small>;
    }) : basis && <small className="fund-record__basis">原记录未保存条件明细</small>}
    <small className="fund-record__reason">
      {basis?.modelReason ? (basis.modelReasonSource === 'model-selection' ? '模型配置意图' : '模型配置理由（未核实）') + ` · ${basis.modelReason}`
        : `原始委托理由 · ${reason}`}
    </small>
  </>;
}

function FundOmissions({path,last,select}:{path:string;last:Fund['last'];select:((label:string)=>void)|undefined}){
  const [open,setOpen]=useState(false);
  const [date,setDate]=useState('');
  const [dates,setDates]=useState<string[]>([]);
  const [history,setHistory]=useState<{date:string;records:Omission[]}|{date:string;error:string}>();
  const currentDate=last?.date??shanghaiDate.format(new Date());
  useEffect(()=>{
    if(!open)return;
    let current=true;
    void desk<{dates:string[];records:Omission[]}>(path+'?view=omissions'+(date?'&date='+date:''))
      .then(result=>{if(current){setDates(result.dates);setHistory({date,records:result.records});}})
      .catch(()=>{if(current)setHistory({date,error:'暂时无法读取历史评估记录。'});});
    return ()=>{current=false;};
  },[open,date,path]);
  const records=date?history?.date===date&&'records' in history?history.records:undefined:last?.omissions??[];
  const error=history?.date===date&&'error' in history?history.error:'';
  return <details onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>评估记录 · {last?.omissions.length??0}</summary>
    <JournalDate label="评估记录日期" dates={[currentDate,...dates]} value={date||currentDate}
      onChange={next=>{setDate(next===currentDate?'':next);setHistory(undefined);}}/>
    {error&&<p role="alert">{error}</p>}
    {records?.map((record,index)=><div className="fund-record" key={record.code+':'+index}>
      <StockQuoteLink code={record.code} name={record.name??record.code} inline/>&#x3000;<StockTextLinks text={record.reason} names={record.symbols}/>
      {select&&<button type="button" className="fund-record__reference" aria-label={'引用评估 '+record.code}
        onClick={()=>select([date||last?.date,record.name,record.code,'为什么没买',record.reason].filter(Boolean).join(' '))}>引用</button>}
    </div>)}
    {!records&&date&&!error&&<p role="status">正在读取历史评估记录…</p>}
    {records?.length===0&&<p>暂无评估记录。</p>}
  </details>;
}

type AccuracySample = {wins:number;exits:number;percent:number|null};
type BacktestAccuracy = {percent: number; versions?:Record<string,number>;
  sample?:AccuracySample & {version:string;through:string;proxy:boolean;candidate?:AccuracySample & {label:string}}};

function FundBacktestAccuracy({ledgerKey,version,originalVersion}: {
  ledgerKey:string|null|undefined;version:string|undefined;originalVersion:string|undefined;
}) {
  const [records, setRecords] = useState<Record<string, BacktestAccuracy>>({});
  useEffect(() => {
    if (!ledgerKey) return;
    const controller = new AbortController();
    void fetch(import.meta.env.BASE_URL + 'strategy-backtest-accuracy.json', {
      signal: controller.signal,
      cache: 'no-cache',
    }).then(response => response.ok ? response.json() : {})
      .then(setRecords)
      .catch(() => {});
    return () => controller.abort();
  }, [ledgerKey]);
  const record = ledgerKey?records[ledgerKey]:undefined;
  const measured=version?record?.versions?.[version]:undefined;
  const sample=record?.sample;
  const missingVersion=ledgerKey===null||!!(version&&(
    sample?sample.version!==version:originalVersion&&version!==originalVersion));
  if(sample&&!missingVersion){
    const next=sample.candidate;
    const score=(item:AccuracySample)=>item.exits>0&&item.percent!==null
      ? item.percent.toFixed(2)+'%（'+item.wins+'/'+item.exits+' 笔）':'暂无已卖出样本';
    return <details className="fund-backtest">
      <summary>回测准确率 {score(sample)}{sample.proxy?' · 财务代理':''}{sample.exits<10?' · 样本少':''}</summary>
      <div>截至 {sample.through}，历史模拟扣费后盈利卖出笔数 / 全部卖出笔数。未平仓和退市核销不计入，成交价为估算。</div>
      {sample.proxy&&<div>财报原始版本不全，结果仅供研究。</div>}
      {next&&<div>候选（未启用） · {next.label} · {score(next)}</div>}
    </details>;
  }
  const unmeasured=measured===undefined&&missingVersion;
  const value = measured??(unmeasured?undefined:record?.percent||undefined);
  return <small className="fund-backtest">
    {typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
      ? `本策略历史数据回测准确率为${value === 0 ? 0 : value.toFixed(2)}%`
      : unmeasured?'当前版本回测准确率待测定':'历史数据回测准确率待测定'}
  </small>;
}

export function FundView({bot,enter,select,workbench=false,roster}:{
  bot:BotSummary;
  enter?:()=>void;
  roster?:(active:boolean)=>void;
  workbench?:boolean;
  select?:(label:string)=>void;
}) {
  const [fund,setFund]=useState<Fund>();
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [tradeSide,setTradeSide]=useState<(typeof tradeSides)[number]>('买入');
  const [selectedTradeDate,setSelectedTradeDate]=useState('');
  const [selectedReviewDate,setSelectedReviewDate]=useState('');
  const [extraReview,setExtraReview]=useState<{date:string;review:ReviewEntry|null;error?:boolean}>();
  const path = 'funds/'+encodeURIComponent(bot.id);
  useEffect(()=>{
    let active=true;
    let fetching=false;
    const refresh=()=>{
      if(fetching||document.hidden)return;
      fetching=true;
      void desk<Fund>(path+(workbench?'?view=workbench':'')).then(value=>{
        if (active) { setFund(value); setError(''); }
      }).catch(()=>{if(active)setError('模拟账本暂时无法读取');}).finally(()=>{fetching=false;});
    };
    void refresh();
    const timer=window.setInterval(refresh,workbench?30000:60000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{active=false;window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[path,workbench]);
  const dialog=useRef<HTMLDialogElement>(null);
  const active=fund?.status==='running'||fund?.status==='paused';
  async function change(action:'clone'|'pause'|'resume'|'archive'|'restore'){
    if(!fund||pending)return;
    setPending(true);
    try{
      const next=await desk<Fund>(path,'PUT',{action});
      setFund(current=>next.benchmark||!current?.benchmark?next:{...next,benchmark:current.benchmark,...(current.benchmarkBaseDate?{benchmarkBaseDate:current.benchmarkBaseDate}:{})});
      setError('');
      roster?.(next.status!=='archived');
      if(dialog.current?.open)dialog.current.close();
      if(action==='clone'||action==='restore')enter?.();
    }catch(e){
      setError(e instanceof Error?e.message:'操作失败，请重试');
      if(dialog.current?.open)dialog.current.close();
    }
    finally{setPending(false);}
  }
  const simulation=fund?.study?.portfolio?.[bot.id.slice(0,-5)];
  const last=fund?.last;
  const today=shanghaiDate.format(new Date());
  const tradeDates=[...new Set(fund?.trades.map(trade=>trade.date))].sort().reverse();
  const tradeDate=selectedTradeDate||tradeDates[0]||last?.date||today;
  const trades=fund?.trades.filter(trade=>trade.side===tradeSide&&trade.date===tradeDate)??[];
  const reviewDates=fund?.curve?.length?fund.curve.filter(row=>!row.asOf).map(row=>row.date):fund?.reviews?.map(row=>row.date)??[];
  const reviewDate=selectedReviewDate||reviewDates.slice().sort().at(-1)||last?.date||today;
  const recentReview=fund?.reviews?.find(review=>review.date===reviewDate);
  const review=recentReview??(extraReview?.date===reviewDate?extraReview.review:null);
  const reviewNeedsFetch=reviewDates.includes(reviewDate)&&!recentReview;
  useEffect(()=>{
    if(!selectedReviewDate||!reviewNeedsFetch)return;
    let current=true;
    void desk<ReviewEntry|null>(path+'?view=review&date='+reviewDate)
      .then(value=>{if(current)setExtraReview({date:reviewDate,review:value});})
      .catch(()=>{if(current)setExtraReview({date:reviewDate,review:null,error:true});});
    return ()=>{current=false;};
  },[path,reviewDate,reviewNeedsFetch,selectedReviewDate]);
  const equity=last ? last.equity : fund?.initial;
  const gain=last&&fund?rate(equity,fund.initial):null;
  return <section className={workbench ? "fund-card fund-card--workbench" : "fund-card"} aria-label={bot.name+'模拟账户'}>
    <header>
      {enter && active ? <button className="fund-identity" type="button" onClick={enter}>
        <img src={botPortraitUrl(bot.portraitId??'man-01')} alt=""/>
        <strong>{bot.name}</strong>
      </button> : <div className="fund-identity">
        <img src={botPortraitUrl(bot.portraitId??'man-01')} alt=""/>
        <strong>{bot.name}</strong>
      </div>}
      {enter && fund && <button className="fund-follow" type="button" disabled={pending}
        onClick={()=>active?enter():fund.status==='archived'?void change('restore'):dialog.current?.showModal()}>
        {active?'进入Bot':fund.status==='archived'?'恢复账户':'克隆'}
      </button>}
    </header>
    {fund?.ideaEvidence&&<details><summary>观点依据 · 材料 v{fund.ideaEvidence.revision}</summary>
      <p>{fund.ideaEvidence.mode==='strict'?'严格回放':'日线估算'} · 记录 {fund.ideaEvidence.digest.slice(0,12)} · 仅用于研究</p>
      <a href="#/workspace/ideas" onClick={()=>sessionStorage.setItem('chives.idea.origin',JSON.stringify({id:fund.ideaEvidence!.id,revision:fund.ideaEvidence!.revision}))}>核对原文与当时的规则</a>
    </details>}
    {enter && <dialog ref={dialog} className="fund-confirm" aria-label={'克隆'+bot.name}>
      <img src={botPortraitUrl(bot.portraitId??'man-01')} width="56" height="56" alt=""/>
      <h2>克隆{bot.name}</h2>
      <p>初始模拟资金 100 万元，从空仓开始。模型根据新信号决定持仓数量和预算，可能产生模型用量。</p>
      <p>本机自动运行，离线期间保留持仓，错过的交易不会补做。仅模拟，不连接券商。</p>
      <footer><button onClick={()=>dialog.current?.close()}>取消</button>
        <button disabled={pending} className="fund-follow" onClick={()=>void change('clone')}>确认克隆</button></footer>
    </dialog>}
    {error && <p role="alert">{error}</p>}
    {fund?.status==='archived'&&<small>已归档 · 恢复后沿用原资金、持仓和历史记录。</small>}
    {fund && (active || (workbench && fund.status==='archived')) && <>
      {active && (!workbench || enter) && <div className="fund-state">
        {!workbench&&<span>{fund.status==='paused'?'已暂停':'运行中'} · {fund.note}</span>}
        {enter&&<span>{fund.minutePending?<em>经营待验收</em>:<button disabled={pending} onClick={()=>void change(fund.status==='paused'?'resume':'pause')}>{fund.status==='paused'?'恢复运行':'暂停运行'}</button>}
        <button disabled={pending} onClick={()=>{if(window.confirm('归档后停止运行，保留持仓、资金和历史记录。'))void change('archive');}}>归档</button></span>}
      </div>}
      {workbench ? <FundPerformance key={bot.id} fund={fund} botName={bot.name} select={select} defaultPeriod={bot.fundCards?.performancePeriod} /> : <div className="fund-stats">
        <span>总资产（元）<b>{equity==null?'待核':money(equity)}</b></span>
        <span>累计收益<b>{percent(gain)}</b></span>
        <span>最大回撤<b>{percent(fund.drawdown)}</b></span>
        <span>持仓 / 天数<b>{last?.positions.length??0} 只 · {fund.days} 天</b></span>
      </div>}
      {last?.gaps.map(g=><p key={g}><StockTextLinks text={g}/></p>)}
      {(workbench || !enter) && <>
          <details><summary>调仓记录 · {fund.trades.length}</summary>
            <JournalDate label="调仓记录日期" dates={tradeDates} value={tradeDate} onChange={setSelectedTradeDate}/>
            <div className="fund-periods" role="group" aria-label="按调仓方向筛选">
              {tradeSides.map(side=><button key={side} type="button" aria-pressed={tradeSide===side}
                onClick={()=>setTradeSide(side)}>{side}</button>)}
            </div>
            {!trades.length && <p>暂无{tradeSide}调仓记录。</p>}
            {trades.map((t,index)=><div className="fund-record" key={t.date+t.code+t.side+index}>
              {t.date}&#x3000;{t.side} <StockQuoteLink code={t.code} name={t.name} inline/>&#x3000;{t.status}
              {select&&<button type="button" className="fund-record__reference" aria-label={'引用调仓 '+t.name}
                onClick={()=>select([t.date,t.name,t.code,t.side,t.status,'信号日',t.signal,t.reason].join(' '))}>引用</button>}
              <FundOrderExplanation order={t}/>
              <Decision value={t.matching?.draw??t.draw}/>
              {t.price!==null && <small>{t.shares} 股 × {t.price.toLocaleString('zh-CN',{maximumFractionDigits:4})} 元&#x3000;费用 {t.cost} 元</small>}
              {t.matching&&<small>申报 {t.matching.requestedShares} 股&#x3000;参考价 {money(t.matching.referencePrice)} 元&#x3000;滑点 {t.matching.slippageBps} 基点
                {t.remainder?'　'+t.remainder:''}</small>}
            </div>)}
          </details>
          <details className="fund-plans" key={path+"/plans"}>
            <summary>{fund.plannedOpening?`${fund.plannedOpening.date} 开盘计划`:'次日计划'} <small>{last?.pending.length??0} 项</small></summary>
            {!!fund.reservedBuyBudget&&<p>已预留买入预算 {money(fund.reservedBuyBudget)} 元</p>}
            {!last?.pending.length && <p>{fund.plannedOpening?'本轮核对暂无合格委托。':'暂无次日计划。'}</p>}
            {last?.pending.map(p=><div className="fund-record" key={p.code}>
              {p.side}&#x3000;<StockQuoteLink code={p.code} name={p.name} inline/>{p.budget ? `\u3000${money(p.budget)} 元` : ''}
              {select&&<button type="button" className="fund-record__reference" aria-label={'引用计划 '+p.name}
                onClick={()=>select([p.signal,p.name,p.code,'计划'+p.side,p.reason].join(' '))}>为什么</button>}
              <FundOrderExplanation order={p}/>
            </div>)}
          </details>
          <FundOmissions key={path+"/omissions"} path={path} last={last??null} select={select}/>
          {workbench&&fund.research&&<details><summary>策略研究</summary>
            <p>最近十次结算中有效复盘 {fund.research.eligible} 次 · {fund.research.eligible<5?'积累样本中':!fund.research.activity?'等待经营记录':'已达到自动复核样本门槛'}</p>
            <p>五日组合对照 {fund.research.completed} 次，跑赢沪深300 {fund.research.leading} 次。区间可能重叠。</p>
            {fund.pilot&&<p>{fund.pilot.message}</p>}
            {simulation&&<details><summary>组合回测估算 · {fund.study?.start} 至 {fund.study?.through}</summary>
              <p>按信号排序，最多十只，次日开盘价估算。{fund.study?.coverage ? <>整手买入，按模拟盘费率另加单边滑点 0.05%，压力滑点 0.2%。复权等值持有，涨跌停为估算。历史风险身份未确认 {percent(fund.study.coverage.unknown/fund.study.coverage.bars)}，历史盘口不完整，开盘价为估算，不可用于升级。</> : '旧版估算，每边成本 0.1%，压力情形 0.2%，未核历史风险及涨跌停。'}</p>
              {Object.entries(simulation).map(([key,row])=><p key={key}>
                {key.startsWith('base')?'原版':'候选'}{key.endsWith('Stress')?'压力测试':''} · 累计 {percent(row.gain)} · 最大回撤 {percent(row.drawdown)} · 卖出 {row.exits} 笔 · 开盘缺价 {row.missingOpen} 次 · 沿用前价 {row.carriedMarks} 次
              </p>)}
            </details>}
            {fund.study&&<details><summary>历史信号对照 · 截至 {fund.study.through}</summary>
              <p>{bot.id==='spring_fund'?'收复幅度超过 0.5%':'量比至少 1.8'}。次日开盘到第五日收盘，按信号日等权，{fund.study.coverage?'候选全部被过滤计现金，缺报价无法比较的组和未到期信号不计。':'旧版空组计零。'}未扣费用，仅供研究。</p>
              {Object.entries(fund.study.study[bot.id.slice(0,-5)]??{}).map(([year,row])=>
                <p key={year}>{year} · {row.days} 日 · 原 {percent(row.base)} · 新 {percent(row.candidate)} · 缺数 {row.missing}</p>)}
            </details>}
            {fund.research.entries.slice(-30).reverse().map(row=><div className="fund-record" key={row.date}>
              <strong>{row.date} · {row.status}</strong>
              <p>{row.hypothesis}</p>
              <p>信号 {row.signals??'待核'} · 买入计划 {row.plans} · 未买 {row.omitted} · 未成交 {row.failed}</p>
              {row.excess!==null&&<p>五日超额 {percent(row.excess)}</p>}
              {row.questions.map(q=><p key={q}>{q}</p>)}
            </div>)}
          </details>}
          <details><summary>每日复盘</summary>
            <JournalDate label="每日复盘日期" dates={reviewDates} value={reviewDate}
              onChange={date=>{setExtraReview(undefined);setSelectedReviewDate(date);}}/>
            {!review&&(extraReview?.date===reviewDate&&extraReview.error?<p role="alert">暂时无法读取这一天的复盘。</p>:
              selectedReviewDate&&reviewNeedsFetch&&extraReview?.date!==reviewDate?<p role="status">正在读取复盘…</p>:<p>该日期暂无复盘。</p>)}
            {review&&<article key={review.date}>
              <b>{review.date}</b>
              {review.lines.map((line,i)=><p key={i}><StockTextLinks text={line}/></p>)}
              {review.details&&<details>
                <summary>复盘检查 · {review.details.checks.length} 项</summary>
                <small>策略版本 {review.details.version}</small>
                <dl className="fund-review__checks">
                  {review.details.checks.map(row=><div key={row.label}>
                    <dt>{row.label} <span>{row.state}</span></dt><dd>{row.detail}</dd>
                  </div>)}
                </dl>
                {review.details.focus&&<section>
                  <h4>{review.details.focus.title}</h4>
                  {!review.details.focus.observations.length&&<p>暂无可核对的个股记录。</p>}
                  {review.details.focus.observations.map(stock=><p key={stock.code}>
                    <StockQuoteLink name={stock.name} code={stock.code} inline/>
                    {Object.entries(stock.metrics).map(([label,value])=>
                      <span key={label}> · {label} {typeof value==='boolean'?(value?'是':'否'):value}</span>)}
                    <small> · {stock.source}</small>
                  </p>)}
                </section>}
                {!!review.details.thinking?.length&&<section>
                  <h4>主动思考</h4>
                  {review.details.thinking.map(finding=><p key={finding.id}>
                    <strong>{finding.title}</strong><br/><StockTextLinks text={finding.detail}/>
                  </p>)}
                </section>}
                {review.details.proposals.length>0&&<section>
                  <h4>改进提案</h4>
                  {review.details.proposals.map(proposal=><p key={proposal.id}>
                    <strong>{proposal.title}</strong> · {proposal.status}
                    <br />{proposal.days.join('、')}<br />{proposal.test}
                  </p>)}
                </section>}
              </details>}
            </article>}
          </details>
        </>}
    </>}
    {bot.id!=='advisor'&&fund&&!fund.replayThrough&&<details>
      <summary>回测数据</summary>
      {fund.lab?.study?.report&&fund.lab.study.report.version===fund.version
        ?<LabHeadline lab={fund.lab} version={fund.version}/>
        :<FundBacktestAccuracy ledgerKey={fund.backtestAccuracyKey}
          version={fund.version} originalVersion={fund.ruleTransitions?.[0]?.from} />}
    </details>}
  </section>;
}

export const periods = fundPerformancePeriods.filter(period=>period!=='今年以来');
type Period = typeof periods[number];
export function startOfPeriod(date:string, period:Period) {
  if(period==='历史以来')return '';
  const offset={'近1月':1,'近3月':3,'近半年':6,'近1年':12}[period];
  const end=new Date(date+'T00:00:00Z');
  const start=new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()-offset,1));
  const endOfMonth=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
  start.setUTCDate(Math.min(end.getUTCDate(),endOfMonth));
  return start.toISOString().slice(0,10);
}
function rate(current:number|null|undefined,base:number|null|undefined) {
  return current!=null&&base!=null&&base>0?(Math.abs(current-base)<.005?0:current/base-1):null;
}
type PerformancePoint={date:string;portfolio:number|null;reference:number|null};
const plotWidth=320, plotLeft=8, plotRight=312;
function plotX(i:number,count:number) {
  return count===1?plotRight:plotLeft+i*(plotRight-plotLeft)/(count-1);
}

// Keep pointer updates local so moving over a long history does not rebuild the two paths.
function PerformancePlot({botName,values,yAt,children}:{
  botName:string;values:PerformancePoint[];yAt:(n:number)=>number;children:ReactNode;
}) {
  const [cursor,setCursor]=useState<number|null>(null);
  const last=values.length-1;
  const point=cursor===null?undefined:values[cursor];
  const x=plotX(cursor??last,values.length);
  function inspect(event:PointerEvent<SVGSVGElement>){
    const box=event.currentTarget.getBoundingClientRect();
    if(!box.width)return;
    const px=(event.clientX-box.left)*plotWidth/box.width;
    const index=Math.round((px-plotLeft)*last/(plotRight-plotLeft));
    setCursor(Math.max(0,Math.min(last,index)));
  }
  return <div className="fund-plot">
    <svg viewBox="0 0 320 150" role="img" aria-label={botName+'与沪深300区间累计收益'} tabIndex={0}
      onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={()=>setCursor(null)}
      onPointerCancel={()=>setCursor(null)} onBlur={()=>setCursor(null)}
      onFocus={event=>{if(event.currentTarget.matches(':focus-visible'))setCursor(i=>i??last);}}
      onKeyDown={event=>{
        const i=cursor??last;
        switch(event.key){
          case 'ArrowLeft':setCursor(Math.max(0,i-1));break;
          case 'ArrowRight':setCursor(Math.min(last,i+1));break;
          case 'Home':setCursor(0);break;
          case 'End':setCursor(last);break;
          case 'Escape':setCursor(null);break;
          default:return;
        }
        event.preventDefault();
      }}>
      {children}
      {point&&<g pointerEvents="none">
        <line x1={x} x2={x} y1="12" y2="138" stroke="currentColor" strokeDasharray="2 2" opacity=".5"/>
        {point.reference!==null&&<circle cx={x} cy={yAt(point.reference)} r="3" fill="#557ec3" stroke="var(--color-card)"/>}
        {point.portfolio!==null&&<circle cx={x} cy={yAt(point.portfolio)} r="3" fill="var(--fund-portfolio-color)" stroke="var(--color-card)"/>}
      </g>}
    </svg>
    {point&&<div role="tooltip" className="fund-plot__tip" style={x<plotWidth/2?{right:'1%'}:{left:'1%'}}>
      <strong>{point.date}</strong>
      <div><span>{botName}</span><b>{percent(point.portfolio)}</b></div>
      <div><span>沪深300</span><b>{percent(point.reference)}</b></div>
    </div>}
  </div>;
}
function FundPerformance({fund,botName,select,defaultPeriod='历史以来'}:{
  fund:Fund;botName:string;select?:((label:string)=>void)|undefined;defaultPeriod?:typeof fundPerformancePeriods[number]|undefined;
}) {
  const [selectedPeriod,setPeriod]=useState<Period>();
  const period=selectedPeriod??(defaultPeriod==='今年以来'?'历史以来':defaultPeriod);
  const current=fund.last;
  const equity=current?current.equity:fund.initial;
  const nav=fund.fundNetAssetValue===undefined?(equity==null?null:equity/fund.initial):fund.fundNetAssetValue;
  const positions=current?.positions??[];
  const marketValue=positions.some(row=>row.close===null)?null:
    positions.reduce((total,row)=>total+row.shares*(row.close??0),0);
  // Use the same endpoint as the account card, including after a pause/resume response.
  const history=current?fund.curve.filter(row=>row.date<current.date):[];
  const curve=current?[...history,{date:current.date,equity}]:[];
  const prior=history.at(-1);
  const daily=current?rate(equity,prior?prior.equity:fund.initial):null;
  const yearStart=current?current.date.slice(0,4)+'-01-01':'';
  const yearBase=history.findLast(row=>row.date<yearStart);
  const ytd=current?rate(equity,yearBase?yearBase.equity:fund.initial):null;
  const cutoff=current?startOfPeriod(current.date,period):'';
  const anchor=history.findLast(row=>row.date<=cutoff);
  const slice=anchor?curve.slice(curve.indexOf(anchor)):curve;
  const base=anchor?anchor.equity:fund.initial;
  const benchmark=new Map((fund.benchmark??[]).map(row=>[row.date,row]));
  const baseDate=anchor?.date??fund.benchmarkBaseDate??curve[0]?.date;
  const benchmarkAnchor=baseDate?benchmark.get(baseDate)?.close:undefined;
  const latestIndex=current?benchmark.get(current.date):undefined;
  const values=slice.map(row=>({date:row.date,portfolio:rate(row.equity,base),
    reference:rate(benchmark.get(row.date)?.close,benchmarkAnchor)}));
  const end=values.at(-1);
  const xAt=(i:number)=>plotX(i,values.length);
  const transitions=fund.ruleTransitions?.filter(entry=>entry.effectiveDay>=cutoff)??[];
  const points=values.flatMap(v=>[v.portfolio,v.reference].filter((n):n is number=>n!==null));
  const low=Math.min(0,...points);
  const high=Math.max(0,...points);
  const range=Math.max(high-low,0.001);
  const top=high===low?high+range/2:high;
  const yAt=(value:number)=>12+(top-value)*126/range;
  function line(key:'portfolio'|'reference') {
    let connected=false;
    return values.map((item,i)=>{
      const n=item[key];
      if(n===null){connected=false;return '';}
      const command=connected?'L':'M';connected=true;
      return command+xAt(i).toFixed(2)+' '+yAt(n).toFixed(2);
    }).join(' ');
  }
  return <>
    <div className="fund-stats fund-workbench-stats">
      <span>资产总额（元）<b>{equity==null?'待核':money(equity)}</b></span>
      <span>基金净值<b>{nav?.toFixed(4)??'—'}</b></span>
      <span>持仓市值（元）<b>{equity==null||marketValue===null?'—':money(marketValue)}</b></span>
      <span>现金余额（元）<b>{money(current?.cash??fund.initial)}</b></span>
      {!!current?.receivables?.length && <span>应收红利（元）<b>{money(current.receivables.reduce((sum,row)=>sum+row.amount,0))}</b></span>}
      <span title="按首个估值日至今的自然日间隔复合年化，首日按 1 天计算。短期折算波动较大。">平均年化收益率<b>{percent(fund.fundAnnualizedReturn??null)}</b></span>
      <span>今年累计收益<b>{percent(ytd)}</b></span>
      <span>当日涨跌<b>{percent(daily)}</b></span>
      <span>最大回撤<b>{percent(fund.drawdown)}</b></span>
    </div>
    {fund.lab&&<FundLabView lab={fund.lab} version={fund.version}/>}
    <section className="fund-performance">
      <h3>业绩曲线</h3>
      <div className="fund-periods" role="group" aria-label="业绩曲线区间">
        {periods.map(option=><button key={option} type="button" aria-pressed={period===option} onClick={()=>setPeriod(option)}>{option}</button>)}
      </div>
      {!end ? <p>等待首笔估值。</p> : <>
        <div className="fund-legend">
          <span>{botName}{fund.liveAsOf?' · '+shanghaiClock.format(new Date(fund.liveAsOf)):''}{equity===null?' · 待核':''}</span>
          <span>沪深300{end.reference===null?' · 暂无同期行情':latestIndex?.asOf?' · '+shanghaiClock.format(new Date(latestIndex.asOf)):''}</span>
        </div>
        <PerformancePlot key={period} botName={botName} values={values} yAt={yAt}>
          <path d="M8 12V138H312" fill="none" stroke="var(--color-line)"/>
          {transitions.map(entry=>{
            const index=values.findIndex(point=>point.date>=entry.effectiveDay);
            if(index<0)return null;
            const x=xAt(index);
            return <line key={entry.effectiveDay} x1={x} x2={x} y1="12" y2="138" stroke="currentColor" strokeDasharray="3 3" opacity=".5">
              <title>{entry.effectiveDay} 交易规则切换</title>
            </line>;
          })}
          <path d={line('reference')} fill="none" stroke="#557ec3" strokeWidth="2"/>
          <path d={line('portfolio')} fill="none" stroke="var(--fund-portfolio-color)" strokeWidth="2"/>
          {end.reference!==null&&<circle cx="312" cy={yAt(end.reference)} r="2.5" fill="#557ec3"/>}
          {end.portfolio!==null&&<circle cx="312" cy={yAt(end.portfolio)} r="2.5" fill="var(--fund-portfolio-color)"/>}
        </PerformancePlot>
        <div className="fund-period-caption"><span>{values.length>1?slice[0]?.date:'首日'}</span><span>{end.date}</span></div>
        <p>区间收益 {percent(end.portfolio)} · 沪深300 {percent(end.reference)}</p>
      </>}
      {transitions.length>0&&<p className="fund-period-caption">交易规则切换 · {transitions.map(entry=>entry.effectiveDay).join('、')}</p>}
    </section>
    {!!fund.corporateActions?.length && <details className="fund-positions">
      <summary>权益分派记录</summary>
      <table><thead><tr><th>证券与日期</th><th>股数</th><th>税前红利</th><th>状态</th></tr></thead>
        <tbody>{fund.corporateActions.map(event=><tr key={event.action.id+'/'+event.stage}>
          <td><StockQuoteLink name={event.action.code} code={event.action.code}/>
            <small>{event.date} · <a href={event.action.source} target="_blank" rel="noreferrer">公告</a></small></td>
          <td>{event.shares}</td><td>{event.stage.startsWith('shares-')?'—':money(event.amount)}</td>
          <td>{distributionLabel[event.stage]}</td>
        </tr>)}</tbody>
      </table>
    </details>}
    <section className="fund-positions">
      <h3>当前持仓</h3>
      {!current?.positions.length ? <p>暂无模拟持仓。</p> :
        <div className="fund-positions__scroll" role="region" aria-label="当前持仓明细" tabIndex={0}>
          <table className="fund-positions__table">
            <thead><tr>
              <th scope="col">股票</th><th scope="col">持股数</th><th scope="col">仓位</th>
              <th scope="col">持仓平均成本</th><th scope="col">现价</th><th scope="col">盈亏</th><th scope="col">趋势状态</th>
            </tr></thead>
            <tbody>{current.positions.map(position=>{
              const value=position.close===null?null:position.close*position.shares;
              const profit=rate(value,position.cost);
              const pnlClass=profit===null||profit===0?undefined:profit>0?'fund-pnl--gain':'fund-pnl--loss';
              return <tr key={position.code}>
                <th scope="row"><StockQuoteLink name={position.name} code={position.code}/>
                  {position.lockedDistributions?.map(lock=><small key={lock.action.id}>{lock.shares} 股待上市 · {lock.action.listingDate}</small>)}</th>
                <td>{position.shares.toLocaleString('zh-CN')} 股</td>
                <td>{equity&&value!==null?percent(value/equity):'—'}</td>
                <td>{sharePrice(position.shares>0?position.cost/position.shares:null)}</td>
                <td>{sharePrice(position.close)}</td>
                <td className={pnlClass}>{profit!==null&&profit>0?'+':''}{percent(profit)}</td>
                <td>{position.trend}{select&&<button type="button" className="fund-record__reference" aria-label={'引用持仓 '+position.name}
                  onClick={()=>select([current.date,position.name,position.code,'模拟持仓',position.shares+'股'].join(' '))}>引用</button>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
    </section>
  </>;
}
