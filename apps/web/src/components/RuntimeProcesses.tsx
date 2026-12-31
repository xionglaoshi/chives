import {useMemo,useState} from 'react';
import type {FundRuntimeStatus,RuntimeBotDto} from '@chives/server/protocol';
import {BotAvatar} from '../brand/BotAvatar';
import {Overlay} from './FundDashboard';
import {TaskLogs} from './TaskLogs';
import {services,stages,issue,account,session,nextStage,hm,stamp,marketReceipt,timerEvidence,
  type Runtime,type Service,type Level} from './runtimeStatus';
import './RuntimeProcesses.css';

const views=['运行总览','组件分工','监护与调度','Bot 状态'];
const monitors=['clock','guard','event','daily','doctor'];
const flows=[
  {title:'模拟交易',steps:[['data','取得行情','数据站'],['strategy','判断条件','策略引擎与 Bot'],['operations','模拟撮合','经营引擎'],['ledger','记录与估值','账本与工作台'],['market','公开同步','Bot 市场']]},
  {title:'盯盘提醒',steps:[['radar','合并报价','雷达'],['signal','记录事件','信号枢纽'],['alerts','匹配规则','盯盘服务'],['reason','按需分析','总顾问'],['push','发送提醒','消息通知']]},
  {title:'盘后整理',steps:[['sync','补充日线','数据同步服务'],['operations','完成结算','经营引擎'],['daily','核对资料','每日资料监护'],['ledger','更新选股','账本与工作台'],['market','确认上报','Bot 市场']]},
] as const;
const logs={reason:{kind:'advisor-service',id:'suggestions'},archive:{kind:'archive',id:'ceo-daily'}} as const;
const important=(c:Service)=>c.level==='warn'||c.level==='bad'||c.level==='unknown';
const priority=(c:Service)=>({bad:0,warn:1,unknown:2,good:3,idle:4})[c.level];
const tools:Record<string,[string,string]>={entry:['public-entry','公网入口'],host:['models','宿主连接'],billing:['billing','用量账单'],update:['updates','升级更新'],push:['messages','消息权限'],alerts:['tasks','任务管理'],collab:['tasks','任务管理'],ideas:['tasks','任务管理'],lab:['tasks','任务管理'],archive:['tasks','任务管理'],reason:['tasks','任务管理'],estimate:['tasks','任务管理'],reports:['tasks','任务管理']};

function Badge({state,level}:{state:string;level:Level}){
  return <span className={'rt-badge rt-'+level}>{state}</span>;
}
function ServiceRow({item,open,description}:{item:Service;open:()=>void;description?:string}){
  return <button className="rt-row" onClick={open}><span><strong>{item.title}</strong>
    <small>{description??item.proof}</small></span><Badge {...item}/><span aria-hidden="true">›</span></button>;
}
function Switch({label,values,selected,onSelect}:{label:string;values:string[];selected:number;onSelect:(i:number)=>void}){
  return <nav className="rt-switch" aria-label={label}>{values.map((v,i)=>
    <button key={i} aria-pressed={i===selected} onClick={()=>onSelect(i)}>{v}</button>)}</nav>;
}
function Metrics({r,items,go,show}:{r:Runtime;items:Service[];go:(i:number)=>void;show:(id:string)=>void}){
  const all=r.fundRuntime??[],running=all.filter(x=>x.status==='running'),bad=all.filter(issue).length;
  const times=running.map(f=>hm(f.observed)).filter(Boolean).sort();
  const range=[...new Set([times[0],times.at(-1)])].join('–');
  const degraded=items.filter(c=>c.port&&important(c)).length;
  const m=r.marketSync;
  return <div className="rt-card rt-metrics">
    <button onClick={()=>go(2)}><small>交易时段</small><b>{r.fundOperations?.guard??'待核'}</b><small>{nextStage(r)}</small></button>
    <button onClick={()=>go(3)}><small>基金账户运行中</small><b>{running.length} <span>/ {all.length}</span></b>
      <small className={bad?'rt-bad':''}>{bad?bad+' 个账户待处理':range?'最近判断 '+range:running.length?'查看账户记录':'暂无运行账户'}</small></button>
    <button onClick={()=>go(1)}><small>可响应的引擎</small><b>{r.engines.filter(e=>e.healthy).length} <span>/ {r.engines.length}</span></b>
      <small className={degraded?'rt-warn':''}>{degraded?degraded+' 个引擎待核':'查看资料状态'}</small></button>
    <button onClick={()=>show('market')}><small>市场同步</small><b>{m?<>{m.pending} <span>项待传</span></>:'—'}</b>
      <small className={m?.problem?'rt-warn':''}>{m?m.problem?'同步异常':m.bots.filter(b=>b.seq===b.ack).length+'/'+m.bots.length+' 个账户已确认':'暂无回执'}</small></button>
  </div>;
}
function FundFacts({r,f}:{r:Runtime;f:FundRuntimeStatus}){
  const w=f.workbench,paused=f.status!=='running';
  const proof=f.monitor?.issue?f.monitor.label:f.hasIssue?f.note:f.monitor?.label;
  return <dl className="rt-facts">
    <div><dt>交易判断</dt><dd className={issue(f)?'rt-bad':''}>{proof||(paused?account(f):f.observed?'上次 '+hm(f.observed):'暂无判断记录')}</dd></div>
    <div><dt>工作台核对</dt><dd className={w?.issue?'rt-warn':''}>{w?.live??'暂无记录'}{w&&!w.current?' · 等待复核':''}</dd></div>
    <div><dt>账本事件</dt><dd className={w?.eventIssue?'rt-warn':''}>{w?.events??'暂无记录'}</dd></div>
    <div><dt>每日资料</dt><dd className={w?.dailyIssue?'rt-warn':''}>{w?.daily??'暂无记录'}</dd></div>
    <div><dt>市场回执</dt><dd>{marketReceipt(r,f.id)}</dd></div>
  </dl>;
}
function BotHeading({bot,fund}:{bot:RuntimeBotDto;fund:FundRuntimeStatus|undefined}){
  return <span className="rt-head"><span className="rt-name"><BotAvatar size={32} tone="neutral" emblem={bot.emblem}/>
    <strong>{bot.name}</strong></span><span className="rt-name"><small>会话 · {session(bot)}</small>
    {fund&&<Badge state={account(fund)} level={issue(fund)?'bad':fund.status==='running'?'good':'idle'}/>}<span aria-hidden="true">›</span></span></span>;
}
function BotDetail({r,bot,f,show}:{r:Runtime;bot:RuntimeBotDto;f:FundRuntimeStatus|undefined;show:(id:string)=>void}){
  const w=f?.workbench,review=f?.review;
  const reviewText:Record<string,string>={proposed:'已提出草案',reviewed:'已复盘',failed:'上次复盘失败',started:'已发起',waiting:'等待有效模拟记录'};
  return <div className="rt-detail">
    <strong>会话 · {session(bot)}{f?'　账户 · '+account(f):''}</strong>
    <p>{bot.role}</p>
    {f&&<><FundFacts r={r} f={f}/><h3>最近账户记录</h3>
      <p>{f.note||'暂无经营说明'}</p><p>账本日期 {f.date??'待核'} · 待执行 {f.pending} 笔</p>
      {f.observed&&<p>行情与交易判断 · {stamp(f.observed)}</p>}
      {f.task&&<p>经营检查 · {stamp(f.task.at)} · {f.task.outcome==='checked'?'已核对':'失败'}</p>}
      {w&&<p>应核至 {r.snapshot?.settlement??'待核'} · 上次资料日期 {w.checkedThrough??'待核'}
        {w.preparedAt?' · 整理时间 '+stamp(w.preparedAt):''}{w.retry?' · 预计补查 '+stamp(w.retry):''}</p>}
      {review&&<p>策略复盘 · {review.enabled?reviewText[review.status]??'待核':'已暂停'} {stamp(review.at)}</p>}</>}
    <h3>相关服务</h3><div className="rt-links">{(f?[['guard','交易监护'],['operations','基金经营'],['event','账本事件'],['daily','每日资料'],['market','市场回执']]:bot.id==='advisor'?[['alerts','盯盘提醒'],['reason','请示与建议'],['archive','客户档案'],['estimate','持仓测算'],['reports','经营汇报']]:[['host','模型连接'],['collab','协作任务']])
      .map(([id,name])=><button key={id} onClick={()=>show(id!)}>{name} ›</button>)}</div>
    <div className="rt-links"><a href={'#/bot/'+encodeURIComponent(bot.id)}>打开 Bot 工作台 ↗</a><a href="#/settings?tab=tasks">任务管理 ↗</a></div>
  </div>;
}
function ServiceDetail({r,item,openBot}:{r:Runtime;item:Service;openBot:(id:string)=>void}){
  const [log,setLog]=useState(false);
  const {id,job}=item,s=r.snapshot,tool=tools[id],task=id==='archive'||id==='estimate'?logs.archive:id==='reports'||id==='reason'?logs.reason:null;
  const funds=(r.fundRuntime??[]).filter(f=>id!=='minute'||f.minute);
  const related=flows.flatMap(flow=>flow.steps.some(([key])=>key===id)?[flow.steps.map(([,label])=>label).join(' → ')]:[]);
  const scope=['daily','guard','ledger','event','operations','market','clock','minute','lab','strategy','radar','data','corp'].includes(id);
  const trace=job&&timerEvidence(job,s?.at??Date.now());
  return <div className="rt-detail">
    <div className="rt-name"><Badge {...item}/><small>{item.group} · {item.kind}</small></div>
    <h3>负责什么</h3><p>{item.duty}</p><p>{item.when}</p>
    <h3>最近结果</h3><p>{item.proof}</p>
    {job&&trace&&<>{item.proof!==trace.proof&&<p>调度 · {trace.state} · {trace.proof}</p>}
      {job.enabled&&<p>上次开始 {stamp(job.startedAt)||'暂无'} · 最近检查完成 {stamp(job.completedAt)||'暂无'}<br/>
      下次预计 {stamp(job.nextAt)||(job.busySince?'本次结束后安排':'待定')} · 间隔 {job.intervalMs/1000} 秒</p>}
      {job.failedAt&&<p>最近失败 {stamp(job.failedAt)} · {job.recoveredAt&&job.recoveredAt>=job.failedAt?'已恢复 '+stamp(job.recoveredAt):'等待恢复'}</p>}
      <small>检查完成仅表示这轮调度已结束，业务结果以各项回执为准。</small></>}
    {(id==='clock'||id==='guard')&&<p>最近监护回执 {stamp(s?.guardAt)||'暂无'} · {r.fundOperations?.power??'防休眠待核'}。防空闲休眠无法阻止合盖休眠或断电。</p>}
    {id==='history'&&s&&<p>本机索引检查 · {stamp(s.historyAt)}，五分钟内复用。</p>}
    {(id==='guard'||id==='launcher')&&s&&<details><summary>最近异常和恢复 · 24 小时内监护重启 {s.guardRestarts} 次</summary>
      {s.guardEvents?.length?[...s.guardEvents].reverse().map((line,i)=><p key={i}>{line}</p>):<p>暂无事件记录。</p>}</details>}
    {id==='daily'&&<p>应核至 {s?.settlement??'待核'}。未到补查时间时复用已有资料。</p>}
    {id==='market'&&<p>同序号内容读回 · 尚未核验</p>}
    {id==='compass'&&r.compass&&<p>资料日期 {r.compass.day??'待核'} · 最近检查 {r.compass.checkedAt}</p>}
    <h3>影响范围</h3><p>{item.impact}</p>
    {related.map(line=><small key={line}>{line}</small>)}
    {scope&&funds.map(f=>{
      const w=f.workbench;
      const proof=id==='daily'?(w?.daily??'暂无核对记录')+(w?.retry?'，预计补查 '+stamp(w.retry):''):
        id==='event'?w?.events:id==='ledger'?w?.live:id==='market'?marketReceipt(r,f.id):id==='operations'?f.note:
        id==='lab'?stamp(f.review?.at):f.monitor?.label;
      return <button key={f.id} className="rt-row" onClick={()=>openBot(f.id)}><span><strong>{r.bots.find(b=>b.id===f.id)?.name??f.id}</strong>
        <small>{proof||account(f)}</small></span><span>›</span></button>;
    })}
    <details><summary>技术诊断</summary>
      <p>{s?'Chives '+s.version+' · 核心 PID '+s.pid+' · 父进程 '+s.parent:'暂无版本回执'}</p>
      <p>{item.engine??item.timer??item.id}{item.port?' · 本机端口 '+item.port:''}
        {job?' · 子进程 '+(job.pid??'未启动')+' · 自动重启 '+job.restarts+' 次':''}</p>
      {item.diagnosis&&<p>{item.diagnosis}</p>}
    </details>
    <div className="rt-links">{task&&<button onClick={()=>setLog(true)}>查看执行日志 <span aria-hidden="true">›</span></button>}
      {tool&&<a href={'#/settings?tab='+tool[0]}>{tool[1]} ↗</a>}
      {id==='entry'&&<a href="#/settings?tab=channels">通讯频道 ↗</a>}
      {id==='market'&&<a href="#/bots/market">Bot 市场 ↗</a>}
      {id==='reason'||id==='reports'||id==='alerts'?<button onClick={()=>openBot('advisor')}>总顾问 ›</button>:null}</div>
    {log&&task&&<TaskLogs task={task} title={item.title} close={()=>setLog(false)}/>}
  </div>;
}
type Target={kind:'service'|'bot';id:string};
function Dashboard({r,offline,refresh}:{r:Runtime;offline:boolean;refresh:(()=>void)|undefined}){
  const [view,go]=useState(0),[flow,setFlow]=useState(0),[step,pick]=useState(2),[tab,setTab]=useState(0);
  const [query,search]=useState(''),[group,filter]=useState(''),[only,restrict]=useState(false);
  const [trail,navigate]=useState<Target[]>([]);
  const items=useMemo(()=>services(r),[r]);
  const get=(id:string)=>items.find(c=>c.id===id)!;
  const show=(id:string)=>navigate(t=>[...t,{id,kind:'service'}]);
  const openBot=(id:string)=>navigate(t=>[...t,{id,kind:'bot'}]);
  const current=trail.at(-1),item=current?.kind==='service'?get(current.id):undefined;
  const bot=current?.kind==='bot'?r.bots.find(b=>b.id===current.id):undefined;
  const problems=items.filter(important).sort((a,b)=>priority(a)-priority(b));
  const groups=[...new Set(items.map(c=>c.group))];
  const filtered=items.filter(c=>(!only||important(c))&&(!group||c.group===group)&&
    [c.id,c.title,c.duty,c.kind,c.when,c.group,c.timer,c.engine,c.state,c.port].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const timers=items.filter(c=>c.job?.enabled);
  const selected=flows[flow]!,component=get(selected.steps[step]![0]);
  const row=(c:Service,description?:string)=><ServiceRow key={c.id} item={c} open={()=>show(c.id)} {...(description?{description}:{})}/>;
  const fund=(id:string)=>r.fundRuntime?.find(f=>f.id===id);
  return <>
    <div className="rt-head rt-snapshot"><small>{r.snapshot?'本机 '+r.snapshot.version+'　·　'+stamp(r.snapshot.at)+'　北京时间':'等待本机快照'}</small>
      <span className="rt-name"><small>{offline?'上次快照':'每 10 秒刷新'}</small>
        {refresh&&<button className="rt-link" onClick={refresh}>刷新</button>}</span></div>
    <nav className="rt-nav" aria-label="本地服务视图">{views.map((name,i)=><button key={name} onClick={()=>go(i)} aria-pressed={view===i}>{name}</button>)}</nav>
    {view===0&&<>
      <Metrics r={r} items={items} go={go} show={show}/>
      <section className="rt-card">
        <div className="rt-head"><h3>后台怎样工作</h3><Switch label="工作流程" values={flows.map(f=>f.title)} selected={flow} onSelect={i=>{setFlow(i);pick(2);}}/></div>
        <div className="rt-flow">{selected.steps.map(([id,title,owner],i)=>
          <button key={id} aria-pressed={step===i} onClick={()=>pick(i)}><strong>{title}</strong><small>{owner}</small><Badge {...get(id)}/></button>)}</div>
        <button className="rt-note rt-head" onClick={()=>show(component.id)}><span><strong>{component.title}　</strong>{component.duty}
          <small>{component.proof}</small></span><b>查看职责 ›</b></button>
      </section>
      <div className="rt-pair"><section className="rt-card">
        <div className="rt-head"><h3>需要核实</h3><button className="rt-link" onClick={()=>{restrict(true);search('');filter('');go(1);}}>全部 {problems.length} 项 ›</button></div>
        {problems.slice(0,4).map(c=>row(c))}{!problems.length&&<small>本次检查未报告异常。</small>}
      </section><section className="rt-card"><div className="rt-head"><h3>基金监护</h3><button className="rt-link" onClick={()=>{setTab(0);go(2);}}>全部监护 ›</button></div>
        {['guard','event','daily'].map(id=>row(get(id)))}</section></div>
    </>}
    {view===1&&<>
      <div className="rt-filters"><input type="search" aria-label="搜索组件" placeholder="搜索组件、职责或调度名称" value={query} onChange={e=>search(e.target.value)}/>
        <select aria-label="按职责筛选" value={group} onChange={e=>filter(e.target.value)}><option value="">全部职责</option>{groups.map(g=><option key={g}>{g}</option>)}</select>
        <button aria-pressed={only} onClick={()=>restrict(!only)}>只看待核</button>
        <button onClick={()=>{filter('');search('');restrict(false);}}>清除筛选</button></div>
      <small>{filtered.length?'共 '+filtered.length+' 项':'没有匹配的组件，请更换关键词或清除筛选。'}</small>
      {groups.map(g=>{const list=filtered.filter(c=>c.group===g);return list.length?<section className="rt-card" key={g}><h3>{g}</h3>
        {list.map(c=>row(c,c.kind+' · '+c.duty))}</section>:null;})}
    </>}
    {view===2&&<>
      <section className="rt-card"><div className="rt-head"><h3>交易日时间表</h3><small>上海时间 · {r.fundOperations?.guard??'等待回执'} · {r.fundOperations?.power??'防休眠待核'}</small></div>
        <div className="rt-timeline">{stages.slice(0,6).map(([time,name])=>
          <div key={time} aria-current={name===r.fundOperations?.guard?'time':undefined}><b>{time}</b><small>{name==='上午'||name==='下午'?name+'交易':name}</small></div>)}</div>
        <small>{nextStage(r)}。收盘核对至 15:05，每日资料等待结算后整理。</small>
      </section>
      <section className="rt-card"><div className="rt-head"><h3>谁在检查，何时执行</h3><Switch label="监护分类" values={['监护职责 '+monitors.length,'定时子进程 '+timers.length]} selected={tab} onSelect={setTab}/></div>
        <small>{tab===0?'时段控制和交易监护共用启动进程。事件监护等账本变化，每日监护到期后整理。':'子进程负责计时，核心负责执行。检查完成后再安排下一次，未启用的计时器见组件分工。'}</small>
        {tab===0?monitors.map(id=>{const c=get(id);return row(c,c.when+'　'+c.proof);}):timers.map(c=>{
          const j=c.job!,state=timerEvidence(j,r.snapshot?.at??Date.now());
          return row({...c,...state},j.name+' · '+state.proof+(j.nextAt?' 下次预计 '+stamp(j.nextAt).slice(11):''));
        })}
      </section>
    </>}
    {view===3&&<>{r.bots.map(b=>{
      const f=fund(b.id);
      return <section key={b.id} className="rt-card"><button className="rt-bot" onClick={()=>openBot(b.id)}><BotHeading bot={b} fund={f}/></button>
        {f?<FundFacts r={r} f={f}/>:b.id==='advisor'?<>
          <small>会话空闲时，已启用的后台任务仍按各自条件运行。</small>
          {['alerts','reason','archive','estimate','reports'].map(id=>row(id==='reason'?{...get(id),title:'请示与建议'}:get(id)))}</>:<small>{b.role}</small>}
      </section>;
    })}{!r.bots.length&&<small>尚无 Bot 记录。</small>}</>}
    {current&&<Overlay title={item?.title??bot?.name??'记录已变化'} close={()=>navigate([])}
      actions={trail.length>1?<button className="rt-link" onClick={()=>navigate(t=>t.slice(0,-1))}>返回上级</button>:null}>
      {offline&&<p role="alert">连接中断，以下为上次快照。</p>}
      {item?<ServiceDetail key={item.id} r={r} item={item} openBot={openBot}/>:bot?<BotDetail r={r} bot={bot} f={fund(bot.id)} show={show}/>:<p>当前没有该项运行记录。</p>}
    </Overlay>}
  </>;
}

export function RuntimeProcesses({runtime,error,refresh}:{runtime:Runtime|null;error:string|null;refresh?:()=>void}){
  return <section className="rt" aria-label="本地服务">
    {error&&<p className="rt-bad" role="alert">无法获取最新状态。{runtime?'以下保留上次快照。':''}页面可见时自动重试。</p>}
    {!runtime&&!error&&<p role="status">正在读取本机运行记录…</p>}
    {!runtime&&error&&refresh&&<button className="rt-link" onClick={refresh}>重试</button>}
    {runtime&&<Dashboard r={runtime} offline={!!error} refresh={refresh}/>}
  </section>;
}
