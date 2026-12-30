import {useEffect,useState} from 'react';
import type {BotSummary,FundStudy,StudyReview} from '@chives/server/protocol';
import {appPath} from '../appPath';
import {BotDetailsAvatar} from './BotPortraitPicker';
import {Curve,DayPicker,Figures,funds,History,Holdings,Ledger,Overlay,type Pulse,Tabs,TrendScope,useDeskView,useFundUpdates,useTrend} from './FundDashboard';
import {FundResearch} from './FundResearch';
import {FundLabView} from './FundLabView';
import type {Fund} from './FundView';
import {MarkdownDocument} from './MarkdownDocument';
import {MarketReport,PortalLog} from './PublicMarket';
import {StockTextLinks} from './StockQuoteLink';
import {desk} from './deskApi';

type Sync={uid:string;seq:number;ack:number;requested:number;stamp:string|null;problem?:string};
type Archive={instance:string;release:string;revision:number;uploadable:boolean;sync:Sync|null};
const tabs=['当前持仓','计划买入','正在调研','交易历史','策略详解','研究看板','版本迭代','参赛荣誉','评测报告'] as const;
const research=['创建与迭代','评估记录','策略研究','每日复盘'] as const;
const address=(id:string)=>'fund-archive?botId='+encodeURIComponent(id);
const clock=(stamp:string)=>new Date(stamp).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const sources:Record<string,string>={'settlement-review':'结算复盘','historical-study':'历史模拟优化',
  autonomous:'自主迭代',conversation:'会话调整',manual:'手动调整','market-update':'市场版本更新'};
function Versions({id}:{id:string}){
  const {data,waiting}=useDeskView<{date:string;scheduled:{at:string}|null;
    history:{at:string;day?:string;index:number;release:string;source:string;reason:string;base:string;digest:string}[]}>(address(id)+'&section=versions');
  if(!data)return waiting;
  return <>
    {data.scheduled&&<p>待生效 · {clock(data.scheduled.at)} 已批准，下一交易日应用。</p>}
    {data.history.slice().reverse().map(item=><article className="fd-entry" key={item.index}>
      <strong>修订 {item.index}&#x3000;{item.release}&#x3000;{sources[item.source]??'策略调整'}</strong>
      <small>{clock(item.at)} {item.day&&' · '+item.day+' 生效'}&#x3000;{item.base.slice(0,8)} → {item.digest.slice(0,8)}</small>
      <p>{item.reason}</p></article>)}
    <article className="fd-entry"><strong>初版 · 创建本机 Bot</strong><small>{clock(data.date)}</small></article>
  </>;
}
function Guide({id}:{id:string}){
  const {data,waiting}=useDeskView<{strategyGuide?:{title:string;markdown:string};hasIntroVideo:boolean}>('bot-guide?botId='+encodeURIComponent(id));
  if(!data)return waiting;
  return <>{data.hasIntroVideo&&<video controls preload="none" src={appPath('/api/bots/'+encodeURIComponent(id)+'/intro-video')}/>}
    {data.strategyGuide?.markdown?<><h3>{data.strategyGuide.title}</h3><MarkdownDocument>{data.strategyGuide.markdown}</MarkdownDocument></>:<p>尚无策略说明。</p>}</>;
}
function Study({id}:{id:string}){
  const {data,waiting}=useDeskView<{research:FundStudy|null;experiments:StudyReview[]}>('bot-research?botId='+encodeURIComponent(id));
  if(!data)return waiting;
  if(data.research)return <FundResearch study={data.research} reviews={data.experiments}/>;
  return <>{!data.experiments.length&&<p>尚无研究记录。</p>}{data.experiments.map((item,i)=><p key={i}>{item.date}&#x3000;{item.stage}&#x3000;{item.result}</p>)}</>;
}
function Assessments({id}:{id:string}){
  const [date,choose]=useState('');
  const dates=useDeskView<{dates:string[]}>(funds(id,'omissions'));
  const day=date||dates.data?.dates[0]||'';
  const {data,waiting}=useDeskView<{records:{code:string;name?:string;reason:string;symbols?:Record<string,string>}[]}>(day?funds(id,'omissions&date='+day):'');
  if(!dates.data)return dates.waiting;
  if(!day)return <p>暂无未买入评估记录。</p>;
  return <><DayPicker days={dates.data.dates.slice().reverse()} date={day} choose={choose}/>
    {data?data.records.map((r,i)=><article className="fd-entry" key={i}><b>{r.name} {r.code}</b><p><StockTextLinks text={r.reason}/></p></article>):waiting}</>;
}
function Analysis({id,version}:{id:string;version:string|undefined}){
  type Note={asOf:string;title:string;summary:string;rows:[string,string,string][]};
  const {data,waiting}=useDeskView<Pick<Fund,'lab'|'pilot'|'research'>&{localResearch?:Note}>(funds(id,'analysis'));
  if(!data)return waiting;
  const r=data.research,note=data.localResearch;
  return <>
    {note&&<article className="fd-entry">
      <small>本机对照研究 · {note.asOf} · 未计入账户业绩</small>
      <h3>{note.title}</h3><p>{note.summary}</p>
      {note.rows.map(([title,metric,detail],i)=><div key={i} className="fd-entry">
        <div className="fd-row"><strong>{title}</strong><b>{metric}</b></div>
        <p>{detail}</p>
      </div>)}
    </article>}
    {data.lab&&<FundLabView lab={data.lab} version={version} expanded/>}
    {data.pilot?.message&&<p>{data.pilot.message}</p>}
    {r?<><p>最近十次结算中有效复盘 {r.eligible} 次。完成五日对照 {r.completed} 次，跑赢中证全指全收益 {r.leading} 次。</p>
      {r.entries.slice().reverse().map(x=><article className="fd-entry" key={x.date}>
        <b>{x.date} · {x.status}</b><p>{x.hypothesis} {x.signals}</p>
        <small>计划 {x.plans} 项&#x3000;未入选 {x.omitted} 项&#x3000;未成交 {x.failed} 项&#x3000;超额收益 {x.excess==null?'—':(100*x.excess).toFixed(2)+'%'}</small>
        {x.questions.map((q,i)=><p key={i}>{q}</p>)}</article>)}</>:<p>暂无新的研究记录。</p>}
  </>;
}
function Reviews({id}:{id:string}){
  const [day,choose]=useState('');
  const series=useTrend();
  const days=series.data?.reviewDates??[];
  const date=days.includes(day)?day:days.at(-1);
  const {data,waiting}=useDeskView<Fund['reviews'][number]|null>(date?funds(id,'review&date='+date):'');
  if(!series.data)return series.waiting;
  if(!date)return <p>暂无复盘记录</p>;
  const details=data?.details;
  return <><DayPicker days={days} date={date} choose={choose}/>
    {data===undefined?waiting:!data?.lines.length&&!details?<p>该日暂无复盘。</p>:<>
      {data?.lines.map((line,i)=><p key={i}><StockTextLinks text={line}/></p>)}
      {details?.checks.map(r=><article className="fd-entry" key={r.label}><b>{r.label} · {r.state}</b><p>{r.detail}</p></article>)}
      {details?.thinking?.map(row=><p key={row.id}>{row.title} · {row.detail}</p>)}
      {details?.proposals.map(row=><p key={row.id}>{row.title} · {row.test}</p>)}
      {details?.focus&&<><h3>{details.focus.title}</h3>{details.focus.observations.map(stock=><p key={stock.code}>{stock.name} {stock.code}&#x3000;{Object.entries(stock.metrics).map(([k,v])=>k+' '+(v??'—')).join('　')}</p>)}</>}
    </>}
  </>;
}
function Research({id,pulse}:{id:string;pulse:Pulse}){
  const [tab,choose]=useState<typeof research[number]>(research[0]);
  return <>
    <Tabs value={tab} options={research} label="研究分类" onChange={choose} sub/>
    {tab==='创建与迭代'&&<Study id={id}/>}
    {tab==='评估记录'&&<Assessments id={id}/>}
    {tab==='策略研究'&&<Analysis id={id} version={pulse.version}/>}
    {tab==='每日复盘'&&<Reviews id={id}/>}
  </>;
}
type ArchiveProps={select?:((text:string)=>void)|undefined;bot:BotSummary;onDetails:()=>void};
export function ArchiveButton({bot,onDetails,select}:ArchiveProps){
  const [open,show]=useState(false);
  return <><button className="bot-info__guide" type="button" aria-haspopup="dialog" onClick={()=>show(true)}>Bot档案</button>
    {open&&<LocalArchive bot={bot} select={select} onDetails={onDetails} close={()=>show(false)}/>}</>;
}
// Settings cards read nothing until upload. Only a pending request needs further status checks.
export function useArchiveSync(id:string,open=false){
  const [busy,uploading]=useState(false),[error,fail]=useState('');
  const [sent,record]=useState<{instance:string;sync:Sync}>();
  const [tick,refresh]=useState(0);
  const watch=open||(sent&&sent.sync.requested>sent.sync.ack);
  const archive=useDeskView<Archive>(watch?address(id):'',tick);
  const info=archive.data,sync=info?.sync;
  const changed=!!(info&&sent&&info.instance!==sent.instance);
  const target=sent?.sync.requested??0;
  const ack=Math.max(sync?.ack??0,sent?.sync.ack??0);
  const pending=!changed&&Math.max(target,sync?.requested??0)>ack;
  useEffect(()=>{
    if(!pending)return;
    const t=setTimeout(()=>refresh(v=>v+1),10000);
    return ()=>clearTimeout(t);
  },[pending,tick]);
  async function upload(){
    if(busy)return;
    uploading(true);fail('');record(undefined);
    try{
      const {instance,uploadable}=open&&info?info:await desk<Archive>(address(id));
      if(!uploadable||!instance)throw Error('仅可更新本人未归档的公开 Bot。');
      const result=await desk<Sync>(address(id),'POST',{instance});
      record({instance,sync:result});
      refresh(v=>v+1);
    }catch(e){fail(e instanceof Error?e.message:'档案上传失败，请稍后重试');}
    finally{uploading(false);}
  }
  const problem=error||(changed?'本机实例已改变，请重新打开档案。':'');
  const feedback=problem||(!sent?'':target>0&&ack>=target?'服务器已确认 · 第 '+ack+' 次同步':
    sync?.problem||sent.sync.problem||'已排队，等待服务器确认');
  return {archive,info,sync,pending,feedback,problem,busy,upload};
}
export function LocalArchive({bot,close,onDetails,select}:ArchiveProps&{close:()=>void}){
  const {id}=bot;
  const [tab,choose]=useState<typeof tabs[number]>(tabs[0]);
  const [date,inspect]=useState('');
  const {archive,info,sync,pending,feedback,busy,upload}=useArchiveSync(id,true);
  const {tick}=useFundUpdates(id);
  const quote=select?(text:string)=>{close();select(text);}:undefined;
  const {data:pulse,waiting}=useDeskView<Pulse>(funds(id,'pulse'),tick);
  const base=sync?sync.uid+'/'+id:'';
  return <Overlay title="Bot档案" close={close} wide actions={<button className="fd-black" disabled={busy||!info?.uploadable}
    title={info?.uploadable?'立即更新市场公开档案，不上传私人会话':'仅限本人未归档的公开 Bot'} onClick={()=>void upload()}>{busy?'正在上传…':'档案上传'}</button>}>
    <header className="fd-profile"><BotDetailsAvatar name={bot.name} portrait={bot.portraitId} onOpen={onDetails}/>
      <div><h2>{bot.name} <em>本机档案</em></h2>
        <span className="fd-muted">{id}&#x3000;{info?.release}&#x3000;{pulse?.last?.date}</span></div>
      {!info?archive.waiting:<div role="status" className="fd-muted">
        {feedback&&<b>{feedback}</b>}
        {sync?(pending?'公开档案待同步':sync.stamp?'最近同步 '+clock(sync.stamp):'等待首次同步'):'仅本机可见'}
        {pending&&sync?.problem&&sync.problem!==feedback&&<p>{sync.problem}</p>}
      </div>}</header>
    {bot.fundIntroduction&&<p>{bot.fundIntroduction}</p>}
    {pulse?.minutePending&&<p className="fd-muted">该账户已暂停，可在工作台恢复分钟模拟。</p>}
    <TrendScope id={id} pulse={pulse}>
    <section className="fd-overview" aria-label="业绩预览">
      {pulse?<><Figures data={pulse}/>
        <div className="fd-archive-trend"><Curve bot={bot} data={pulse} inspect={inspect}/></div>
      </>:waiting}
    </section>
    <Tabs label="档案分区" value={tab} options={tabs} onChange={choose}/>
    <section className="fd-section" key={tab}>
      {tab==='当前持仓'&&pulse&&(pulse.last?<Holdings id={id} tick={tick} select={quote} day={pulse.last} pulse={pulse} inspect={inspect}/>:<p>尚无持仓记录。</p>)}
      {tab==='计划买入'&&<Ledger id={id} tick={tick} select={quote} group="plans"/>}
      {tab==='正在调研'&&<Ledger id={id} tick={tick} select={quote} group="research"/>}
      {tab==='交易历史'&&<Ledger id={id} tick={tick} select={quote} group="trades"/>}
      {tab==='策略详解'&&<Guide id={id}/>}
      {tab==='研究看板'&&pulse&&<Research id={id} pulse={pulse}/>}
      {tab==='版本迭代'&&<Versions id={id}/>}
      {(tab==='参赛荣誉'||tab==='评测报告')&&(!info?archive.waiting:!base||!sync?.ack?<p>暂无已同步的服务器档案。</p>:
        tab==='参赛荣誉'?<PortalLog path={'site-honors/'+base} honors/>:<MarketReport base={base} seq={sync.ack} followed={false}/>)}
    </section>
    {date&&pulse&&<History id={id} pulse={pulse} start={date} close={()=>inspect('')}/>}
    </TrendScope>
  </Overlay>;
}
