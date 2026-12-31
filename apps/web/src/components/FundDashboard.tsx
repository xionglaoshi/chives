import {Fragment,createContext,useCallback,useContext,useEffect,useId,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {FundSignals} from './FundSignals';
import type {BotSummary,WaveStock,FundSignalProof} from '@chives/server/protocol';
import {formatStrategyComparison} from './strategyChecks';
import {desk} from './deskApi';
import {displayPeriod,periods,startOfPeriod} from './fundPeriods';
import {Decision,FundOrderExplanation,type Fund,type Trade} from './FundView';
import {StockQuoteLink,StockTextLinks} from './StockQuoteLink';
import './FundDashboard.css';

type Point=[string,number|null,number|null,number|null,number|null,number];
type Position=NonNullable<Fund['last']>['positions'][number]&{bought?:string};
type Day={date:string;equity:number|null;cash:number;gaps:string[];positions:Position[];review:string[]};
export type Pulse=Pick<Fund,'status'|'initial'|'days'|'drawdown'|'note'|'version'|'fundNetAssetValue'|'fundAnnualizedReturn'|'liveAsOf'>&{
  gap?:{from:string;to:string;count:number;resume?:string};partial?:string;
  dataChecks?:{distributionRevision:string;live:string;events:string;daily:string;issue:string;dailyIssue:string};
  minutePending?:boolean;minuteIssue?:string;series:Point[];daily:number|null;month:number|null;ytd:number|null;trades:number;through?:string;
  lastHeld?:string;many?:string;peakDate?:string;since?:string;absent:number;changes:string[];
  last:Day&{pending:NonNullable<Fund['last']>['pending'];next?:string;receivable:number}|null;
};
type Quote=(label:string)=>void;
type Maybe=number|null|undefined;
export const funds=(id:string,view:string)=>'funds/'+encodeURIComponent(id)+'?view='+view;
export const amount=(value:Maybe,precision=2)=>value==null||!Number.isFinite(value)?'—':value.toLocaleString('zh-CN',{minimumFractionDigits:precision,maximumFractionDigits:precision});
const pct=(value:Maybe)=>value==null?'—':(value>0?'+':'')+amount(value*100)+'%';
const tone=(value:Maybe)=>!value?'':value>0?'fd-up':'fd-down';
const rate=(value:Maybe,base:Maybe)=>value==null||!base?null:Math.abs(value/base-1)<1e-10?0:value/base-1;
const status={running:'运行中',new:'待启动',archived:'已归档',paused:'已暂停'};

// A fresh key never paints the preceding Bot, day or filter. Polls keep the current card visible.
export function useDeskView<T>(path:string,tick:number|string=0){
  const [result,set]=useState<{path:string;data?:T;error?:string}>();
  const [retry,refresh]=useState(0);
  useEffect(()=>{
    if(!path)return;
    let active=true;
    void desk<T>(path).then(data=>{if(active)set({path,data});}).catch((error:unknown)=>{
      if(active)set({path,error:error instanceof Error?error.message:'读取失败'});
    });
    return ()=>{active=false;};
  },[path,tick,retry]);
  const current=result?.path===path?result:undefined;
  return {data:current?.data,waiting:current?.error?<p className="fd-muted" role="alert">{current.error} <button className="fd-link" onClick={()=>refresh(x=>x+1)}>重试</button></p>
    :<p role="status" className="fd-muted">正在读取…</p>};
}
export function Overlay({title,close,children,actions,wide=false}:{title:string;close:()=>void;children:ReactNode;actions?:ReactNode;wide?:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  // Close before React detaches the dialog so the browser restores focus to its opener.
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>{el.close?.();};
  },[]);
  return createPortal(<dialog ref={dialog} aria-label={title} className={'fd fd-dialog'+(wide?' fd-wide':'')}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close();}} onClick={e=>{if(e.target===e.currentTarget)close();}}>
    <div className="fd-window" onClick={e=>e.stopPropagation()}>
      <header className="fd-bar"><h2>{title}</h2>{actions}<button className="fd-close" aria-label={'关闭'+title} onClick={close}>×</button></header>
      <div className="fd-body">{children}</div>
    </div>
  </dialog>,document.body);
}
export function Tabs<T extends string>({label,options,value,onChange,sub=false}:{label:string;options:readonly T[];value:T;onChange:(v:T)=>void;sub?:boolean}){
  return <nav className={sub?'fd-options':'fd-tabs'} aria-label={label}>{options.map(tab=><button key={tab}
    aria-pressed={value===tab} onClick={()=>onChange(tab)}>{tab}</button>)}</nav>;
}
export function Figures({data}:{data:Pulse}){
  return <div className="fd-figures">
    <div>基金净值<b>{amount(data.fundNetAssetValue,4)}</b></div>
    <div title="按首个估值日至今的自然日间隔复合年化">平均年化收益率<b className={tone(data.fundAnnualizedReturn)}>{pct(data.fundAnnualizedReturn)}</b></div>
    <div>近一月收益<b className={tone(data.month)}>{pct(data.month)}</b></div>
    <div>当日涨跌<b className={tone(data.daily)}>{pct(data.daily)}</b></div>
    <div>历史最大回撤<b>{data.drawdown==null?'—':amount(data.drawdown*100)+'%'}</b></div>
  </div>;
}
// One lazy daily series per open account view. The compact pulse stays sufficient until interaction.
type HistoryIndex=Pick<Pulse,'series'>&{activityDates:string[];reviewDates:string[]};
type Trend=ReturnType<typeof useDeskView<HistoryIndex>>&{request:()=>void};
const TrendContext=createContext<Trend|null>(null);
export function TrendScope({id,pulse,children}:{id:string;pulse:Pulse|undefined;children:ReactNode}){
  const [loadedFor,load]=useState('');
  const request=useCallback(()=>load(id),[id]);
  const trend=useDeskView<HistoryIndex>(pulse&&loadedFor===id?funds(id,'trend'):'',
    pulse?.liveAsOf?Date.parse(pulse.liveAsOf):pulse?.days);
  return <TrendContext.Provider value={{...trend,request}}>{children}</TrendContext.Provider>;
}
export function useTrend(needed=true){
  const trend=useContext(TrendContext);
  const request=trend?.request;
  useEffect(()=>{if(needed)request?.();},[needed,request]);
  if(!trend)throw new Error('业绩数据需要在当前账户范围内读取');
  return trend;
}

export function Curve({bot,data,inspect,exposure=!!inspect}:{exposure?:boolean;bot:Pick<BotSummary,'name'|'fundCards'>;
  data:Pick<Pulse,'initial'|'series'|'gap'|'changes'>;inspect?:(date:string)=>void}){
  const trend=useContext(TrendContext);
  const fill=useId();
  const period=bot.fundCards?.performancePeriod;
  const [range,change]=useState<typeof periods[number]>(displayPeriod(period));
  const [cursor,move]=useState<number>();
  const full=inspect?trend?.data:data,waiting=trend?.waiting,request=inspect?trend?.request:undefined;
  useEffect(()=>{if(range!=='历史以来')request?.();},[range,request]);
  const all=full?.series??data.series;
  const end=all.at(-1);
  if(!end)return <p className="fd-muted">首次估值后显示业绩曲线。</p>;
  const start=startOfPeriod(end[0],range);
  const baseIndex=range==='历史以来'?0:Math.max(0,all.findLastIndex(r=>r[0]<=start));
  const gap=data.gap&&(!data.gap.resume||start<data.gap.resume)?data.gap:undefined;
  const inGap=!!gap?.resume&&start>=gap.from;
  const days=all.slice(inGap&&gap?.resume?Math.max(0,all.findIndex(r=>r[0]===gap.resume)):baseIndex);
  const first=days[0]!,distance=end[5]-first[5];
  const insufficient=inGap&&days.length<2;
  const benchmark=first[2],principal=inGap?first[1]:range==='历史以来'||first[0]>start?data.initial:first[1];
  const points=days.map(r=>({row:r,f:rate(r[1],principal),b:rate(r[2],benchmark),x:distance?(r[5]-first[5])/distance:1}));
  const values=points.flatMap(p=>[p.f??0,p.b??0]);
  const top=Math.max(...values,0),bottom=Math.min(...values,0);
  const unit=Math.max(.0001,(top-bottom)/3);
  const magnitude=10**Math.floor(Math.log10(unit));
  const step=([1,2,2.5,4,5,10].find(n=>n*magnitude>=unit)??10)*magnitude;
  const low=Math.floor(bottom/step),high=Math.max(low+1,Math.ceil(top/step));
  const y=(v:number)=>7+86*(high-v/step)/(high-low);
  const coord=(i:number)=>points[i]!.x*800;
  const line=(key:'b'|'f')=>points.map((p,i)=>p[key]==null?'':(points[i-1]?.[key]==null||p.row[0]===gap?.resume?'M':'L')+coord(i)+','+y(p[key])).join('');
  const endPoint=points.at(-1)!;
  const nearest=(x:number)=>points.reduce((p,v)=>Math.abs(x-v.x)<Math.abs(x-p.x)?v:p);
  const fraction=(event:{currentTarget:HTMLDivElement;clientX:number})=>{
    const box=event.currentTarget.getBoundingClientRect();
    return box.width?Math.min(1,Math.max(0,(event.clientX-box.left)/box.width)):1;
  };
  const restart=gap?.resume?points.findIndex(p=>p.row[0]===gap.resume):-1;
  const missing=(x:number)=>restart>0&&x>points[restart-1]!.x+.5/distance&&x<points[restart]!.x-.5/distance;
  const hovered=cursor===undefined||missing(cursor)?undefined:nearest(cursor);
  const current=hovered??endPoint;
  const target=()=>inspect?.(current.row[0]);
  return <>
    <div className="fd-legend">
      <div><span><i/>{bot.name} <b className={tone(current.f)}>{insufficient?'—':pct(current.f)}</b></span>
      <span><i/>{benchmark?(current.b===null?'中证全指 · 待收盘':'中证全指全收益'):'中证全指 · 缺基准'} <b>{insufficient?'—':pct(current.b)}</b></span></div>
      <Tabs sub label="业绩区间" value={range} options={periods} onChange={v=>{move(undefined);change(v);}}/>
    </div>
    {range!=='历史以来'&&!full?waiting:insufficient?<p className="fd-muted">本区间有效记录不足，无法计算区间收益。</p>:
    <div className="fd-plot" tabIndex={0} role={inspect?'button':'group'} aria-label={'移动查看收益，左右键切换日期'+(inspect?'，回车回看当日':'')}
      onPointerEnter={request} onFocus={request}
      onPointerMove={e=>move(fraction(e))}
      onPointerLeave={()=>move(undefined)} onBlur={()=>move(undefined)}
      onKeyDown={e=>{
        if(inspect&&(e.key==='Enter'||e.key===' ')){e.preventDefault();target();}
        if(e.key==='Escape')move(undefined);
        if(e.key==='Home'||e.key==='End'){e.preventDefault();move(e.key==='Home'?0:1);}
        if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
          e.preventDefault();const i=points.indexOf(current)+(e.key==='ArrowLeft'?-1:1);
          move(points[Math.min(points.length-1,Math.max(0,i))]!.x);
        }
      }} onClick={e=>{
        // A tap may leave the plot before click, clearing the hover cursor.
        if(e.detail===0)target();
        else if(!missing(fraction(e))){
          if(inspect)inspect(nearest(fraction(e)).row[0]);
          else move(fraction(e));
        }
      }}>
      {Array.from({length:high-low+1},(_,i)=>i+low).map(n=><span key={n} style={{top:y(n*step)+'%'}} className={'fd-grid'+(n===0?' fd-zero':'')}>
        <small>{Number((100*n*step).toFixed(step<.01?2:1))}%</small></span>)}
      <svg viewBox="0 0 800 100" preserveAspectRatio="none" role="img" aria-label={bot.name+'与中证全指全收益区间累计收益'}>
        <defs><linearGradient id={fill} x1="0" x2="0" y1="0" y2="1"><stop stopColor="var(--rise)" stopOpacity=".13"/><stop offset="1" stopColor="var(--rise)" stopOpacity=".004"/></linearGradient></defs>
        {restart<1&&points.every(p=>p.f!=null)&&<path fill={`url(#${fill})`} d={line('f')+'L800,100 L0,100 Z'}/>}
        {(['b','f'] as const).map(k=><path key={k} d={line(k)} fill="none" vectorEffect="non-scaling-stroke"
          stroke={k==='f'?'var(--rise)':'var(--ref)'} strokeWidth={k==='f'?2.2:1.6} strokeLinecap="round" strokeLinejoin="round"/>)}
      </svg>
      {(['b','f'] as const).map(k=>current[k]!=null&&<i className="fd-dot" key={k} style={{left:current.x*100+'%',top:y(current[k])+'%',background:k==='f'?'var(--rise)':'var(--ref)'}}/>)}
      {hovered&&<><div className="fd-marker" style={{left:current.x*100+'%'}}/>
        <div className={current.x>.5?'fd-tooltip fd-before':'fd-tooltip'} role="status"
          style={{'--cursor':current.x*100+'%'} as React.CSSProperties}><strong>{current.row[0]}</strong>
          <span>{bot.name}&#x3000;{pct(current.f)}</span><span>中证全指全收益&#x3000;{pct(current.b)}</span>
          {exposure&&<span>仓位 {current.row[3]==null?'待核':current.row[3]+'%'}{current.row[4]!=null&&' · '+current.row[4]+' 只'}</span>}
          {!inspect&&<span>净值 {current.row[1]!=null?amount(current.row[1]/data.initial,4):'—'}</span>}
        </div></>}
      {data.changes.map(date=>{const p=points.find(v=>v.row[0]>=date);
        return p&&date>=first[0]?<i key={date} title={date+' 策略生效'} className="fd-transition" style={{left:p.x*100+'%'}}/>:null;
      })}
      {exposure&&<div className="fd-ribbon" aria-label="每日持仓比例">{days.map((r,i)=>{
        const width=(days[i+1]?.[5]??r[5]+1)-r[5],beforeGap=i===restart-1&&width>1;
        return <Fragment key={r[0]}>
          <i className={r[3]==null?'fd-unknown':undefined} style={{flexGrow:beforeGap?1:width,opacity:r[3]==null?1:r[3]/100}}/>
          {beforeGap&&<span style={{flexGrow:width-1}}/>}
        </Fragment>;
      })}</div>}
    </div>}
    {!insufficient&&<div className="fd-axis"><span>{first[0]}</span>{days.length>5&&!missing(.5)&&<span>{nearest(.5).row[0]}</span>}<span>{end[0]}</span></div>}
    {gap&&<p className="fd-fine" role="note">{gap.from}{gap.to!==gap.from?' 至 '+gap.to:''} · {gap.count} 个交易日无记录，不能判定为空仓。{inGap&&days.length>1?'收益从首个有记录的日期计算。':''}</p>}
    {insufficient?inspect&&<button className="fd-link" onClick={target}>查看 {end[0]} 记录 ↗</button>:
    exposure&&<footer className="fd-row fd-fine"><span>仓位 <i className="fd-scale"/> 0–100%{days.some(r=>r[3]==null)&&' · 斜纹为待核'}</span>
      {inspect&&<button className="fd-link" onClick={target}>点击曲线回看当日 ↗</button>}</footer>}
  </>;
}

export function useFundUpdates(id:string){
  const [tick,refresh]=useState(0);
  useEffect(()=>{
    let pending:number|undefined;
    const update=()=>{
      if(document.hidden||pending!=null)return;
      pending=window.setTimeout(()=>{pending=undefined;refresh(v=>v+1);},120);
    };
    const committed=(e:Event)=>{if((e as CustomEvent<string>).detail===id)update();};
    const timer=window.setInterval(update,60000);
    window.addEventListener('chives:fund-changed',committed);
    document.addEventListener('visibilitychange',update);
    window.addEventListener('online',update);
    return ()=>{
      window.clearInterval(timer);
      window.clearTimeout(pending);
      window.removeEventListener('chives:fund-changed',committed);
      document.removeEventListener('visibilitychange',update);
      window.removeEventListener('online',update);
    };
  },[id]);
  return {tick,refresh};
}

export function Holdings({day,pulse,inspect,select,id,tick=0}:{day:Day;id?:string;tick?:number;pulse?:Pulse;inspect?:(date:string)=>void;select?:Quote|undefined}){
  const {positions,equity:estate}=day;
  const [code,open]=useState('');
  const detail=useDeskView<Selection>(code&&id?funds(id,'selection&group=holding&q='+encodeURIComponent(code)):'',tick);
  const selected=detail.data?.rows.find(r=>r.code===code);
  const priced=(p:Position)=>p.close!=null&&p.close>0&&!day.gaps.some(reason=>reason.includes(p.code.slice(0,6)));
  const value=positions.some(p=>!priced(p))?null:positions.reduce((s,p)=>s+p.shares*p.close!,0);
  const weight=estate&&value!==null?value/estate*100:null;
  return <>
    <header className="fd-row"><h3>{pulse?'当前持仓':'当日持仓'} <em>{positions.length?positions.length+' 只':'空仓'}</em></h3>
      {pulse?.lastHeld&&!positions.length&&inspect&&<button className="fd-link" onClick={()=>inspect(pulse.lastHeld!)}>回看上次持仓 ›</button>}</header>
    <div className="fd-assets">
      <span className="fd-ring" title="股票仓位" style={{'--weight':(weight??0)+'%'} as CSSProperties}><b>{weight==null?'—':Math.round(weight)+'%'}</b></span>
      <div>持仓市值（元）<b>{amount(value)}</b></div><div>现金余额（元）<b>{amount(day.cash)}</b></div><div>资产总额（元）<b>{amount(estate)}</b></div>
    </div>
    {pulse?.last?.receivable?<p className="fd-muted">另有应收分红 {amount(pulse.last.receivable)} 元</p>:null}
    {!!day.gaps.length&&<p role="status">待补估值&#x3000;{day.gaps.join('、')}</p>}
    {positions.length>0&&<div className="fd-scroll"><table className="fd-table fd-positions">
      <thead><tr><th>股票</th><th>持股数 / 仓位</th><th>现价 / 成本价</th><th>总浮盈亏 / 收益率</th>{id&&<th aria-label="持仓依据"/>}</tr></thead>
      <tbody>{positions.map(p=>{
        const total=priced(p)?p.shares*p.close!:null;
        const profit=rate(total,p.cost),gain=total==null?null:total-p.cost;
        return <tr key={p.code}>
          <td><StockQuoteLink code={p.code} name={p.name}/>{p.bought&&<small>{p.bought} 买入</small>}
            {p.lockedDistributions?.map(d=><small key={d.action.id}>{d.shares} 股待上市 · {d.action.listingDate}</small>)}</td>
          <td title={p.shares+' 股'}>{p.shares.toLocaleString('zh-CN',{maximumFractionDigits:4})} 股<small>{total!=null&&estate?amount(total/estate*100,1)+'%':'—'}</small></td>
          <td>{amount(priced(p)?p.close:null)}<small>{amount(p.shares?p.cost/p.shares:null,4)}</small></td>
          <td className={tone(gain)}>{gain!=null&&gain>0?'+':''}{amount(gain)} 元<small>{pct(profit)}</small></td>
          {id&&<td><button className="fd-link" title={p.trend} onClick={()=>open(p.code)}>依据 ›</button></td>}
        </tr>;
      })}</tbody>
    </table></div>}
    {code&&id&&(selected?<Entry id={id} row={selected} group="holding" close={()=>open('')} select={select}/>:
      <Overlay title="持仓依据" close={()=>open('')}>{detail.data?'该股票已不在当前持仓中。':detail.waiting}</Overlay>)}
  </>;
}

type Item={proof?:FundSignalProof;code:string;name:string;category:string;date?:string;reason?:string;price?:number|null;change?:number|null;volumeRatio?:number|null;
  events?:string[];checks?:WaveStock['entryChecks'];evidence?:WaveStock['evidence'];basis?:number;profit?:number|null;times?:number;
  realizedPnl?:number;budget?:number;status?:string;shares?:number;signal?:string;side?:string};
const groups={research:'正在调研',plans:'计划买入',sell:'等待卖出',exits:'已卖出',trades:'调仓记录'};
export type Group=keyof typeof groups;
const filters={research:[],plans:['等待买点','已达买点','买入受限','待执行'],sell:['出现信号','退出信号','待卖出'],exits:['盈利','亏损'],trades:['买入','卖出','未成交']};
type Counts=Record<Group|'ordered'|'qualified',number>;
type Selection={date?:string;prepared?:string;planInfo?:string;gate?:string;complete:boolean;researchReady?:boolean;researchInfo?:string;touch?:boolean;total:number;rows:Item[];counts:Counts};
export type Brief={id:string;date:string;live:boolean;positions:number;counts:Counts;complete:boolean};
export function FundWelcome({id,name,brief,draft,ask}:{id:string;name:string;brief:Brief|undefined;draft:string;ask:(text:string)=>void}){
  const today=brief?.id===id?brief:undefined;
  const n=today?.counts;
  const questions=[
    today?.positions?'哪些持仓现在最需要关注？':'上一次清仓的原因是什么？',
    n?.plans?'哪些股票离买点最近，还缺什么信号？':'目前没有买入计划，哪些条件限制了入选？',
    '这一个月的收益和回撤主要来自哪些交易？'
  ];
  return <div className="fd fd-welcome">
    <div className="fd-brief">
      <header>{today?.date}&#x3000;{today?.live?'盘中速览':'经营速览'}</header>
      <h3>{name}</h3>
      {today&&n?<><p>{today.positions?'当前持有 '+today.positions+' 只股票。':'当前空仓。'}
        {n.sell?'有 '+n.sell+' 只股票等待卖出或减仓。':''}</p>
        <p>{today.complete&&n.research>0?'正在调研 '+n.research+' 只股票。':''}
          {n.plans?'有 '+n.plans+' 只股票出现买入信号或委托。':'暂无计划买入股票。'}
          {n.ordered?'其中 '+n.ordered+' 笔买单待执行。':''}</p></>:<p>可以问我选股理由、调仓时机和收益变化。</p>}
      {questions.map(text=><button key={text} onClick={()=>ask(draft?draft.trimEnd()+'\n'+text:text)} title="放入输入框，确认后发送">{text} <span>↗</span></button>)}
      <small>数据来自本机模拟账本 · 不连接真实券商</small>
    </div>
  </div>;
}
const emptyGroup:Record<Group,string>={research:'暂无正在调研的股票',plans:'暂无计划买入股票',
  sell:'暂无等待卖出股票',exits:'暂无已卖出股票',trades:'暂无调仓记录'};
const reasons={research:'达到策略观察条件，含持仓跟踪及重新观察的股票。',plans:'等待买点的股票尚未下单，已发出的买入计划优先显示。',
  sell:'已触发退出或减仓、尚待执行的持仓。',exits:'已清仓股票，盈亏按历次卖出合计，包含交易费用。',trades:'从首次模拟到最新经营，含部分成交和未成交记录。'};
function Deal({trade:t}:{trade:Trade&{realizedPnl?:number}}){
  return <article className="fd-entry">
    <b>{t.date}&#x3000;{t.name}&#x3000;{t.side} · {t.status}</b>
    {t.price!=null&&<p>{amount(t.shares,0)} 股 × {amount(t.price,4)} 元&#x3000;费用 {amount(t.cost)} 元
      {t.realizedPnl!=null&&<strong className={tone(t.realizedPnl)}>&#x3000;已实现 {amount(t.realizedPnl)} 元</strong>}</p>}
    <FundOrderExplanation order={t}/>
    {t.remainder&&<p>{t.remainder}</p>}
    {t.matching&&<small>申请 {t.matching.requestedShares} 股 · 参考价 {t.matching.referencePrice} 元 · 滑点 {t.matching.slippageBps} 基点</small>}
    <Decision value={t.matching?.draw??t.draw}/>
  </article>;
}
function Entry({row:r,group,close,select,id,stale=false}:{row:Item;group:Group|'holding';stale?:boolean;close:()=>void;select?:Quote|undefined;id:string}){
  const title=group==='holding'?'当前持仓':groups[group];
  if(r.proof)return <Overlay title={r.name+' · '+r.category} close={close}>
    <FundSignals stock={r} proof={r.proof} group={title} stale={stale}
      onQuote={select?value=>{close();select(value);}:undefined}/>
  </Overlay>;
  const m=r.evidence?.mechanicalMetrics;
  const data:[string,Maybe][]=[[m?.limitPrice?'触板日收盘':'股价',r.price],['涨停价',m?.limitPrice],['量比',r.volumeRatio],['五日高点',m?.high5??r.evidence?.recentHigh5],
    ['财务评分',r.evidence?.fscore],['上期评分',r.evidence?.previousFscore],['市净率',m?.pb],['盈利意外',r.evidence?.sue],
    ['预算（元）',r.budget],['已实现盈亏（元）',r.profit]];
  return <Overlay title={r.name+' · '+r.category} close={close}>
    <StockQuoteLink name={r.name} code={r.code}/>
    {group==='trades'?<Deal trade={r as Trade&Item}/>:<>
      <p>{r.reason||r.events?.join('、')||(group==='holding'?'当前持仓':reasons[group])}</p>
      <div className="fd-figures">{data.filter(([,v])=>v!=null).map(([label,v])=><div key={label}>{label}<b>{amount(v)}</b></div>)}</div>
      {r.checks?.map((check,i)=><div className="fd-entry" key={i}>
        <b>{check.label} · {check.passed==null?'待核':check.passed?'通过':'未通过'}</b>
        <p>{formatStrategyComparison(check)}</p></div>)}
      {group==='exits'&&<Ledger id={id} group="trades" initialSearch={r.code}/>}
    </>}
    {select&&<button className="fd-black" onClick={()=>{close();select(r.name+' '+r.code+' · '+title+' · '+(r.date??'')+' '+(r.reason??r.category));}}>在会话里引用</button>}
  </Overlay>;
}
export function Ledger({id,group,brief=false,tick=0,initialSearch='',update,select}:{id:string;group:Group;brief?:boolean;tick?:number;initialSearch?:string;
  update?:(c:Selection)=>void;select?:Quote|undefined}){
  const [page,go]=useState(0),[query,search]=useState(initialSearch),[filter,choose]=useState(''),[row,detail]=useState<Item>();
  const [q,commit]=useState(initialSearch);
  useEffect(()=>{if(q===query)return;const timer=setTimeout(()=>{go(0);commit(query);},200);return ()=>clearTimeout(timer);},[query,q]);
  const params=new URLSearchParams({group,brief:brief?'1':'0',page:String(page),q,filter});
  const {data,waiting}=useDeskView<Selection>(funds(id,'selection&'+params),tick);
  useEffect(()=>{if(data)update?.(data);},[data,update]);
  const touch=group==='research'&&data?.touch;
  const options=touch?['主板观察','范围外']:filters[group];
  const exit=group==='exits',trade=group==='trades',orders=group==='sell',plans=group==='plans',pages=Math.ceil((data?.total??0)/20);
  const current=row?.proof?data?.rows.find(x=>x.code===row.code):row;
  useEffect(()=>{if(data&&!brief&&page>0&&page>=pages)go(Math.max(0,pages-1));},[brief,page,pages,data]);
  return <>
    {!brief&&!!(data?.total||query||filter||q)&&<div className="fd-filter">
      <input type="search" placeholder="股票名称或代码" aria-label="筛选股票" value={query} onChange={e=>search(e.target.value)}/>
      {!!options.length&&<Tabs sub label="过滤记录" options={['全部',...options]} value={filter||'全部'}
        onChange={tag=>{choose(tag==='全部'?'':tag);go(0);}}/>}
      {data&&<small>共 {data.total} {trade?'笔':'只'}</small>}
    </div>}
    {!data?waiting:<>
      {data.prepared&&<p className="fd-fine">{data.prepared}</p>}
      {group==='research'&&data.researchInfo&&(!brief||data.prepared||data.researchReady===false)&&<p className="fd-fine">{data.researchInfo}</p>}
      {data.rows.length?<div className="fd-scroll"><table className="fd-table">
        <thead><tr><th>股票</th><th>{exit?'最后卖出':trade?'日期 / 方向':touch?'范围':'阶段'}</th>
          <th>{exit?'累计盈亏':trade?'成交价 / 股数':orders?'卖出信号':plans?'买入信号':touch?'触板日收盘':'参考股价'}</th>
          <th>{exit?'卖出次数':trade?'执行结果':touch?'最近触板':group==='research'?'观察日':'信号时点'}</th><th aria-label="查看"/></tr></thead>
        <tbody>{data.rows.map((r,i)=><tr key={i}>
          <td><StockQuoteLink name={r.name} code={r.code}/></td>
          <td>{trade||exit?r.date:<em className={['买入受限','范围外','仅跟踪'].includes(r.category)?'fd-limited':undefined}>{r.category}</em>}{trade&&<small>{r.side}</small>}{touch&&r.proof?.state&&r.category!=='范围外'&&<small>{r.proof.state}</small>}</td>
          <td>{exit?<span className={tone(r.profit)}>{amount(r.profit)}<small>{r.profit!=null&&r.basis?pct(r.profit/r.basis):r.category}</small></span>
            :trade?<>{r.price==null?'—':amount(r.price,4)}<small>{r.shares} 股</small></>
            :(plans||orders)&&r.proof?<><b>{r.proof.total?r.proof.hits+' / '+r.proof.total:'已委托'}</b>
              <small>{r.budget!=null?'预算 '+amount(r.budget):orders&&r.shares?amount(r.shares,0)+' 股':amount(r.price)+' 元'}</small></>:amount(r.price)}</td>
          <td>{exit?r.times+' 笔':trade?<>{r.status}{r.realizedPnl!=null&&<small className={tone(r.realizedPnl)}>{amount(r.realizedPnl)} 元</small>}</>:r.signal??r.date??data.date}</td>
          <td><button className="fd-link" onClick={()=>detail(r)}>{trade||exit?'明细':'依据'} ›</button></td>
        </tr>)}</tbody>
      </table></div>:<p className="fd-empty">{filter||q?'没有匹配的记录':plans&&data.planInfo?data.planInfo:!(data.researchReady??data.complete)&&group==='research'?'暂无调研记录':emptyGroup[group]}</p>}
      {pages>1&&!brief&&<div className="fd-pager"><button className="fd-btn" disabled={!page} onClick={()=>go(page-1)}>上一页</button>
        {page+1} / {pages}<button className="fd-btn" disabled={page+1>=pages} onClick={()=>go(page+1)}>下一页</button></div>}
    </>}
    {row&&<Entry id={id} row={current??row} stale={!current} group={group} close={()=>detail(undefined)} select={select}/>}
  </>;
}
function SelectionCard({id,tick,select,pulse,report}:{id:string;tick:number;select:Quote|undefined;pulse:Pulse|undefined;report:((v:Brief)=>void)|undefined}){
  const [group,choose]=useState<Group>('plans'),[latest,update]=useState<Selection>(),[more,show]=useState(false);
  const counts=latest?.counts;
  useEffect(()=>{
    if(pulse?.last&&latest&&report)report({id,date:pulse.last.date,live:!!pulse.liveAsOf,positions:pulse.last.positions.length,counts:latest.counts,complete:latest.researchReady??latest.complete});
  },[id,pulse,latest,report]);
  return <section className="fd-card">
    <header className="fd-row"><h3>策略选股</h3>
      <button className="fd-link" onClick={()=>show(true)}>查看全部 ›</button></header>
    <nav className="fd-tabs fd-groups" aria-label="按策略阶段查看股票">
      {(Object.keys(groups) as Group[]).map(key=><button key={key} aria-pressed={group===key} onClick={()=>choose(key)}>{groups[key]} <em>{latest&&key==='research'&&!(latest.researchReady??latest.complete)?(latest.counts.research?latest.counts.research+'+':'资料缺失'):counts?.[key]??'·'}</em></button>)}
    </nav>
    <Ledger key={group} id={id} group={group} brief update={update} tick={tick} select={select}/>
    {more&&<Overlay title={groups[group]} close={()=>show(false)}>
      <Ledger id={id} group={group} tick={tick} select={select?(label)=>{show(false);select(label);}:undefined}/>
    </Overlay>}
  </section>;
}
export function DayPicker({days,date,choose}:{days:string[];date:string;choose:(date:string)=>void}){
  const previous=days.findLast(day=>day<date),next=days.find(day=>day>date);
  return <div className="fd-filter">
    <button className="fd-btn" disabled={!previous} onClick={()=>previous&&choose(previous)}>‹ 上一条</button>
    {days.includes(date)?<select aria-label="选择日期" value={date} onChange={e=>choose(e.target.value)}>
      {days.slice().reverse().map(d=><option key={d}>{d}</option>)}
    </select>:<time dateTime={date}>{date}</time>}
    <button className="fd-btn" disabled={!next} onClick={()=>next&&choose(next)}>下一条 ›</button>
  </div>;
}
export function History({id,pulse,start,close}:{id:string;pulse:Pulse;start:string;close:()=>void}){
  const [selected,choose]=useState(start==='latest'?'':start);
  const list=useTrend();
  const dates=list.data?.activityDates??[];
  // A click on a quiet day still inspects that exact point on the complete curve.
  const date=selected||dates.at(-1);
  const {data,waiting}=useDeskView<Day&{trades:Trade[];activity?:string[]}>(date?funds(id,'day&date='+date):'');
  if(!date)return <Overlay title="历史回看" close={close}>{list.data?<p className="fd-empty">暂无历史记录</p>:list.waiting}</Overlay>;
  const notes=data?.activity??data?.review??[];
  return <Overlay title="历史回看" close={close}>
    <div className="fd-row"><DayPicker days={dates} date={date} choose={choose}/>
      <span className="fd-muted">净值 {amount(data?.equity==null?null:data.equity/pulse.initial,4)}</span></div>
    <div className="fd-filter">
      {pulse.lastHeld&&<button className="fd-link" onClick={()=>choose(pulse.lastHeld!)}>最近持仓日</button>}
      {pulse.peakDate&&<button className="fd-link" onClick={()=>choose(pulse.peakDate!)}>年内最高仓位</button>}
      {pulse.through&&list.data?.series.some(row=>row[0]===pulse.through)&&<button className="fd-link" onClick={()=>choose(pulse.through!)}>模拟交接日</button>}
    </div>
    {!data?waiting:<><section className="fd-card"><Holdings day={data}/></section>
      {!!data.trades.length&&<h3>当日调仓 · {data.trades.length} 笔</h3>}{data.trades.map((t,i)=><Deal key={i} trade={t}/>)}
      {!!notes.length&&<><h3>当日记录</h3>{notes.map((r,i)=><p key={i}><StockTextLinks text={r}/></p>)}</>}
    </>}
  </Overlay>;
}
const extra=['次日计划','运行信息','权益分派','历史选股与诊断'] as const;
function Distributions({id,revision}:{id:string;revision:string|number}){
  const {data,waiting}=useDeskView<NonNullable<Fund['corporateActions']>>(funds(id,'distributions'),revision);
  if(!data)return waiting;
  const labels={confirmed:'已确认应收',paid:'已到账','shares-pending':'送转待上市','shares-credited':'送转已到账'};
  return data.length?<>{data.map((r,i)=><article className="fd-entry" key={i}>
    <b>{r.date} · {r.action.code} · {labels[r.stage]}</b>
    <p>{r.shares} 股&#x3000;税前红利 {amount(r.amount)} 元&#x3000;{r.action.source}</p>
  </article>)}</>:<p className="fd-muted">暂无权益分派记录。</p>;
}
type DashboardProps={bot:BotSummary;select:Quote|undefined;diagnostics:ReactNode;
  report?:((v:Brief)=>void)|undefined;enter?:(()=>void)|undefined;roster?:((active:boolean)=>void)|undefined};
function Operations({bot,data,enter,roster,refresh}:Pick<DashboardProps,'bot'|'roster'>&{data:Pulse;enter:()=>void;refresh:()=>void}){
  const [busy,lock]=useState(false),[error,fail]=useState('');
  async function change(action:'pause'|'resume'|'archive'|'restore'|'clone'){
    if(busy)return;
    if(action==='archive'&&!window.confirm('归档后停止运行，保留持仓、资金和历史记录。'))return;
    if(action==='clone'&&!window.confirm('确认克隆'+bot.name+'？使用初始模拟资金 100 万元独立运行，可能产生模型用量。仅模拟，不连接券商。'))return;
    lock(true);fail('');
    try{
      const next=await desk<Pick<Pulse,'status'>>('funds/'+encodeURIComponent(bot.id),'PUT',{action});
      roster?.(next.status!=='archived');refresh();
      if(action==='restore'||action==='clone')enter();
    }catch(e){fail(e instanceof Error?e.message:'未能更新模拟账户。');}
    finally{lock(false);}
  }
  return <div className="fd-filter">
    {data.status==='new'?<button className="fd-black" disabled={busy} onClick={()=>void change('clone')}>克隆</button>:
      data.status==='archived'?<button className="fd-black" disabled={busy} onClick={()=>void change('restore')}>恢复账户</button>:<>
        <button className="fd-black" onClick={enter}>进入Bot</button>
        <button className="fd-btn" disabled={busy} onClick={()=>void change(data.status==='paused'?'resume':'pause')}>{data.status==='paused'?'恢复运行':'暂停运行'}</button>
        <button className="fd-btn" disabled={busy} onClick={()=>void change('archive')}>归档</button>
      </>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
export function FundDashboard({bot,select,diagnostics,report,enter,roster}:DashboardProps){
  const {tick,refresh}=useFundUpdates(bot.id);
  const {data,waiting}=useDeskView<Pulse>(funds(bot.id,'pulse'),tick);
  const [date,inspect]=useState(''),[tab,switchTab]=useState<typeof extra[number]>(extra[0]);
  const day=data?.last;
  return <div className="fd fd-dashboard" role="region" aria-label={bot.name+'模拟账户'}>
    <header className="fd-row fd-identity"><h2>{bot.name}</h2>{data&&<em>{status[data.status]}</em>}
      <span className="fd-muted">{day?.date} {data?.liveAsOf?new Date(data.liveAsOf).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'}):day?'收盘':''}</span>
      {day&&<button className="fd-btn" onClick={()=>inspect('latest')}>历史回看 ↗</button>}</header>
    {!data?waiting:<TrendScope key={bot.id} id={bot.id} pulse={data}>
      {enter&&<Operations bot={bot} data={data} enter={enter} roster={roster} refresh={()=>refresh(v=>v+1)}/>}
      {(data.dataChecks?.issue||data.dataChecks?.dailyIssue)&&<p className="fd-muted" role="status">
        {data.dataChecks.issue||data.dataChecks.dailyIssue}，详见「更多信息 → 运行信息」。</p>}
      {data.minuteIssue&&<p className="fd-muted" role="status">{data.minuteIssue}，系统将重试，缺少依据时不成交。</p>}
      {data.status!=='running'&&data.note&&<p className="fd-muted">{data.minutePending?'点击恢复运行即可开始分钟模拟。':data.note}</p>}
      <section className="fd-card fd-main" aria-label="业绩曲线"><Figures data={data}/><Curve bot={bot} data={data} inspect={inspect}/></section>
      {day&&<section className="fd-card"><Holdings id={bot.id} tick={tick} day={day} pulse={data} inspect={inspect} select={select}/></section>}
      {date&&<History id={bot.id} pulse={data} start={date} close={()=>inspect('')}/>}
    </TrendScope>}
    <SelectionCard key={'selection/'+bot.id} id={bot.id} tick={tick} select={select} pulse={data} report={report}/>
    <section className="fd-card">
      <h3>更多信息</h3><Tabs label="更多信息" value={tab} options={extra} onChange={switchTab}/>
      {tab==='次日计划'&&(day?.pending.length?<>{day.next&&<p>{day.next} 开盘</p>}{day.pending.map((o,i)=>
        <article className="fd-entry" key={i}><b>{o.side} · {o.name} {o.code}</b>{select&&<button className="fd-link" aria-label={'引用'+o.name+'计划'} onClick={()=>select(o.name+' '+o.code+' · '+o.reason)}>&#x3000;引用计划</button>}<FundOrderExplanation order={o}/></article>)}</>
        :<p className="fd-muted">暂无待执行委托。</p>)}
      {tab==='运行信息'&&data&&<p className="fd-muted">{data.partial&&data.partial+' 仅覆盖部分交易时段。'}{data.note}&#x3000;{data.days} 个估值日&#x3000;今年累计收益 {pct(data.ytd)}&#x3000;调仓 {data.trades} 笔&#x3000;策略变更 {data.changes.length} 次</p>}
      {tab==='运行信息'&&data?.dataChecks&&<div className="fd-fine" aria-label="工作台数据核对">
        <p className="fd-row"><span>净值、持仓与买卖信号</span><span>{data.dataChecks.live}</span></p>
        <p className="fd-row"><span>委托与调仓记录</span><span>{data.dataChecks.events}</span></p>
        <p className="fd-row"><span>调研、权益分派与历史资料</span><span>{data.dataChecks.daily}</span></p>
      </div>}
      {tab==='权益分派'&&<Distributions id={bot.id} revision={data?.dataChecks?.distributionRevision??data?.days??0}/>}
      {tab==='历史选股与诊断'&&<div className="fund-strategy-detail">{diagnostics}</div>}
    </section>
  </div>;
}
