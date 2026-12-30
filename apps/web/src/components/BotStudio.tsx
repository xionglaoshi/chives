import type {MessageAttachmentDto} from '@chives/server/protocol';
import {uploadBotFile} from '../api/client';
import {Composer} from './Composer';
import {Sources,StrategyReport,studioLink,type ReportInfo} from './StrategyReport';
import {useEffect,useRef,useState} from 'react';
import {botPortraitUrl} from './BotPortraitPicker';
import {desk} from './deskApi';
import {appPath} from '../appPath';
import {MarkdownDocument} from './MarkdownDocument';
import {trendDraft} from './trendPackage';
import './BotStudio.css';

type Profile={name:string;id:string;portrait:string;introduction:string};
type Day={date:string;equity:number|null;selected?:string[];fills?:string[];holdings?:number;cash?:number};
type Version={key:string;group:number;round:number;label:string;from:string;through:string;years:number;
  total:number;annual:number;dd:number;target:number|null;reference:number;score:number;days:number;trades:number;
  minuteArchive?:{paths:number;median:number;buys:number;draws:number;assumed:number};
  market?:{benchmarkCode?:string;up:number;down:number;flat:number;missing:number;weakPct:number|null};
  stress?:{segments:number[];withoutBestPct:number;doubledCostPct:number;empty:number};
  outcome?:{trades:number;losses:number;earlyExits:number;pullbackPct:number};gaps:string[];warning:boolean;gain?:number;overall?:number;base?:string;exclusions?:number;execution:object};
type Session={report?:ReportInfo;parentReport?:string;hasBrief?:boolean;id:string;revision:number;model:string;mode:string;status:string;busy:boolean;stage:number;stages:number[];
  capability?:{canDraft:boolean;compiled:boolean;ready:boolean;days:number;available:number;through:string;latest:string;
    from:string;firstGap:string;issue?:string;scope:string;checks:string[][];example:Record<string,string>};
  minutes?:number;manual:Profile;profile:Profile;round:number;group:number;messages:{text:string;role:string}[];
  answers:Record<string,string>;pending:string[];problem?:string;sourceReport?:{name:string;code:string;logic:string;rules:string;
    points:Day[];analysis:string;through?:string;concentration?:number;trades:{date:string;name:string;side:string;price:number;shares:number}[]};
  goals:{years:number;blocked?:string;ratio:number;returnPct:number|null;drawdown:number;specified:boolean};
  proposal?:{digest:string;package:{guide:string;strategy:{title:string;rules:string};cards:{layout:{id:string;label:string}[]}}};
  policy?:{digest:string;sources:{name:string;sha256:string}[]};recommended?:string;verified?:Version;
  versions:Version[];selected?:string;accepted?:string;ended?:boolean;created?:string;committing?:boolean;marketConfirmed?:boolean;
  workbench?:{schema:number;research:{watch:string};plans:{scope:string;signals:string[];match:string};
    sell:{scope:string;signals:string[];match:string};evidence:string[];update:string};
  board?:{id:string;label:string;count:number;examples:string[]}[];
  publishedGuide?:string;duties?:string;persona?:string;authorization?:{digest:string;receipt:string;study:number};research:{round:number;label:string;total:number|null;reason:string;study?:{label:string;signals:number;priced:number;meanPct:number|null;winPct:number|null}[]}[]};
type Data={questions:Record<string,string>;portraits:{id:string;name:string}[]};
const blank={name:'',id:'',portrait:'',introduction:''};
const key='chives.workshop.current';
const testKey='chives.validation.current';
const entries=[
 ['adapt','克隆/微调 Bot','看懂市场 Bot，再按你的想法优化'],
 ['new','全新创建','通过多轮探讨和测试，把您的想法变成可落地的方案'],
 ['material','基于文案/视频创建Bot','读懂外部材料，再设计和测试策略'],
 ['validate','验证文案/视频策略','实践是检验真理的唯一标准，用历史模拟验证想法']
] as const;
const stages=['了解需求','策略初稿','初次模拟','策略调整','再次模拟','成品交付'];
const pct=(n:number)=>n.toFixed(2)+'%';
const errorText=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请重试';
const post=(body:object)=>desk<Session>('bot-workshop','POST',body);
const canonical=(id:string)=>!id||/_fund\d*$/.test(id)?id:id+'_fund';
const phase=(s:Session|undefined,index:number,delivering:boolean)=>{
  if(delivering)return index===5?'active':s?.stages?.includes(index)?'done':'';
  if(!s)return '';
  if(index===s.stage)return s.authorization||s.report?'done':'active';
  return s.stages?.includes(index)?'done':'';
};
function Steps({s,delivering}:{s:Session|undefined;delivering:boolean}){
 return <div className="cs-top">
   <div className="cs-advisor"><img src={botPortraitUrl('portrait-langley')} alt=""/>总顾问</div>
   <div className="cs-progress" data-test={s?.mode==='validate'}><ol aria-label="创建进度">{(s?.mode==='validate'?['了解需求','策略初稿','三年验证','研究看板']:stages).map((name,i)=>{
     const p=phase(s,i,delivering);
     return <li key={name} data-status={p} aria-current={p==='active'?'step':undefined}>{name}
       <i aria-label={p==='done'?'已完成':p?'进行中':'待完成'}>{p==='done'?'✓':''}</i></li>;
   })}</ol>
   {delivering?<small role="status">Bot正在创建及验收测试中</small>:s?.busy&&[2,4].includes(s.stage)?
    <small role="status">正在历史模拟中，{s.minutes?'预计耗时'+s.minutes+'分钟':'耗时待估，进度见会话'} · 第 {s.round} 轮</small>:null}</div>
 </div>;
}
function Chart({days}:{days:Day[]}){
 const [at,point]=useState(-1),[risk,toggle]=useState(false);
 const rows=days.filter(d=>d.equity!==null);
 if(rows.length<2||!rows[0]!.equity)return <small>没有可比较的连续净值。</small>;
 const start=rows[0]!.equity;
 let peak=start;
 const values=rows.map(d=>{peak=Math.max(peak,d.equity!);return 100*(d.equity!/(risk?peak:start)-1);});
 const hi=Math.max(0,...values),lo=Math.min(0,...values);
 const x=(i:number)=>8+464*i/(rows.length-1),y=(n:number)=>10+108*(hi-n)/(hi-lo||1);
 const active=at<0?rows.length-1:Math.min(at,rows.length-1),d=rows[active]!;
 const annual=new Map<string,number>();
 for(const row of rows)annual.set(row.date.slice(0,4),row.equity!);
 let prior=start;
 return <div className="cs-chart">
   <div><button type="button" aria-pressed={!risk} onClick={()=>toggle(false)}>累计收益</button>
    <button type="button" aria-pressed={risk} onClick={()=>toggle(true)}>回撤</button></div>
   <svg role="img" aria-label="逐日表现，移动鼠标查看日期和数值" viewBox="0 0 480 130"
     onPointerMove={e=>{const box=e.currentTarget.getBoundingClientRect();point(Math.max(0,Math.round(((e.clientX-box.left)*480/box.width-8)/464*(rows.length-1))));}}>
     <path d={'M8 '+y(0)+'H472'} stroke="currentColor" opacity=".2"/>
     <polyline points={values.map((v,i)=>x(i)+','+y(v)).join(' ')} fill="none" stroke={risk?'#bd543a':'#0b8067'} strokeWidth="2"/>
     <path d={'M'+x(active)+' 5V125'} stroke="currentColor" opacity=".5" strokeDasharray="3 3"/>
     <circle cx={x(active)} cy={y(values[active]!)} r="4" fill="currentColor"/>
   </svg>
   <input type="range" min={0} max={rows.length-1} value={active} aria-label="交易日" onChange={e=>point(+e.target.value)}/>
   <b>{d.date}&#x3000;{pct(values[active]!)}&#x3000;净值 {(d.equity!/1e6).toFixed(4)}</b>
   {d.holdings!==undefined&&<small>持仓 {d.holdings} 只 · 待买 {d.selected?.join('、')||'无'} · 成交 {d.fills?.join('、')||'无'}</small>}
   <small>{[...annual].map(([year,v])=>{const ret=v/prior-1;prior=v;return year+' 年 '+pct(ret*100);}).join('　')}</small>
 </div>;
}
function Source({report:r}:{report:NonNullable<Session['sourceReport']>}){
 return <section className="cs-report"><strong>{r.name} · 公开模拟账户</strong>
   <p>{r.logic}</p>
   {r.through&&<small>历史模拟截至 {r.through}，此后为上线模拟。{r.concentration!==undefined?'最新最大单票占比 '+pct(r.concentration):''}</small>}
   <details><summary>选股与交易规则</summary><p>{r.rules}</p><small>{r.code}</small></details>
   <Chart days={r.points}/>
   <details><summary>公开成交样本 · {r.trades.length} 笔</summary>{r.trades.map((t,i)=><p key={i}>{t.date}&#x3000;{t.name}&#x3000;{t.side} {t.shares} 股 × {t.price}</p>)}</details>
   <small>公开曲线可能跨越多个策略版本。微调时将按相同条件重跑原版。</small>
   <p>{r.analysis}</p>
 </section>;
}
function VersionCard({v,s,choose,disabled}:{v:Version;s:Session;choose:()=>void;disabled:boolean}){
 const [days,setDays]=useState<Day[]>(),[error,fail]=useState('');
 const [expanded,open]=useState(false);
 useEffect(()=>{
   if(!expanded||days)return;
   void desk<{trial:{daily:Day[]}}>('bot-workshop','POST',{action:'detail',id:s.id,key:v.key})
     .then(x=>setDays(x.trial.daily)).catch(e=>fail(errorText(e)));
 },[s.id,v.key,expanded,days]);
 return <div className="cs-version" data-selected={v.key===s.selected}>
   <strong>{v.key}&#x3000;{v.label}{s.recommended===v.key?' · 总顾问推荐':''}</strong>
   <small>{v.from} 至 {v.through} · {v.days} 个结算日 · {v.trades} 笔成交 · 数据受限 {v.exclusions??0} 次</small>
   <div className="cs-numbers"><span>累计收益<b>{pct(v.total)}</b></span><span>复合年化<b>{pct(v.annual)}</b></span><span>最大回撤<b>{pct(v.dd)}</b></span></div>
   {v.outcome&&v.outcome.trades>0&&<small>{v.outcome.trades} 笔卖出，{v.outcome.losses} 笔亏损。卖出后 20 个交易日内更高价买回 {v.outcome.earlyExits} 次。</small>}
   {v.stress&&<details><summary>不同市场与风险压力</summary>
     <p>等长三段收益&#x3000;{v.stress.segments.map(pct).join(' / ')||'样本不足'} · 空仓 {v.stress.empty} 日</p>
     <p>剔除贡献最大的单票后 {pct(v.stress.withoutBestPct)} · 费用翻倍后 {pct(v.stress.doubledCostPct)}。两项均按原成交估算。</p>
     {v.market&&<p>按{v.market.benchmarkCode==='H00985'?'中证全指全收益':'原试验基准'}每20个交易日涨跌超过3%分段，涨 {v.market.up}、跌 {v.market.down}、震荡 {v.market.flat}、缺数据 {v.market.missing} 段。下跌段策略累计收益 {v.market.weakPct===null?'暂无数据':pct(v.market.weakPct)}。</p>}
   </details>}
   {v.gain!==undefined&&<p>较 {v.base} {v.gain>=0?'+':''}{v.gain.toFixed(2)} 个百分点，较首版 {v.overall!.toFixed(2)} 个百分点。</p>}
   {v.warning&&<p className="cs-note">提升不足 5 个百分点，建议停止微调或换个思路。</p>}
   <p className={v.gaps.length?'cs-note':'cs-good'}>{v.gaps.join('，')||'已达标'}</p>
   <button type="button" onClick={()=>open(!expanded)}>{expanded?'收起':'曲线与参数'}</button>{' '}
   {s.group===v.group&&<button type="button" disabled={disabled||!s.ended||v.target===null} onClick={choose}>{v.key===s.selected?'已选 '+v.key:'用这版'}</button>}
   {expanded&&<>{days?<Chart days={days}/>:<p>{error||'读取中…'}</p>}<small>{JSON.stringify(v.execution)}</small></>}
 </div>;
}
function Round({n,s,pick,disabled}:{n:number;s:Session;pick:(k:string)=>void;disabled:boolean}){
 const vs=s.versions.filter(v=>v.round===n).sort((a,b)=>Number(!!a.gaps.length)-Number(!!b.gaps.length)||b.score-a.score);
 if(!vs.length)return null;
 const first=vs[0]!;
 return <section className="cs-report">
   <strong>第 {n} 轮&#x3000;逐日回放</strong>
   <small>最高收益 {[...vs].sort((a,b)=>b.total-a.total)[0]?.key} · 最低回撤 {[...vs].sort((a,b)=>a.dd-b.dd)[0]?.key}</small>
   <p>研究参考 {pct(first.reference)} · 收益目标 {first.target===null?'待设定':pct(first.target)}</p>
   <details><summary>事后研究 · 仅供比较</summary>
     {s.research.filter(r=>r.round===n).map((r,i)=><div key={i}><p>{r.label}&#x3000;{r.total===null?r.reason:pct(r.total)}</p>
       {r.study?.map(g=><small key={g.label}>{g.label} · 有后续价格 {g.priced}/{g.signals} · 平均涨跌 {g.meanPct===null?'待评':pct(g.meanPct)} · 上涨比例 {g.winPct===null?'待评':pct(g.winPct)}</small>)}</div>)}
     <small>参考值取首轮研究与初始对照的最高累计收益，同组固定。信号后续涨跌仅供研究。选版后从头逐日核验，历史调参仍有过拟合风险。</small></details>
   {vs.map(v=><VersionCard key={v.key} v={v} s={s} disabled={disabled} choose={()=>pick(v.key)}/>)}
 </section>;
}

export function BotStudio({data}:{data:Data}){
 const [legacy]=useState(()=>trendDraft(location.hash));
 const [s,set]=useState<Session>(),[form,edit]=useState({...blank,name:legacy?.name??''});
 const [text,write]=useState(legacy?'按日线突破前 '+legacy.entry+' 日高点买入，跌破 '+legacy.exit+' 日均线或满 '+legacy.days+' 日退出。':'');
 const [error,fail]=useState(''),[sending,wait]=useState(''),[portraits,show]=useState(false);
 const [restore,reset]=useState(0),[offline,retry]=useState(false),[receipt,sync]=useState(''),[drawer,toggle]=useState(false);
 const [parentOpen,showParent]=useState(false);
 const [attachments,attach]=useState<MessageAttachmentDto[]>([]),[uploading,upload]=useState(false);
 const epoch=useRef(0),log=useRef<HTMLDivElement>(null),receiptId=useRef('');
 const delivery=sending==='confirm'||!!s?.committing;
 const busy=!!sending||!!s?.busy||uploading;
 const validate=s?.mode==='validate',material=validate||s?.mode==='material';
 const delivered=validate&&!!s.report;
 const testReason=delivered?'可结束测试，或进入策略调整。创建前还需重新模拟、选版并核验工作台。':'读取材料、完成三年历史模拟并交付研究看板后，才能结束测试或继续创建。';
 const pending=s?.pending??[],picked=s?.verified;
 const profile={...form,id:canonical(form.id.trim()),name:form.name.trim()};
 const changed=!!s?.manual&&(['name','id','portrait'] as const).some(k=>profile[k]!==s.manual[k]);
 const minute=s?.capability;
 const panelReady=s?.workbench?.schema===1&&['any','all'].includes(s.workbench.plans.match)&&s.workbench.sell.match==='any'&&!!s.board;
 const checked=panelReady&&!!s?.publishedGuide?.trim()&&!!s.duties?.trim()&&!!s.persona?.trim()&&!!s.profile?.introduction?.trim();
 const approved=!!s?.authorization&&checked&&!changed&&!s.problem&&!busy&&!delivery;
 const reason=validate?testReason:approved?(picked?.minuteArchive?'将公开策略、研究摘要和模拟历史。创建后立即开始分钟模拟。':'将公开策略、研究摘要及模拟历史'):minute?.compiled&&!picked?.minuteArchive?'研究看板不能直接建账。早盘方案须重新核验盘口和完整账本。':busy?'总顾问正在处理，请稍候':changed?'保存资料并核对定稿':s?.problem||
   (!s?.proposal?'请与总顾问补齐策略规则，完成历史模拟':!s.ended?'请先完成历史模拟':picked?.gaps.length&&s.accepted!==picked.key?'请先明确接受未达标项':panelReady&&!checked?'请重新选用定稿，补齐策略详解、简介、职责与人格':'请在对话中选用已测试的版本并核对工作台');
 function apply(next:Session,restoreForm=false){
   set(next);
   if(restoreForm&&next.manual)edit(next.manual);
   if(next.mode==='validate'){
     sessionStorage.setItem(testKey,next.id);
     if(!new URLSearchParams(location.hash.split('?')[1]).has('session'))history.replaceState(null,'',studioLink(next.id));
   }else sessionStorage.setItem(key,next.id);
   if(next.created&&!next.problem&&!next.committing&&receiptId.current!==next.created){
     receiptId.current=next.created;if(next.marketConfirmed)finish();else void checkReceipt(next.created);
   }
 }
 function finish(){
   sessionStorage.removeItem(key);sync('市场已确认接收。');
   const hash=location.hash;
   window.setTimeout(()=>{if(location.hash===hash)location.hash='/';},1000);
 }
 async function checkReceipt(id:string){
   sync('正在核对市场回执…');
   try{
     const response=await fetch(appPath('/api/chivesmcp/market/sync'),{method:'POST',headers:{'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'},body:'{}'});
     if(!response.ok)throw Error();
     const result=await response.json(),row=result.bots?.find((b:{bot:string})=>b.bot===id);
     if(!row||!Number.isSafeInteger(row.seq)||row.seq<=0||row.seq!==row.ack){sync('已在本机创建，等待市场同步。');return;}
     finish();
   }catch{sync('已在本机创建，市场回执待核。');}
 }
 useEffect(()=>{
   let active=true;
   const resume=new URLSearchParams(location.hash.split('?')[1]).get('session');
     const source=sessionStorage.getItem('market.clone'),id=resume||sessionStorage.getItem(key);
     if(!source&&!id&&!legacy)return;
   const task=window.setTimeout(()=>{
     wait('read');fail('');retry(false);
     void (async()=>{
       if(source&&id){
         if(!window.confirm('已有创建草稿。确定停止原任务、清除草稿并开始克隆吗？')){
           sessionStorage.removeItem('market.clone');return post({action:'read',id});
         }
         await post({action:'cancel',id});sessionStorage.removeItem(key);
       }
       if(source)return post({action:'start',mode:'adapt',message:source,background:true});
       if(id)return post({action:'read',id});
       return post({action:'start',mode:'new',profile});
     })().then(d=>{if(active){sessionStorage.removeItem('market.clone');apply(d,true);}})
       .catch(e=>{if(active){fail(errorText(e));retry(true);}}).finally(()=>{if(active)wait('');});
   },0);
   return ()=>{active=false;window.clearTimeout(task);};
 },[restore]);
 useEffect(()=>{
   if(!s?.busy||offline||sending==='restart')return;
   let active=true;
   const timer=window.setTimeout(()=>{void post({action:'read',id:s.id}).then(d=>{if(active)apply(d);})
     .catch(e=>{if(active){fail(errorText(e));retry(true);}});},1400);
   return ()=>{active=false;window.clearTimeout(timer);};
 },[s,offline,sending]);
 useEffect(()=>{if(!log.current)return;
   const target=s?.report?log.current.querySelector('[data-result]'):
     !error&&!s?.problem&&s?.capability?.canDraft?log.current.querySelector('.cs-capability'):null;
   // Scroll only the transcript. Moving the outer settings scroller can put the title under the global toolbar.
   if(target)log.current.scrollTop+=target.getBoundingClientRect().top-log.current.getBoundingClientRect().top-12;
   else if(!s||(s.sourceReport&&s.messages.length===1))log.current.scrollTop=0;
   else log.current.scrollTop=log.current.scrollHeight;},[s?.messages.length,s?.revision,error,s?.sourceReport?.code,s?.report?.id,s?.busy]);
 async function send(action:string,extra:Record<string,unknown>={}){
   if(busy)return;
   const current=++epoch.current;
   fail('');wait(action);
   try{
     const next=await post({id:s?.id,revision:s?.revision,action,
       ...(['start','chat','preview'].includes(action)?{profile}:{}),
       background:['chat','minuteDraft','simulate','confirm','select','accept','preview'].includes(action),...extra});
     if(current!==epoch.current)return;
     if(action==='end'){
       sessionStorage.removeItem(testKey);location.replace('#/workspace/ideas');return;
     }
     if(action==='fork'){
       sessionStorage.removeItem(testKey);apply(next,true);toggle(false);
       history.replaceState(null,'',studioLink(next.id));return;
     }
     apply(next);if(action==='chat'){write('');attach([]);}
   }catch(e){if(current===epoch.current){fail(errorText(e));if(s)retry(true);}}
   finally{if(current===epoch.current)wait('');}
 }
 async function restart(){
   const id=s?.id??new URLSearchParams(location.hash.split('?')[1]).get('session')??sessionStorage.getItem(key);
   if(id&&!window.confirm(delivered?'清除本次会话并重新开始？已交付的研究看板仍保留在验证历史。':'停止当前任务并清除本次对话、模拟文件和草稿？'))return;
   ++epoch.current;wait('restart');
   try{
     if(id&&!error.includes('没有找到此用户'))await post({action:'cancel',id});
     sessionStorage.removeItem(validate||id===sessionStorage.getItem(testKey)?testKey:key);sessionStorage.removeItem('market.clone');
     set(undefined);edit(blank);write('');attach([]);toggle(false);show(false);fail('');retry(false);
     if(new URLSearchParams(location.hash.split('?')[1]).has('session'))history.replaceState(null,'',studioLink());
   }catch(e){fail(errorText(e));}finally{wait('');}
 }
 const plan:[string,boolean][]=validate?[
   ['解读材料与测试要求',!!s.hasBrief],['核对可执行规则',!!s.proposal&&!s.goals.blocked],
   ['完成三年逐日验证',delivered],['交付研究看板',delivered]]:[
   ['了解需求',!!s&&!pending.length],['生成可执行策略',!!s?.proposal],
   ['逐日模拟与对比',!!s?.ended],['选定交付版本',!!picked&&!!s?.ended],
   ['核验策略选股面板',panelReady],['确认资料与公开范围',checked&&!!s?.authorization&&!changed],
   ['创建账户与每周复盘',!!s?.created&&!s.problem]];
 const current=plan.findIndex(([,done])=>!done);
 if(s?.created&&!s.problem&&!s.committing)return <section className="bm bm-workshop cs-complete">
   <h3>已创建「{s.profile.name}」</h3><p role="status">{receipt}</p>
   {receipt!=='市场已确认接收。'&&<button onClick={()=>void checkReceipt(s.created!)}>重新同步</button>}
   <a href={'#/bot/'+s.created}>打开工作台</a></section>;
 async function addFiles(files:File[]){
   if(uploading||busy)return;
   if(files.length+attachments.length>6||files.some(f=>f.size>4194304||!/[.](pdf|md|txt|csv|tsv|xlsx|docx|png|jpg|jpeg)$/i.test(f.name))){
     fail('每次最多 6 份，每份不超过 4 MB。支持 PDF、Word、Excel、文本、Markdown、CSV、TSV 和 PNG、JPEG 图片。');return;
   }
   fail('');upload(true);
   try{
     const results=await Promise.allSettled(files.map(file=>uploadBotFile('advisor',file)));
     attach(current=>[...current,...results.flatMap(r=>r.status==='fulfilled'?[r.value]:[])]);
     const problem=results.find(r=>r.status==='rejected');
     if(problem?.status==='rejected')fail(errorText(problem.reason));
   }finally{upload(false);}
 }
 const chat=(message:string)=>send('chat',{message,attachments:attachments.map(({path})=>({path}))});
 const identity=s?.profile;
 return <section className="bm bm-workshop cs" aria-label="创建Bot">
   <div className="cs-toolbar"><a href="#/settings?tab=strategies">‹ 本机 Bot</a><b>{validate?'验证文案/视频策略':'创建 Bot'}</b>
     <button className="bm-main" disabled={delivery||!!sending||uploading} onClick={()=>void restart()}>重新开始</button></div>
   <button type="button" className="cs-toggle" aria-expanded={drawer} onClick={()=>toggle(!drawer)}>
     工作区 · {delivered?'结束测试或创建Bot':plan.filter(p=>!p[1]).length+' 项待完成'}{approved?' · 可创建':''}</button>
   <div className="cs-layout">
    <div className="cs-conversation">
      <Steps s={s} delivering={delivery}/>
      <div ref={log} className="cs-log" role="log" aria-label="创建会话">
      {!s&&!busy&&!offline&&<div className="cs-start">
       <h3>从哪里开始？</h3>
       {entries.map(([mode,label,description])=><button key={mode} aria-label={label} onClick={()=>void send('start',{mode})}>
        <svg width="26" height="26" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
         {mode==='adapt'?<><rect x="10" y="10" width="14" height="14" rx="3"/><path d="M6 18H5a2 2 0 0 1-2-2V6a3 3 0 0 1 3-3h10a2 2 0 0 1 2 2v1"/></>:
          mode==='new'?<><circle cx="14" cy="14" r="11"/><path d="M14 9v10M9 14h10"/></>:
          mode==='material'?<><rect x="3" y="5" width="22" height="18" rx="4"/><path d="m12 10 6 4-6 4z"/></>:
          <><circle cx="12" cy="12" r="9"/><path d="m19 19 6 6M8 12l3 3 5-6"/></>}</svg>
        <span><b>{label}</b><small>{description}</small></span><span>→</span>
       </button>)}
      </div>}
      {s?.messages.map((m,i)=>{
        const round=m.role==='advisor'?/^第 (\d+) 轮 · P\d+/.exec(m.text)?.[1]:undefined;
        return <article key={i} data-role={m.role}>
          <small>{m.role==='advisor'?'总顾问':'我'}</small>
          <MarkdownDocument mode="conversation">{m.text}</MarkdownDocument>
          {s.sourceReport&&m.text==='已核对「'+s.sourceReport.name+'」的公开版本。'&&<Source report={s.sourceReport}/>}
          {round&&<Round n={+round} s={s} pick={k=>void send('select',{key:k})} disabled={busy||changed||delivery}/>}
        </article>;
      })}
      {s?.sourceReport&&!s.proposal&&s.messages.length<=3&&<button disabled={busy} onClick={()=>void send('chat',{message:'原样保留原版所有规则、仓位和节奏，不做微调。请按原版在本机重新测试。',keepOriginal:true})}>原样保留，准备重测</button>}
      {material&&!s.hasBrief&&!s.busy&&<Sources/>}
      {s?.report&&<div data-result><StrategyReport id={s.report.id}/>
        <p>本次只做验证，还是继续创建 Bot？</p>
        <div className="cs-choices"><button className="bm-main" disabled={busy} onClick={()=>void send('end')}>结束测试</button>
        <button className="bm-main" disabled={busy} onClick={()=>void send('fork',{reportId:s.report!.id})}>创建Bot</button></div>
      </div>}
      {s?.parentReport&&<details onToggle={e=>showParent(e.currentTarget.open)}><summary>{picked?.minuteArchive?'最初的研究看板（非定稿）':minute?.compiled?'查看盘中研究看板':'原始验证看板'}</summary>{parentOpen&&<StrategyReport id={s.parentReport}/>}</details>}
      {s&&!busy&&!s.report&&!picked?.minuteArchive&&(minute||s.goals.blocked)&&<section className="cs-report cs-capability" aria-label="规则与数据检查">
        <header><strong>{minute?'盘中规则检查':'策略规则待确认'}</strong>
          {minute&&<span>{minute.compiled?'已编译':'待确认'} · 研究模拟</span>}</header>
        {minute&&<>
          <ul>{minute.checks.map(([label,status])=><li key={label}><span>{label}</span><small>{status}</small></li>)}</ul>
          {minute.days>0?<div><p>{minute.from} 至 {minute.through}&#x3000;{minute.available} / {minute.days} 个交易日</p>
            <progress max={minute.days} value={minute.available} aria-label="分钟数据覆盖"/></div>:<p>{minute.issue||'本机尚未导入一分钟行情，原稿已保留。'}</p>}
          {minute.days>0&&minute.issue&&<small>{minute.issue}</small>}
          {minute.firstGap&&<small>首个缺失交易日为 {minute.firstGap}，补齐后可重新检查。</small>}
          {minute.through&&minute.through!==minute.latest&&<small>最近收盘为 {minute.latest}，研究区间以已有分钟资料为准。</small>}
          {minute.canDraft&&<>
            <p>可单独验证以下隔夜方案。请核对原文和补充假设，其他要求可在对话中提出。</p>
            <details open><summary>核对本次研究参数</summary>
              {Object.entries(minute.example).map(([k,v])=><p key={k}>{v}</p>)}</details>
            <button className="bm-main" onClick={()=>void send('minuteDraft')}>{validate&&minute.ready?'确认以上参数，开始三年验证':'按以上参数生成研究初稿'}</button>
          </>}
          {!minute.canDraft&&<small>{minute.scope}</small>}
          {!minute.ready&&<button onClick={()=>void send('read')}>重新检查数据</button>}
        </>}
        {s.goals.blocked&&(minute?<details><summary>查看上次未解决的条件</summary><p>{s.goals.blocked}</p></details>:<p>{s.goals.blocked}</p>)}
      </section>}
      {validate&&s.proposal&&!busy&&!s.report&&!s.goals.blocked&&(!minute?.compiled||minute.ready)&&<button className="bm-main" onClick={()=>void send('simulate',{digest:s.proposal!.digest})}>{minute?.compiled?'按确认口径验证':'重新验证原策略'}</button>}
      {s?.proposal&&!validate&&!delivery&&<section className="cs-report">
        <b>{s.proposal.package.strategy.title} · 策略初稿</b>
        {s.policy&&<details><summary>本次执行的创建规范</summary>
          {s.policy.sources.map(x=><small key={x.name} title={x.sha256}>{x.name} · {x.sha256.slice(0,10)}</small>)}
          <p>先回看信号表现，再逐日对照不同方案。选定后按当时可知数据独立重跑，验收后才能建账。</p></details>}
        <details><summary>查看规则和选股工作台</summary><p>{s.proposal.package.guide}</p><p>{s.proposal.package.cards.layout.map(c=>c.label).join(' → ')}</p></details>
        {minute?.compiled&&!picked?.minuteArchive?<p>{s.goals.years} 年 · 仅回放已确认的分钟规则，调整后可重复研究。</p>:<><p>{s.goals.years} 年 · {s.goals.returnPct===null?'参考收益的 '+s.goals.ratio+'%':'累计收益 '+s.goals.returnPct+'%'} · 回撤 ≤ {s.goals.drawdown}%</p>
        <small>初始 100 万 · 含交易成本 · 未达标时最多再调三轮。模拟会使用宿主额度，可在下方修改测试条件。</small></>}
        {!busy&&<button className="bm-main" disabled={changed||!!s.goals.blocked||!!minute?.compiled&&!minute.ready} onClick={()=>void send('simulate',{digest:s.proposal!.digest})}>{s.round?'再做一组模拟':'开始历史模拟'}</button>}
      </section>}
      {s?.ended&&picked&&!delivery&&<section className="cs-report">
        <b>{picked.key} · 定稿独立回放</b><small>{picked.from} 至 {picked.through} · {picked.days} 个结算日 · {picked.trades} 笔成交</small>
        <p>累计收益 {pct(picked.total)} · 复合年化 {pct(picked.annual)} · 最大回撤 {pct(picked.dd)}</p>
        {picked.minuteArchive&&<><p>期末净值 <strong>{(1+picked.total/100).toFixed(4)}</strong> · {picked.minuteArchive.paths} 条路径中位数 {picked.minuteArchive.median.toFixed(4)}</p>
          <small>买入 {picked.minuteArchive.buys} 次 · 盘口判定 {picked.minuteArchive.draws} 次 · 采用默认概率 {picked.minuteArchive.assumed} 次</small>
          <small>同一段历史用于选参和复核。路径只反映成交不确定性，未验证未来收益。</small></>}
        <p className={picked.gaps.length?'cs-note':'cs-good'}>{picked.gaps.join('，')||'已达到测试目标'}</p>
      </section>}
      {s?.ended&&picked&&picked.gaps.length>0&&s.accepted!==picked.key&&!delivery&&<button disabled={busy} onClick={()=>void send('accept',{key:picked.key})}>接受 {picked.key} 的未达标项</button>}
      {s?.authorization&&<section className="cs-report"><b>交付预览 · {s.profile.name} · {s.selected}</b>
        <p>{s.profile.introduction}</p>
        {s.workbench&&<details><summary>预览工作台选股与依据</summary>
          <p><b>正在调研</b> {s.workbench.research.watch}</p>
          <p><b>计划买入</b> {s.workbench.plans.scope}信号包括{s.workbench.plans.signals.join('、')}。</p>
          <p><b>等待卖出</b> {s.workbench.sell.scope}信号包括{s.workbench.sell.signals.join('、')}。</p>
          <p><b>个股依据</b> {s.workbench.evidence.join('、')}。</p>
          <p><b>更新方式</b> {s.workbench.update}</p></details>}
        {s.publishedGuide&&<details><summary>预览将公开的策略详解与图表</summary><MarkdownDocument>{s.publishedGuide}</MarkdownDocument></details>}
        {s.duties&&s.persona&&<details><summary>预览职责与人格</summary>
          <h4>职责说明</h4><MarkdownDocument>{s.duties}</MarkdownDocument>
          <h4>人格设定</h4><MarkdownDocument>{s.persona}</MarkdownDocument>
        </details>}
        <small>{s.profile.id} · 研究看板 {s.authorization.study} 套逐日结果</small>
        <div className="cs-board">{s.board?.map(b=><span key={b.id} title={b.examples.join('、')}>{b.label}<b>{b.count}</b></span>)}</div>
      </section>}
      {busy&&<p role="status" className="cs-working">{delivery?'正在核对交付条件':s?.busy?s.status:'正在处理…'}</p>}
      {(error||s?.problem)&&<p role="alert">{error||s?.problem}</p>}
      {offline&&<button onClick={()=>reset(x=>x+1)}>重新读取</button>}
      </div>
      {s&&!delivery&&!delivered&&<div className="cs-input">
       <Composer studio autoFocus value={text} onChange={write} onSend={chat} onStop={()=>{}} running={false} sending={busy}
        notice={null} disabled={offline} botId="advisor" attachments={attachments} uploading={uploading}
        onAddFiles={addFiles} onRemoveAttachment={path=>attach(files=>files.filter(f=>f.path!==path))}
        placeholder={material&&!s.hasBrief?'粘贴公开链接、文案或文字稿，也可添加附件…':s.mode==='adapt'&&!s.sourceReport?'粘贴完整 ID 或分享码':'和总顾问讨论策略、测试条件或结果…'}/>
      </div>}
    </div>
    <aside data-open={drawer}>
      <div className="cs-approve">
       {validate&&<div className="cs-choices" tabIndex={delivered?-1:0} title={testReason}>
        <button className="bm-main" aria-describedby="cs-reason" disabled={busy||!delivered} onClick={()=>void send('end')}>结束测试</button>
        <button className="bm-main" aria-describedby="cs-reason" disabled={busy||!delivered} onClick={()=>void send('fork',{reportId:s.report?.id})}>创建Bot</button>
       </div>}
       <div tabIndex={approved?-1:0} title={reason}>
       <button className="bm-main" disabled={s?.committing?!s.problem||busy:!approved} aria-describedby="cs-reason"
         onClick={()=>void send('confirm',s?.authorization)}>{s?.committing?(busy?'正在验收':'重试验收'):'同意创建'}</button></div>
       <small id="cs-reason">{reason}</small></div>
      <section><h4>{validate?'验证计划':'创建计划'} <small>{plan.filter(p=>p[1]).length} / {plan.length}</small></h4>
       <ol>{plan.map(([label,done],i)=><li key={label} data-status={done?'done':i===current&&s?'active':''}>
         <i>{done?'✓':''}</i>{label}</li>)}</ol>
       {s&&(!material||s.hasBrief)&&pending.length>0&&<details><summary>待明确 · {pending.length} 项</summary>{pending.map(k=><small key={k}>{data.questions[k]}</small>)}</details>}
      </section>
      {!validate&&<section><h4>Bot 资料<small>选填</small></h4>
       <button className="cs-face" type="button" disabled={busy||delivery} onClick={()=>show(!portraits)}>
        {form.portrait||identity?.portrait?<img alt="" src={botPortraitUrl(form.portrait||identity!.portrait)}/>:<span>＋</span>}选择头像</button>
       {portraits&&<div className="cs-portraits"><button onClick={()=>{edit({...form,portrait:''});show(false);}}>自动</button>{data.portraits.map(p=>
         <button key={p.id} disabled={busy} onClick={()=>{edit({...form,portrait:p.id});show(false);}}><img alt={p.name} src={botPortraitUrl(p.id)} loading="lazy"/></button>)}</div>}
       <label>中文名<input disabled={busy||delivery} value={form.name} placeholder={identity?.name||'3～10 个汉字'} onChange={e=>edit({...form,name:e.target.value})}/></label>
       <label>英文名<input disabled={busy||delivery} value={form.id} placeholder={identity?.id||'例  value_finder'} onChange={e=>edit({...form,id:e.target.value})}/></label>
       <small>{form.id?'完整 ID　'+profile.id:'留空由总顾问拟定，简介根据定稿生成。'}</small>
       {changed&&s&&<button disabled={busy||delivery} onClick={()=>void send('preview')}>保存资料</button>}
      </section>}
    </aside>
   </div>
 </section>;
}
