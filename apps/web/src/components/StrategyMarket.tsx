import {FundDashboard,type Brief} from './FundDashboard';
import {isFundBot} from '@chives/server/protocol';
import {PublicMarket} from './PublicMarket';
import {useEffect,useRef,useState} from 'react';
import type {BotSummary,StrategyBoardStage,StrategyDiagnosis,StrategyWorkbenchBoard,WaveDiagnosis,WaveStock} from '@chives/server/protocol';
import {BotInfoPanel} from './BotInfoPanel';
import {WaveDiagnosisView,WaveReview,WaveStockDetail,waveFilters,wavePhase,waveStageRows,type WaveBoardPayload} from './Surge';
import {StockQuoteLink} from './StockQuoteLink';
import {workbenchStageLabels} from './strategyBoardStages';
import {desk} from './deskApi';
import {useSecuritySearch} from './useSecuritySearch';
import {askAiPrompts,fillAskPrompt} from '../utils/askAiPrompts';
import {formatStrategyComparison} from './strategyChecks';
import {useStrategyCatalog} from './strategyCatalog';
import './StrategyMarket.css';

const marketPath=(id?:string)=>'#/bots/market'+(id?'/'+encodeURIComponent(id):'');

export {BotManagement as StrategyManagement} from './BotManagement';

type InfoProps=Parameters<typeof BotInfoPanel>[0];
function FundMarketTasks({botId}:{botId:string}){
  type OperatingReport={status:'new'|'running'|'paused'|'archived';note?:string;
    last?:{date:string;pending:unknown[]}|null;plannedOpening?:{date:string}};
  const [report,setReport]=useState<OperatingReport|null>();
  useEffect(()=>{
    let active=true;
    void desk<OperatingReport>('funds/'+encodeURIComponent(botId)).then(value=>{if(active)setReport(value);})
      .catch(()=>{if(active)setReport(null);});
    return ()=>{active=false;};
  },[botId]);
  const date=report?.plannedOpening?.date;
  return <section className="bot-profile__section" aria-label="自动经营">
    <h2 className="bot-profile__section-title">自动经营</h2>
    {report===undefined?<p role="status">正在读取模拟账户…</p>:report===null?<p>模拟账户暂不可读。</p>:
      report.status==='new'?<p>克隆后开始按策略经营模拟账户。</p>:<>
        <p>{report.status==='paused'?'已暂停':report.status==='archived'?'已归档':report.note??'运行中'}</p>
        {report.last&&<p>{date?date+' 开盘计划':'待执行委托'} · {report.last.pending.length} 项</p>}
      </>}
  </section>;
}

type OpenFundConversation=(target:{botId:string;draft?:string;askFile?:File;reference?:string})=>void;

export function FundWorkbench({bot,open,enter,roster,report}:{
  report?:(v:Brief)=>void;
  bot:BotSummary;open:OpenFundConversation;enter?:()=>void;roster?:(active:boolean)=>void;
}){
  const canChat=bot.hired!==false;
  const select=(reference:string)=>open({botId:bot.id,reference});
  return <FundDashboard key={bot.id} bot={bot} report={report} enter={enter} roster={roster} select={canChat?select:undefined}
    diagnostics={<StrategyBoard bot={bot} open={open} canChat={canChat}/>}/>;
}

export function StrategyMarket({bots,market,detail,onEnter,onRoster,open,...info}:Omit<InfoProps,'bot'|'memoryRevision'|'marketTasks'|'strategy'> & {
  bots:BotSummary[];market:boolean;detail?:string|undefined;onEnter:(id:string)=>void;onRoster:(id:string,hired:boolean)=>void;
  open:OpenFundConversation;
}){
  const publicRoute=market&&detail?/^(u_[a-f0-9]{32}\/[a-z][a-z0-9_]{0,31})(?:\/([0-9a-f]{64}))?$/.exec(detail):null;
  const publicId=publicRoute?.[1];
  const publicVersion=publicRoute?.[2];
  const lineageId=market&&detail?/^lineage\/(u_[a-f0-9]{32}\/[a-z][a-z0-9_]{0,31})$/.exec(detail)?.[1]:undefined;
  const creatorId=market&&detail?/^creator\/(u_[a-f0-9]{32})$/.exec(detail)?.[1]:undefined;
  const holdingCode=market&&detail?/^holding\/([A-Za-z0-9._:-]{1,28})$/.exec(detail)?.[1]:undefined;
  const {rows,loading,error}=useStrategyCatalog(Boolean(detail&&!publicId&&!lineageId&&!creatorId&&!holdingCode));
  const strategy=rows.find(row=>row.botId===detail);
  const bot=bots.find(item=>item.id===detail&&!item.trashed);
  if(!detail||publicId||lineageId||creatorId||holdingCode)return <PublicMarket key={market?'market':'race'} publicId={publicId} publicVersion={publicVersion} lineageId={lineageId} creatorId={creatorId} holdingCode={holdingCode} askAdvisor={draft=>open({botId:'advisor',draft})} race={!market} enter={onEnter} accounts={bots.filter(b=>isFundBot(b)&&!b.trashed).map(b=>({id:b.id,name:b.name,archived:b.hired===false,href:marketPath(b.id)}))}/>;
  return <section className="fund-market strategy-market">
    {market&&error&&<p role="alert">{error}</p>}
    {market&&detail&&!error&&(strategy&&bot?<div className="strategy-market__detail">
      <a href={marketPath()}>‹ 全部基金经理</a>
      <BotInfoPanel key={bot.id} bot={bot} strategy={strategy} marketTasks={<FundMarketTasks botId={bot.id}/>} {...info}/>
      <section className="strategy-market__workbench" aria-label="Bot工作台">
        <FundWorkbench key={bot.id} bot={bot} open={open} enter={()=>onEnter(bot.id)}
          roster={hired=>onRoster(bot.id,hired)}/>
      </section>
    </div>:loading||(strategy&&!bots.length)?<p role="status">正在读取 Bot 资料…</p>:
      <p role="status">没有找到这个基金经理。<a href={marketPath()}>返回 Bot市场</a></p>)}
  </section>;
}

type LegacyBoard=Omit<StrategyWorkbenchBoard,'stocks'|'stageCounts'|'priorDate'|'accountDate'> & {
  stocks:WaveStock[];counts:Record<string,number>;
};
type Board=StrategyWorkbenchBoard|LegacyBoard;
const legacyStates:Partial<Record<StrategyBoardStage,string>>={watch:'观察',qualified:'可买入',risk:'策略退出'};
function stageCount(board:Board|undefined,stage:StrategyBoardStage){
  if(!board)return null;
  if('stageCounts' in board)return board.stageCounts[stage];
  const key=legacyStates[stage];
  return key?board.counts[key]??null:null;
}
const rate=(value:number)=>((value>=0?'+':'')+(value*100).toFixed(2)+'%');

function TechnicalEvidence({id,stock}:{id:string;stock:WaveStock}){
  const e=stock.evidence;
  const anchorLabels:Record<string,string>={turtle:'信号参考保护位',squeeze:'信号日上轨',pullback:'信号日低点',
    bollinger:'两日保护低点',spring:'信号日低点',gap:'昨日最高',nr7:'窄幅日最低',momentum:'120 日均线',
    lowvol:'120 日均线',reversal:'前五日最低',ma:'20 日均线',volume:'信号日最低'};
  const targetLabels:Record<string,string>={turtle:'20 日通道下沿',squeeze:'布林中轨',pullback:'20 日均线',
    bollinger:'布林中轨',spring:'原通道上沿',gap:'信号日最高',nr7:'窄幅日最高',reversal:'10 日均线',volume:'信号日最高'};
  const rankLabels:Record<string,string>={momentum:'市场动量分位',lowvol:'市场低波分位',reversal:'市场弱势分位'};
  const anchor=e?.anchor, target=e?.target, rank=e?.score;
  const volume=stock.volumeRatio;
  const parts=[
    rankLabels[id]&&rank!=null?`${rankLabels[id]} ${(-rank*100).toFixed(1)}%`:null,
    anchorLabels[id]&&anchor!=null?`${anchorLabels[id]} ${anchor.toFixed(2)}`:null,
    targetLabels[id]&&target!=null?`${targetLabels[id]} ${target.toFixed(2)}`:null,
    volume!=null?`量比 ${volume.toFixed(2)}`:null,
  ].filter(Boolean);
  return parts.length?parts.map(part=><small key={part}>{part}</small>):'—';
}
const fscoreLabels={
  positiveRoa:'ROA 为正',positiveCfo:'经营现金流为正',roaImproved:'ROA 同比改善',cfoExceedsProfit:'现金流覆盖利润',
  leverageReduced:'长期负债率下降',liquidityImproved:'流动比率上升',noEquityIssuance:'无新股融资',
  marginImproved:'毛利率上升',turnoverImproved:'资产周转率上升',
};

function FScoreBreakdown({evidence}:{evidence:NonNullable<WaveStock['evidence']>}){
  return <>
    {evidence.fscore==null?'总分待核':`${evidence.fscore}/9 分`}
    <small>{evidence.previousFscore==null?'上期总分待核':`上期 ${evidence.previousFscore} 分`}</small>
    {evidence.pbSectorPct!=null&&<small>行业 PB 低位 {(100*evidence.pbSectorPct).toFixed(1)}%</small>}
    {evidence.mechanicalMetrics?.dd252!=null&&<small>距一年高点低 {(100*evidence.mechanicalMetrics.dd252).toFixed(1)}%</small>}
    {evidence.mechanicalMetrics?.return60!=null&&<small>近60日 {rate(evidence.mechanicalMetrics.return60)}</small>}
    {evidence.fscoreChecks&&<details className="strategy-board__fscore">
      <summary>九项评分</summary>
      <dl>{Object.entries(fscoreLabels).map(([key,label])=>{
        const passed=evidence.fscoreChecks?.[key];
        return <div key={key}><dt>{label}</dt><dd>{passed==null?'待核':passed?'1 分':'0 分'}</dd></div>;
      })}</dl>
    </details>}
  </>;
}

function EarningsBreakdown({evidence}:{evidence:NonNullable<WaveStock['evidence']>}){
  return <>
    {evidence.sue==null?'盈利惊喜待核':`SUE ${evidence.sue.toFixed(2)}`}
    <small>{evidence.reportPeriod} · 单季每股收益 {evidence.quarterEps?.toFixed(2)??'待核'} 元</small>
    <small>{evidence.publishedAt?`公开记录 ${evidence.publishedAt.slice(0,16).replace('T',' ')}`:'公开时点待核'}</small>
    {evidence.announcementRank!=null&&<small>同批前 {(100*evidence.announcementRank).toFixed(1)}% · {evidence.announcementSample} 份</small>}
    {Object.entries(evidence.earningsCorrections??{}).map(([period,correction])=>
      <small key={period}>{period} 财报更正 · SUE {correction.sue.toFixed(2)}</small>)}
  </>;
}

function ValueBreakdown({evidence}:{evidence:NonNullable<WaveStock['evidence']>}){
  const {pePct,pbPct,valueProfitChange,valueRepaired,valueRisk,valueTrendConfirmed,valueHasFiveYears}=evidence;
  const hasValuations=pePct!=null&&pbPct!=null;
  return <>
    {hasValuations?`PE 前 ${(pePct*100).toFixed(1)}% · PB 前 ${(pbPct*100).toFixed(1)}%`
      :valueHasFiveYears?'双估值待核':'上市交易记录不足五年'}
    {hasValuations&&<small>近五年覆盖 {evidence.valuationVerifiedDays}/{evidence.valuationExpectedDays} 个交易日</small>}
    {valueProfitChange!=null&&<small>滚动归母净利润同比 {(valueProfitChange*100).toFixed(1)}%</small>}
    {valueRisk?<small>财务恶化达到退出条件</small>:valueRepaired?<small>PE 和 PB 均已修复至中位</small>
      :hasValuations&&<small>{valueTrendConfirmed?'连续三日站上 MA20':'等待价格企稳'}</small>}
  </>;
}

const conditionStages=['股票池','观察','买入','退出'] as const;

function ConditionBreakdown({report}:{report:StrategyDiagnosis}){
  const values=report.stocks[0]?.conditionValues;
  if(!values)return <p>{report.date} · 该证券没有可核验的策略输入。</p>;
  const source=report.stocks[0]?.evidence?.source;
  return <>
    <p className="strategy-diagnosis__date">{report.date} · {!report.stocks[0]?.events.length?'尚无信号':report.stocks[0].events.join('、')}</p>
    <p className="strategy-diagnosis__date">价格指标使用复权日线。持仓期限和入场保护价以账户记录为准。</p>
    {source&&<p className="strategy-diagnosis__date">{source}</p>}
    {report.coverage?.status==='missing'&&<p className="strategy-diagnosis__date">
      整体数据覆盖待核（{report.coverage.valid}/{report.coverage.expected}），暂不发出买入信号。
    </p>}
    {conditionStages.map(stage=>{
      const checks=report.criteria.flatMap((criterion,index)=>criterion.stage===stage?[{criterion,value:values[index]}]:[]);
      if(!checks.length)return null;
      return <section key={stage}><h3>{stage}</h3><ul>
        {checks.map(({criterion,value},index)=>{
          const [passed,actual,threshold]=value??[null,null,null];
          const comparison = formatStrategyComparison({operator:criterion.operator,actual,threshold});
          return <li key={index}>
            <span>{criterion.label}
              {comparison&&<small>{comparison}</small>}
            </span>
            <span className={'strategy-diagnosis__status'+(passed===true?' is-met':'')}>{passed===null?'缺少数据':passed?'满足':'未满足'}</span>
          </li>;
        })}
      </ul></section>;
    })}
  </>;
}

export function StrategyBoard({bot,open,canChat=true}:{
  bot:Pick<BotSummary,'id'|'name'|'fundBoard'|'fundCards'>;open:OpenFundConversation;canChat?:boolean;
}){
  const wave=bot.fundBoard?bot.fundBoard==='official-wave':bot.id==='wave_fund';
  const {rows,error:catalogError}=useStrategyCatalog(!wave);
  const [waveResponse,setWaveResponse]=useState<{key:string;data:WaveBoardPayload}>();
  const [review,setReview]=useState(false);
  const [waveFilter,setWaveFilter]=useState('');
  const [waveDiagnosis,setWaveDiagnosis]=useState<WaveDiagnosis|null>();
  const spec=rows.find(row=>row.botId===bot.id);
  const [waiting,setWaiting]=useState<{key:string;source:'daily'|'calendar'|'activity'}>();
  const [lastBoard,setLastBoard]=useState<{key:string;scope:string;board:Board}>();
  const [day,setDay]=useState('');
  const [compare,enableComparison]=useState(false);
  const [selectedStage,setStage]=useState<StrategyBoardStage>();
  const stage=selectedStage??bot.fundCards?.boardStage??'watch';
  const [query,setQuery]=useState('');
  const [page,setPage]=useState(0);
  const [refresh,setRefresh]=useState(0);
  const [failure,setFailure]=useState<{key:string;message:string}>();
  const detail=useRef<HTMLDialogElement>(null);
  const [diagnosis,setDiagnosis]=useState<{stock:{code:string;name:string};date?:string;waveStock?:WaveStock}>();
  const [diagnosisReport,setDiagnosisReport]=useState<StrategyDiagnosis>();
  const [diagnosisError,setDiagnosisError]=useState('');
  const search=new URLSearchParams({stage,state:legacyStates[stage]??stage,q:query,page:String(page),activity:'1'});
  if(day)search.set('date',day);
  if(!compare)search.set('storedPrior','1');
  const wavePath='surge?activity=1'+(day?'&date='+day:'');
  const waveKey=wavePath+'#'+refresh;
  const boardPath=!wave&&spec?'strategy-board/'+spec.id+'?'+search:'';
  const boardKey=(wave?wavePath:boardPath)+'#'+refresh;
  const boardScope=(spec?.id??'')+'/'+day;
  const wavePayload=waveResponse?.key===waveKey?waveResponse.data:undefined;
  const waveRows=wavePayload?waveStageRows(wavePayload):undefined;
  const waveDay=wavePayload&&'stocks' in wavePayload.board?wavePayload.board:undefined;
  const waveStocks=waveRows?.[stage].filter(stock=>
    (!waveFilter||waveFilters[waveFilter]?.(stock))&&
    (stock.name+stock.code).toUpperCase().includes(query.normalize('NFKC').trim().toUpperCase()))??[];
  const waveBoard:LegacyBoard|undefined=waveDay?{date:waveDay.date,dates:wavePayload!.dates,
    version:waveDay.version,coverage:waveDay.coverage,counts:{},total:waveStocks.length,
    stocks:waveStocks.slice(page*40,(page+1)*40)}:undefined;
  const overview=wave?waveBoard:lastBoard?.scope===boardScope?lastBoard.board:undefined;
  const {cards:defaults,metric}=workbenchStageLabels(wave?'zhushenglang':spec?.executor??spec?.id??'');
  const cards=bot.fundCards?.layout?.map(card=>({...defaults.find(d=>d.id===card.id)!,...card}))??defaults;
  const automaticStage=selectedStage===undefined&&!query&&!page;
  const stageOrder=cards.map(card=>card.id).join(',');
  const selectedCard=cards.find(card=>card.id===stage)??cards[0]!;
  const description=overview&&'stageCounts' in overview&&stage==='exited'
    ?'截至所选日期已卖清且未重新持有的股票。按最近一次卖清日期排列，部分减仓不计入。'
    :overview?.carried&&stage==='tracking'?'近12个月曾入围或财务已改善的股票，按原筛选日保留依据，需重新核对价格。'
    :overview?.carried&&stage==='watch'?'近12个月曾通过初筛的股票。评分和估值分位取自标注的观察日。'
    :selectedCard.description;
  const board=wave?waveBoard:lastBoard?.key===boardKey?lastBoard.board:undefined;
  const available=(wave?wavePayload?.dates??waveResponse?.data.dates:lastBoard?.board.dates)??[];
  const replaySignals=lastBoard?.board.replaySignals;
  const latestScreen=!wave&&!day&&replaySignals?Object.keys(replaySignals).sort().at(-1):undefined;
  const error=(!wave&&catalogError)||(failure?.key===boardKey?failure.message:'');
  const canDiagnose=wave||Boolean(spec?.diagnostics||spec?.mechanical||spec?.composite||spec?.nativeParameters);
  const lookup=query.normalize('NFKC').trim().toUpperCase();
  const directory=useSecuritySearch(canDiagnose&&!!lookup,lookup,true);
  const diagnosticTarget=(waveDay?.stocks??board?.stocks)?.find(stock=>stock.code===lookup||stock.name.toUpperCase()===lookup)
    ??directory.exact??(/^\d{6}\.(SH|SZ|BJ)$/.test(lookup)?{code:lookup,name:lookup}:undefined);
  useEffect(()=>{
    if(!wave)return;
    let active=true;
    const read=()=>void desk<WaveBoardPayload>(wavePath).then(data=>{
      if(active){setWaveResponse({key:waveKey,data});setFailure(undefined);}
    }).catch((reason:Error)=>{if(active)setFailure({key:waveKey,message:reason.message});});
    read();
    const timer=window.setInterval(read,60000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[wave,wavePath,waveKey]);
  useEffect(()=>{
    if(!boardPath)return;
    let active=true;
    let retry:number|undefined;
    void desk<Board|{waiting:'daily'|'calendar'|'activity'}>(boardPath).then(value=>{
      if(!active)return;
      setFailure(undefined);
      if('waiting' in value){
        setLastBoard(undefined);
        setWaiting({key:boardKey,source:value.waiting});
        if(value.waiting!=='activity')retry=window.setTimeout(()=>setRefresh(n=>n+1),30000);
        return;
      }
      setWaiting(undefined);
      // A new date can have trades but no watchlist. Open a populated stage once,
      // then respect an explicit tab choice, including a tab with zero results.
      if(automaticStage&&value.activity?.length&&stageCount(value,stage)===0){
        const first=(stageOrder.split(',') as StrategyBoardStage[]).find(id=>(stageCount(value,id)??0)>0);
        if(first)setStage(first);
      }
      setLastBoard({key:boardKey,scope:boardScope,board:value});
    }).catch((reason:Error)=>{if(active)setFailure({key:boardKey,message:reason.message});});
    return ()=>{active=false;window.clearTimeout(retry);};
  },[boardPath,boardKey,boardScope,automaticStage,stage,stageOrder]);
  useEffect(()=>{
    if((!wave&&!spec)||!diagnosis)return;
    let current=true;
    const search=new URLSearchParams({code:diagnosis.stock.code});
    if(diagnosis.date)search.set('date',diagnosis.date);
    const read=wave
      ? desk<WaveDiagnosis|null>('surge?'+search+'&view=diagnosis').then(value=>{if(current)setWaveDiagnosis(value);})
      : desk<StrategyDiagnosis>('strategy-diagnostics/'+spec!.id+'?'+search).then(value=>{if(current)setDiagnosisReport(value);});
    void read.catch((reason:Error)=>{if(current)setDiagnosisError(reason.message);});
    return ()=>{current=false;};
  },[spec,diagnosis,wave]);
  function openDiagnosis(stock:{code:string;name:string},date?:string){
    setDiagnosisReport(undefined);
    setDiagnosisError('');
    setWaveDiagnosis(undefined);
    const waveStock=waveDay?.stocks.find(row=>row.code===stock.code);
    setDiagnosis({stock,...(date?{date}:{}),...(waveStock?{waveStock}:{})});
    detail.current?.showModal();
  }
  function ask(stock:{code:string;name:string},date:string,report?:StrategyDiagnosis|WaveDiagnosis){
    const draft=fillAskPrompt(askAiPrompts['基金经理逐股'],{交易日:date,证券代码:stock.code,证券名称:stock.name});
    const snapshot={date,strategy:wave?'zhushenglang':spec?.id,stock,...(report?{diagnosis:report}:{})};
    const askFile=new File([JSON.stringify(snapshot,null,2)],stock.code+'-'+date+'-策略依据.json',{type:'application/json'});
    open({botId:bot.id,draft,askFile});
  }
  function askWavePicks(){
    if(!waveDay||!waveRows?.watch.length)return;
    const stocks=waveRows.watch;
    const draft=fillAskPrompt(askAiPrompts['主升浪'],{交易日:waveDay.date,数量:stocks.length});
    const askFile=new File([JSON.stringify({date:waveDay.date,stocks},null,2)],'主升浪-'+waveDay.date+'.json',{type:'application/json'});
    open({botId:bot.id,draft,askFile,reference:waveDay.date+' 主升浪精选'});
  }
  return <article className="market-board wave strategy-board">
    <header className="strategy-market__head"><h1>{bot.name}策略选股</h1>
      <div className="strategy-actions strategy-board__tools">
        {!!available.length&&<select aria-label="交易日" value={day||overview?.date||available[0]} onChange={e=>{enableComparison(false);setDay(e.currentTarget.value);setStage(undefined);setPage(0);setQuery('');setWaveFilter('');}}>
          {available.map(date=><option key={date} value={date}>
            {date}{!wave&&replaySignals?.[date]?' · 模拟选股 '+replaySignals[date]+' 只':''}
          </option>)}
        </select>}
        <button type="button" onClick={()=>setRefresh(n=>n+1)}>刷新</button>
        {waveDay&&!!waveRows?.watch.length&&<button type="button" disabled={!canChat} onClick={askWavePicks}>问AI</button>}
        {wave&&<button type="button" aria-pressed={review} onClick={()=>setReview(value=>!value)}>推荐回顾</button>}
      </div>
    </header>
    {wavePayload?.publicationNotice&&<p className="strategy-board__context">{wavePayload.publicationNotice}</p>}
    {error?<p role="alert">{error}</p>:waiting?.key===boardKey&&!wave?
      waiting.source==='activity'?<p role="status">暂无选股记录</p>:<p role="status">本机尚无可用的{waiting.source==='daily'?'收盘日线':'交易日历'}，暂时无法选股。每 30 秒重新检查一次，也可手动刷新。</p>:overview?<p className="strategy-board__context">
      {overview.date} · {overview.replayDate?(overview.coverage.status==='complete'?'历史模拟选股':'历史选股数据待核'):overview.coverage.componentIssues?.length?overview.coverage.componentIssues.join('、'):
        overview.coverage.status==='complete'?'日线或策略输入已就绪':('reason' in overview.coverage&&typeof overview.coverage.reason==='string'&&overview.coverage.reason)||'等待可靠的财务、行业或其他策略数据'}{!overview.replayDate&&<> · {overview.coverage.valid}/{overview.coverage.expected}</>}
      {'accountDate' in overview&&<small>{overview.accountDate?'模拟账本 '+overview.accountDate:'所选时点没有可用模拟账本'}
        {!overview.priorDate&&!overview.replayDate&&' · 上一交易日观察数据待核'}</small>}
      {overview.activity?.map(line=><small key={line}>{line}</small>)}
      {overview.carried?<small>保留 {overview.carried} 只历史观察，供复核，不产生买单。</small>:null}
      {overview.historyIssue&&<small>{overview.historyIssue}</small>}
      {!wave&&!compare&&'accountDate' in overview&&!overview.priorDate&&!overview.replayDate&&
        <small><button type="button" onClick={()=>enableComparison(true)}>补算上一交易日，核对连续入围</button></small>}
      {latestScreen&&latestScreen!==overview.date&&<small><button type="button" onClick={()=>{enableComparison(false);setDay(latestScreen);setPage(0);setQuery('');setStage('watch');}}>
        回看最近模拟选股 · {latestScreen}</button></small>}
    </p>:wavePayload?<p role="status">{'status' in wavePayload.board?wavePayload.board.status:'暂无策略数据'}</p>:<p role="status">正在读取策略数据…</p>}
    {!(waiting?.key===boardKey&&waiting.source==='activity'||wavePayload&&!waveDay&&!available.length)&&<>
    <div className="strategy-board__cards" role="group" aria-label="按策略阶段查看股票">
      {cards.map(card=>{
        const count=wave?(waveDay?waveRows?.[card.id].length??null:null):stageCount(overview,card.id);
        return <button key={card.id} type="button" data-stage={card.id} aria-pressed={!review&&card.id===stage}
          aria-label={card.label+' '+(count===null?'待核':count+' 只')}
          onClick={()=>{setStage(card.id);setPage(0);setWaveFilter('');setReview(false);if(stage!==card.id)setQuery('');}}>
          <span>{card.label}</span><strong>{count??'—'}</strong>
        </button>;
      })}
    </div>
    {review?wavePayload&&<WaveReview key={waveKey} day={wavePayload.board.date} go={date=>{
      setDay(date);setPage(0);setStage('watch');setReview(false);setQuery('');setWaveFilter('');
    }}/>:<>
    <div className="strategy-board__filter">
      <div><h2>{selectedCard.label}</h2>{!!board?.total&&<p>{overview?.replayDate&&stage==='qualified'?'仅表示当日入围，实际买入以模拟账本为准。':description}</p>}</div>
      <div className="strategy-actions">
        <input aria-label="证券代码或名称" value={query} placeholder="证券代码或名称" onChange={e=>{setQuery(e.currentTarget.value);setPage(0);}}
          onKeyDown={e=>{if(e.key==='Enter'&&canDiagnose&&diagnosticTarget)openDiagnosis(diagnosticTarget,day||board?.date);}}/>
        {wave&&(stage==='tracking'||stage==='qualified')&&<select aria-label="筛选条件" value={waveFilter}
          onChange={e=>{setWaveFilter(e.currentTarget.value);setPage(0);}}>
          <option value="">全部股票</option>
          {Object.keys(waveFilters).filter(item=>stage==='tracking'?item!=='今日新增':item==='今日新增').map(item=><option key={item}>{item}</option>)}
        </select>}
        {canDiagnose&&<button className="strategy-board__action" type="button" disabled={!diagnosticTarget} onClick={()=>{
          if(diagnosticTarget)openDiagnosis(diagnosticTarget,day||board?.date);
        }}>逐股诊断</button>}
      </div>
    </div>
    {!board&&overview&&!error&&<p role="status">正在读取该阶段…</p>}
    {board&&<>{!!board.total&&<div className="strategy-board__table"><table><thead><tr><th scope="col">股票</th><th scope="col">收盘 / 涨跌</th>
      <th scope="col">阶段及依据</th><th scope="col">{stage==='exited'&&!wave?'卖出价与原因':metric}</th><th scope="col">操作</th></tr></thead>
      <tbody>{board.stocks.map(stock=><tr key={stock.code}><th scope="row"><StockQuoteLink code={stock.code} name={stock.name}/></th>
        <td className="strategy-board__quote"><strong>{stock.price?.toFixed(2)??'—'}</strong>{stock.change!=null&&
          <small className={stock.change>0?'mb-up':stock.change<0?'mb-down':undefined}>{rate(stock.change)}</small>}</td>
        <td><span className="strategy-board__signal" data-stage={stage}>{'status' in stock&&stock.status?String(stock.status):wave?stock.category&&stage==='watch'?stock.category:wavePhase(stock):selectedCard.label}</span>
          {'shares' in stock&&typeof stock.shares==='number'&&<small>{stock.shares.toLocaleString('zh-CN')} 股{!Number.isInteger(stock.shares)&&'（复权等价）'}</small>}
          {'historyDate' in stock&&stock.historyDate&&<small>{stock.historySource}<br/>{stock.historyDate}</small>}
          {wave&&stock.reason&&<small>{stock.reason}</small>}
          {!!stock.events.length&&stock.events.join(' · ')!==selectedCard.label&&<small>{stock.events.join(' · ')}</small>}</td>
        <td className="strategy-board__metrics">{'exitPrice' in stock&&stock.exitPrice!=null?
            <>{stock.exitPrice.toFixed(2)} 元<small>{stock.reason}</small></>
          :wave?(stage==='tracking'||stage==='qualified'?(stock.first??stock.main):(stock.main??stock.first))?.score??'—':spec?.id==='sector'&&stock.evidence?.sector?
          <>{'申万 '+stock.evidence.sector}<small>行业前 {((stock.evidence.sectorPct??1)*100).toFixed(1)}% · 广度 {((stock.evidence.breadth??0)*100).toFixed(1)}%</small></>
          :spec?.id==='dividend'&&stock.evidence?.dividendYears!=null?
            <>股息率 {stock.evidence.cashYield==null?'待核':`${(stock.evidence.cashYield*100).toFixed(2)}%`}
              <small>分红 {stock.evidence.dividendYears}/5 年</small>
              <small>现金覆盖 {stock.evidence.cashFlowCoverage==null?'待核':`${stock.evidence.cashFlowCoverage.toFixed(2)} 倍`}</small></>
          :spec?.id==='cashflow'&&stock.evidence?.fcfYield!=null?
            <>收益率 {(stock.evidence.fcfYield*100).toFixed(2)}%
              <small>{stock.evidence.sectorPct==null?'同行排名待核':`同行前 ${(stock.evidence.sectorPct*100).toFixed(1)}%`}</small>
              <small>现金兑现 {stock.evidence.conversion==null?'—':`${stock.evidence.conversion.toFixed(2)} 倍`}</small></>
          :spec?.id==='quality'&&stock.evidence?.roeMean!=null?
            <>五年ROE {(stock.evidence.roeMean*100).toFixed(1)}%
              <small>现金转化 {stock.evidence.cashConversion==null?'—':`${stock.evidence.cashConversion.toFixed(2)} 倍`}</small>
              <small>PE 分位 {stock.evidence.pePct==null?'—':`${(stock.evidence.pePct*100).toFixed(1)}%`}</small></>
          :(spec?.executor??spec?.id)==='fscore'&&stock.evidence?.fscore!=null?<FScoreBreakdown evidence={stock.evidence}/>
          :spec?.id==='earnings'&&stock.evidence?.reportPeriod?<EarningsBreakdown evidence={stock.evidence}/>
          :spec?.id==='value'&&stock.evidence?.valuePeriod?<ValueBreakdown evidence={stock.evidence}/>
          :stock.evidence?.mechanicalMetrics?
            Object.entries(stock.evidence.mechanicalMetrics).map(([id,value])=><small key={id}>
              {spec?.reviewFocus?.metrics[id]??id} {value?.toLocaleString('zh-CN',{maximumFractionDigits:4})??'待核'}
            </small>)
          :<TechnicalEvidence id={spec?.id??''} stock={stock}/>}</td>
        <td><div className="strategy-board__row-actions">
          {'historyDate' in stock&&stock.historyDate&&stock.historyDate!==board.date&&board.dates.includes(stock.historyDate)&&
            <button type="button" onClick={()=>{setDay(stock.historyDate!);setQuery(stock.code);setPage(0);
              if(stock.historyStage)setStage(stock.historyStage);}}>查看当日</button>}
          {canDiagnose&&<button type="button" aria-label={'条件诊断 '+stock.name} onClick={()=>openDiagnosis(stock,board.date)}>条件诊断</button>}
          <button type="button" disabled={!canChat} onClick={()=>ask(stock,board.date)}>问AI</button>
        </div></td></tr>)}</tbody>
    </table></div>}
    {!board.total&&<p className="strategy-board__empty">{query||waveFilter?'该条件下暂无证券。':
      stageCount(board,stage)===null&&'stageCounts' in board?'该阶段数据待核。':'暂无'+selectedCard.label+'股票'}</p>}
    {board.total>40&&<div className="strategy-actions"><button disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button>
      <span>{page+1} / {Math.ceil(board.total/40)}</span><button disabled={(page+1)*40>=board.total} onClick={()=>setPage(n=>n+1)}>下一页</button></div>}
    </>}
    </>}
    </>}
    <dialog ref={detail} className="strategy-detail strategy-diagnosis" aria-label="条件诊断" onClose={()=>setDiagnosis(undefined)}>
      {diagnosis&&<>
        <header><h2><StockQuoteLink name={diagnosis.stock.name} code={diagnosis.stock.code} inline/></h2>
          <button type="button" onClick={()=>detail.current?.close()}>关闭</button></header>
        {diagnosisError?<p role="alert">{diagnosisError}</p>
          :wave?<WaveDiagnosisView report={waveDiagnosis}/>:diagnosisReport?<ConditionBreakdown report={diagnosisReport}/>:<p role="status">正在核对当日策略条件…</p>}
        {wave&&diagnosis.waveStock&&diagnosis.date&&<WaveStockDetail key={diagnosis.date+diagnosis.stock.code}
          stock={diagnosis.waveStock} day={diagnosis.date}/>}
        {wave&&diagnosis.waveStock&&canChat&&<div className="strategy-actions">
          <button type="button" onClick={()=>{
            const stock=diagnosis.waveStock!;
            open({botId:bot.id,reference:[diagnosis.date,stock.name,stock.code,stock.events.join('、'),stock.reason].filter(Boolean).join(' ')});
            detail.current?.close();
          }}>在聊天中引用</button>
          <button type="button" onClick={()=>{
            open({botId:'advisor',draft:'请帮我关注 '+diagnosis.stock.name+' '+diagnosis.stock.code+'，并设置盯盘提醒。'});
            detail.current?.close();
          }}>找总顾问盯盘</button>
        </div>}
        {(diagnosisReport||waveDiagnosis)&&<footer><button type="button" disabled={!canChat} onClick={()=>{
          const report=waveDiagnosis??diagnosisReport;
          if(report)ask(diagnosis.stock,report.date,report);
          detail.current?.close();
        }}>问AI</button></footer>}
      </>}
    </dialog>
  </article>;
}
