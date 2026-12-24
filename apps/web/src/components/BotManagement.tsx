import {reviewFetch} from './deskApi';
import {MarkdownDocument} from './MarkdownDocument';
import {ExecutionFields,type Values,ExecutionSummary} from './ExecutionFields';
import {BotDetailsContext,BotInfoPanel} from "./BotInfoPanel";
import {useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {StrategyGuideDialog} from './StrategyGuide';
import {desk} from './deskApi';
import {appPath} from '../appPath';
import {botPortraitUrl} from './BotPortraitPicker';
import {FundBotInstall} from './FundBotInstall';
import {trendDraft} from './trendPackage';
import {BotHostStatus} from './HostNotice';
import './BotManagement.css';

type Local={execution?:{maxSinglePct:number;maxTotalPct:number;maxPositions:number};id:string;name:string;portrait:string;status:string;title:string;intro:string;holdings:number;initial:number;equity:number|null;composite:boolean};
type Data={questions:Record<string,string>;portraits:{id:string;name:string}[];pool:{id:string;title:string;summary:string;cadence:string;rules:string}[];bots:Local[]};
type Profile={portrait:string;name:string;id:string;introduction:string};
type Layout={id:string;label:string}[];
type Vote={mode:string;points?:number;matches?:number;primary?:string};
type Blend={components:{id:string;label:string;weight:number}[];buy:Vote;sell:Vote;veto:string[]};
function voting(rule:Vote){
  if(rule.mode==='all')return '全部满足';
  if(rule.mode==='any')return '任一满足';
  if(rule.mode==='weighted')return '得分至少 '+rule.points+'，至少 '+rule.matches+' 项符合';
  return '主策略 '+rule.primary+' 确认，至少 '+rule.matches+' 项符合';
}
type Proposal={digest:string;package:Profile&{guide:string;cards:{layout:Layout};strategy:{title:string;rules:string;execution?:unknown;executor?:string;cadence:string;nativeParameters?:unknown;mechanical?:unknown;composite?:Blend}}};
type Meeting={trialResult?:{excludedCount?:number;daily?:{date:string;equity:number|null;cash:number;holdings:number;selected:string[];fills:string[]}[];years:number;id:string;days:number;expected:number;equity:number|null;trades:number;reason:string;receipt:string;allowed:boolean;from:string;through:string};id:string;revision:number;mode:string;profile:Profile;pool:string[];answers:Record<string,string>;
 messages:{role:string;text:string}[];pending:string[];problem?:string;created?:string;proposal?:Proposal;source?:{execution?:unknown;name:string;title:string;code:string}};
const states:Record<string,string>={running:'运行中',paused:'已暂停',archived:'已归档',trash:'回收站',new:'未启动'};
const intervals:Record<string,string>={daily:'每日',weekly:'每周',monthly:'每月',financial:'财报驱动'};
const tabs=['我的 Bot','已归档','回收站'];
const openMeeting='#/settings?tab=strategies&create=fund';
const manage='#/settings?tab=strategies';
const sessionKey='chives.workshop.current';
const message=(e:unknown)=>e instanceof Error?e.message:'操作失败，请重试。';
const canonical=(value:string)=>!value||/_fund\d*$/.test(value)?value:value+'_fund';
export function BotManagement({footer}:{footer?:ReactNode}){
 const [hash,route]=useState(location.hash),[data,setData]=useState<Data>(),[error,fail]=useState(''),[busy,wait]=useState(false);
 const [tab,select]=useState(0),[query,find]=useState('');
 const [guide,showGuide]=useState<{id:string;title:string;markdown:string}>();
 const context=useContext(BotDetailsContext);
 const [details,selectDetails]=useState('');
 const current=context?.bots.find(b=>b.id===details);
 const [reading,read]=useState('');
 async function preview(bot:Local){
   read(bot.id);fail('');
   try{
     const result=await desk<{strategyGuide?:NonNullable<typeof guide>}>('bot-guide?botId='+encodeURIComponent(bot.id));
     if(!result.strategyGuide?.markdown?.trim())throw Error();
     showGuide(result.strategyGuide);
   }catch{fail('无法读取「'+bot.name+'」的本机策略文件，请重试。');}
   finally{read('');}
 }
 const meeting=new URLSearchParams(hash.split('?')[1]).get('create')==='fund';
 async function refresh(){
   fail('');
   try{setData(await desk<Data>('bot-management'));}
   catch(e){fail(message(e));}
 }
 useEffect(()=>{const update=()=>route(location.hash);window.addEventListener('hashchange',update);return ()=>window.removeEventListener('hashchange',update);},[]);
 useEffect(()=>{void refresh();},[meeting]);
 async function change(bot:Local,action:string){
   const note:Record<string,string>={trash:'将「'+bot.name+'」移入本机回收站？停止自动运行，保留账本和 ID。联网后从市场删除公开数据。',archive:'归档「'+bot.name+'」并停止运行？本机保留持仓和交易记录，联网后删除市场数据。',restore:'恢复「'+bot.name+'」并继续运行原模拟账户？可能使用本机 Agent 额度。'};
   if(note[action]&&!window.confirm(note[action]))return;
   wait(true);fail('');
   try{await desk('funds/'+bot.id,'PUT',{action});await refresh();
     if(action==='untrash')select(1);
     if(action==='restore')select(0);
   }catch(e){fail(message(e));}finally{wait(false);}
 }
 if(!data)return error?<p role="alert">{error} <button onClick={refresh}>重试</button></p>:<p role="status">正在读取本机 Bot…</p>;
 if(meeting)return <Workshop data={data} key={hash}/>;
 const groups=[data.bots.filter(b=>!['archived','trash'].includes(b.status)),data.bots.filter(b=>b.status==='archived'),data.bots.filter(b=>b.status==='trash')];
 const rows=groups[tab]!.filter(b=>[b.name,b.id,b.title].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
 return <><div className="bm">
   <div className="bm-bar"><input type="search" value={query} placeholder="搜索名称、ID 或策略" aria-label="搜索本机 Bot" onChange={e=>find(e.target.value)}/>
     <a href="#/bots/market">Bot 市场 ↗</a><a className="bm-main" href={openMeeting}>＋ 创建 Bot</a></div>
   <nav className="bm-tabs">{tabs.map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>{select(i);find('');}}>{t} <span>{groups[i]!.length}</span></button>)}</nav>
   {error&&<p role="alert">{error}</p>}
   {tab===2&&<p>联网后从市场删除公开数据。移出回收站后先回到已归档，恢复运行需要另行确认。</p>}
   <div className="bm-grid">{rows.map(bot=>{
     const action=(key:string,label:string)=><button type="button" disabled={busy} className={key==='trash'?'bm-danger':''} onClick={()=>void change(bot,key)}>{label}</button>;
     return <article key={bot.id} className="bm-card">
       <header><img alt="" src={botPortraitUrl(bot.portrait)}/><div><h3>{bot.name}</h3><small>{bot.id}</small></div>
       <span data-running={bot.status==='running'}>{states[bot.status]}</span></header>
       <b>{bot.composite?'复合':'单一'}策略 · {bot.title}</b><p>{bot.intro}</p>
       <small>{bot.execution?'单票 '+bot.execution.maxSinglePct+'% · 总仓 '+bot.execution.maxTotalPct+'% · 最多 '+bot.execution.maxPositions+' 只':'沿用原规则 · 可在 Bot 资料的「编辑交易规则」补设仓位'}</small>
       <div className="bm-kpi"><div>模拟净值<strong>{bot.equity==null?'待核':(bot.equity/bot.initial).toFixed(4)}</strong></div><div>持仓<strong>{bot.holdings} 只</strong></div></div>
       <footer><button type="button" className="bm-main" aria-haspopup="dialog" disabled={busy}
         onClick={()=>{if(context?.bots.some(b=>b.id===bot.id)){fail('');selectDetails(bot.id);}else fail('暂时无法读取 Bot 详情，请刷新后重试。');}}>Bot详情</button>
         <button type="button" className="bm-main" aria-haspopup="dialog" disabled={busy||!!reading}
         onClick={()=>void preview(bot)}>{reading===bot.id?'读取中…':'策略详解'}</button>
         {tab===0&&<><a href={'#/bot/'+bot.id}>工作台</a>{bot.status==='paused'?action('resume','继续'):action('pause','暂停')}{action('archive','归档')}</>}
         {tab===1&&<><a href={'#/bots/market/'+bot.id}>查看账户</a>{action('restore','恢复运行')}</>}
         {tab===2?action('untrash','移出回收站'):action('trash','删除')}</footer>
     </article>;
   })}</div>
   {!rows.length&&<div className="bm-empty">{query?'没有找到匹配的 Bot':tab===0?'暂无运行中的 Bot。与总顾问一起创建，或到市场克隆策略。':tab===1?'暂时没有归档的 Bot':'回收站为空'}</div>}
   {current&&context&&createPortal(<BotInfoPanel key={current.id} {...context} bot={current}
     onUpdate={updated=>{context.onUpdate(updated);void refresh();}}
     onDismissDetails={()=>selectDetails('')}/>,document.body)}
   {guide&&createPortal(<StrategyGuideDialog strategy={guide} onClose={()=>showGuide(undefined)}/>,document.body)}
   <details className="bm-import"><summary>高级导入与策略包范本</summary><FundBotInstall/></details>
 </div>{footer}</>;
}
function Preview({value}:{value:Proposal}){
 const {name,id,portrait,introduction,cards,strategy,guide}=value.package;
 const height=151+Math.ceil(cards.layout.length/3)*66;
 return <article className="bm-preview">
   <header><img src={botPortraitUrl(portrait)} alt=""/><div><small>总顾问 · 方案已通过预检</small><h3>{name} · {id}</h3></div></header>
   <p>{introduction}</p><b>{strategy.title} · {intervals[strategy.cadence]}</b>
   <ExecutionSummary value={strategy.execution}/>
   {strategy.composite&&<section className="bm-votes" aria-label="组合执行条件">
     {strategy.composite.components.map(c=><div key={c.id}><span>{c.label}</span><strong>{c.weight}%</strong></div>)}
     <p>买入　{voting(strategy.composite.buy)}<br/>卖出　{voting(strategy.composite.sell)}<br/>否决　{strategy.composite.veto.join('、')||'无'}</p>
   </section>}
   <p className="bm-text">{strategy.rules}</p>
   <svg viewBox={'0 0 450 '+height} role="img" aria-label={name+'策略选股工作台预览'}>
     <rect width="450" height={height} rx="14" fill="#f4f6f5"/>
     <text x="16" y="29" fontSize="16" fontWeight="600" fill="#1b2924">{name} · 策略选股</text>
     <text x="434" y="28" textAnchor="end" fontSize="12" fill="#51685d">最新收盘　↻</text>
     {cards.layout.map((card,i)=><g key={card.id} transform={'translate('+(14+i%3*142)+','+(45+Math.floor(i/3)*66)+')'}>
       <rect width="136" height="60" rx="8" fill={i?'white':'#163f35'}/>
       <text x="9" y="21" fontSize="11.5" fill={i?'#46534e':'#e6f4ed'}>{card.label}</text>
       <text x="9" y="45" fontSize="16" fill={i?'#242b27':'white'}>—</text>
     </g>)}
     <g transform={'translate(14,'+(height-97)+')'} fill="#384842">
       <text y="21" fontSize="14" fontWeight="600">{cards.layout[0]?.label}</text>
       <rect y="33" width="421" height="52" rx="7" fill="#fff"/>
       <text x="10" y="52" fontSize="12">股票　　　　　  策略信号　　　　　  依据</text>
       <text x="10" y="74" fontSize="11" fill="#68766f">创建后读取本机行情与模拟账本</text>
     </g>
   </svg>
   <details><summary>核对执行参数与完整策略</summary><pre>{JSON.stringify(strategy.composite??strategy.mechanical??{executor:strategy.executor,...strategy.nativeParameters as object},null,2)}</pre><p className="bm-text">{guide}</p></details>
 </article>;
}

function Workshop({data}:{data:Data}){
 const epoch=useRef(0);
 const [limits,setLimits]=useState<Values>({});
 const request=useRef(crypto.randomUUID());
 const starting=useRef(false);
 async function direct(){
   if(!state?.source||busy)return;
   const match=/^chivesmcp:([^@]+)@([^/]+)\/(.+)$/.exec(state.source.code);
   if(!match||!profile.name||!profile.id||!profile.introduction){fail('请填写中文名、英文名和简介。');return;}
   if(!confirm('按原策略创建独立模拟账户并公开？自动运行可能消耗宿主额度。'))return;
   wait(true);fail('');
   try{
     const response=await reviewFetch(appPath('/api/chivesmcp/market/clone'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
       bot:match[1],uid:match[2],version:match[3],name:profile.name,profile:{id:profile.id,portrait:profile.portrait,introduction:profile.introduction},
       requestId:request.current,...(!state.source.execution?{execution:limits}:{})})});
     const result=await response.json();
     if(!response.ok)throw Error(result.error?.message||'请核对仓位限制与资料。');
     sessionStorage.removeItem(sessionKey);
     void desk('bot-workshop','POST',{action:'cancel',id:state.id}).catch(()=>{});
     location.hash='/bot/'+result.id;
   }catch(e){fail(message(e));}finally{wait(false);}
 }
 const [cancelling,cancelBusy]=useState(false);
 const [legacy]=useState(()=>trendDraft(location.hash));
 const [years,setYears]=useState(3);
 const [state,set]=useState<Meeting>(),[pool,pick]=useState<string[]>([]);
 const [form,edit]=useState<Profile>({id:'',name:legacy?.name??'',portrait:'man-01',introduction:''});
 const [text,write]=useState(legacy?'按日线突破前 '+legacy.entry+' 日高点买入，跌破 '+legacy.exit+' 日均线或满 '+legacy.days+' 日退出，按前 '+legacy.entry+' 日均量的量比降序选股。':'');
 const [error,fail]=useState(''),[busy,wait]=useState(false),[portraits,choose]=useState(false);
 const [status,sync]=useState(''),log=useRef<HTMLDivElement>(null);
 const profile={...form,id:canonical(form.id.trim())};
 const [attempt,retry]=useState(0),[restoreError,setRestoreError]=useState('');
 const [checking,setChecking]=useState(false);
 const [received,setReceived]=useState(false);
 async function checkReceipt(bot:string){
   if(checking)return;
   setChecking(true);
   sync('正在核对市场回执…');
   try{
     const response=await fetch(appPath('/api/chivesmcp/market/sync'),{method:'POST',headers:{'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'},body:'{}'});
     if(!response.ok)throw Error();
     const v=await response.json();
     const row=v.bots?.find((b:{bot:string})=>b.bot===bot);
     const ok=!!row&&Number.isSafeInteger(row.seq)&&row.seq>0&&row.ack===row.seq;
     setReceived(ok);
     sync(ok?'市场已确认接收。':'已在本机创建，等待市场同步。');
   }catch{sync('已在本机创建，市场回执待核。');}
   finally{setChecking(false);}
 }
 function apply(d:Meeting,restore=false){
   set(d);pick(d.pool);
   if(restore)edit(d.profile);
   if(d.created){
     try{sessionStorage.removeItem(sessionKey);}catch{/* Private browsing. */}
     void checkReceipt(d.created);
   }else try{sessionStorage.setItem(sessionKey,d.id);}catch{/* Keep this meeting in memory. */}
 }
 useEffect(()=>{
   let id;try{id=sessionStorage.getItem(sessionKey);}catch{return;}
   const source=sessionStorage.getItem('market.clone');
   if(starting.current)return;
   if(source&&!legacy){
     if(id&&!confirm('已有创建草稿，是否结束该草稿并克隆所选策略？')){sessionStorage.removeItem('market.clone');}
     else{
       starting.current=true;wait(true);
       void (async()=>{
         const d=await desk<Meeting>('bot-workshop','POST',{action:'start',mode:'adapt',message:source,profile});
         if(id)await desk('bot-workshop','POST',{action:'cancel',id});
         sessionStorage.removeItem('market.clone');apply(d);
       })().catch(e=>fail(message(e))).finally(()=>{starting.current=false;wait(false);});
       return;
     }
   }
   if(!id||legacy)return;
   let active=true;
   wait(true);
   void desk<Meeting>('bot-workshop','POST',{id,action:'read'}).then(d=>{if(active)apply(d,true);})
    .catch(e=>{
      if(!active)return;
      if(message(e).includes('会议已过期')){
        try{sessionStorage.removeItem(sessionKey);}catch{/* private browsing */}
        setRestoreError('上次创建已过期，请先到本机 Bot 核对是否已创建。');
      }else setRestoreError('未能读取上次创建进度，恢复连接后可重试。');
    }).finally(()=>{if(active)wait(false);});
   return ()=>{active=false;};
 },[attempt]);
 useEffect(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight;},[state?.messages.length,busy]);
 const poolChanged=pool.join()!==(state?.pool??[]).join();
 const changed=!!state&&(poolChanged||Object.keys(profile).some(k=>profile[k as keyof Profile].trim()!==state.profile[k as keyof Profile]));
 const current=state?.proposal&&!changed?state.proposal:undefined;
 const unsubmitted=!!text.trim();
 async function post(action:string,mode?:string){
   if(busy)return;
   const turn=epoch.current;
   const msg=text.trim()||(poolChanged?'请参考我在内置策略模板的选择，和我讨论如何使用它们。':'');
   wait(true);fail('');
   try{
     const next=await desk<Meeting>('bot-workshop','POST',{id:state?.id,revision:state?.revision,action,mode,profile,pool,
       ...(action==='chat'?{message:msg}:{}),...(['simulate','confirm'].includes(action)?{digest:current?.digest,years,receipt:state?.trialResult?.receipt}:{})});
     if(turn!==epoch.current)return;
     apply(next);if(action==='start'&&pool.length)pick(pool);if(action==='chat')write('');
   }catch(e){if(turn===epoch.current)fail(message(e));}finally{if(turn===epoch.current)wait(false);}
 }
 async function restart(){
   if(!state||cancelling)return;
   epoch.current++;
   cancelBusy(true);wait(true);fail('');
   try{
     await desk('bot-workshop','POST',{action:'cancel',id:state.id});
     try{sessionStorage.removeItem(sessionKey);}catch{/* Private browsing. */}
     set(undefined);write('');pick([]);sync('');choose(false);
     edit({id:'',name:'',portrait:'man-01',introduction:''});
     if(legacy)location.replace(openMeeting);
   }catch(e){fail(message(e));}
   finally{cancelBusy(false);wait(false);}
 }
 if(restoreError)return <section className="bm bm-workshop"><p role="alert">{restoreError}</p>
   <div className="bm-bar"><a href={manage}>返回本机 Bot</a>
   <button disabled={busy} onClick={()=>{setRestoreError('');retry(n=>n+1);}}>{restoreError.includes('过期')?'重新开始':'重新读取'}</button></div>
 </section>;
 if(state?.created)return <div className="bm bm-success"><h3>已创建「{state.profile.name}」</h3><p role="status">{status}</p><div className="bm-bar">
   {!received&&<button disabled={checking} onClick={()=>void checkReceipt(state.created!)}>重新同步</button>}<a className="bm-main" href={'#/bot/'+state.created}>打开工作台</a><a href={manage}>返回 Bot 管理</a></div></div>;
 return <section className="bm bm-workshop" aria-label="创建Bot">
   <div className="bm-bar"><a href={manage}>‹ 本机 Bot</a><b>创建Bot</b>{state&&<button onClick={()=>{if(window.confirm("结束当前草稿，重新开始设计？"))void restart();}} disabled={busy}>重新开始</button>}</div>
   <div className="bm-studio">
     <div className="bm-conversation">
       <div className="bm-person"><img src={botPortraitUrl('portrait-langley')} alt=""/><div><b>总顾问</b><small>策略设计 · 独立模拟账户</small></div></div>
       <div className="bm-talk" ref={log} role="log" aria-label="会议记录">
         {state?state.messages.map((m,i)=><div key={i} data-role={m.role}><small>{m.role==='user'?'我':'总顾问'}</small><MarkdownDocument mode="conversation">{m.text}</MarkdownDocument></div>):
          <><p>我是总顾问，我们一起来创建Bot。您想改造市场上已有的 Bot，还是从自己的投资理念开始？</p>
           <div className="bm-choices"><button disabled={busy} onClick={()=>void post('start','adapt')}>改造市场 Bot</button>
           <button className="bm-main" disabled={busy} onClick={()=>void post('start','new')}>全新创建</button></div>
           <p className="bm-hint">改造时可粘贴分享码，或提供 Bot ID 和用户 ID。全新创建也可以参考内置策略模板。确认方案之前不会建账或发布。</p></>}
         {busy&&<p role="status">总顾问正在处理，请稍候…</p>}
       </div>
       {state?.source&&state.revision===0&&<div>{!state.source.execution&&<ExecutionFields value={limits} change={setLimits} disabled={busy}/>}<button className="bm-main" disabled={busy||!!text.trim()} onClick={()=>void direct()}>不微调，直接创建</button></div>}
       {state?.source&&<details className="bm-source"><summary>已核验 · {state.source.name} · {state.source.title}</summary>{state.source.code}</details>}
       {state&&<form onSubmit={e=>{e.preventDefault();void post('chat');}}>
         <textarea rows={3} aria-label="给总顾问发消息" placeholder={state.mode==='adapt'&&!state.source?'粘贴分享码或输入 Bot ID + 用户 ID':'讲讲您的想法，或提出修改意见…'} value={text} maxLength={5000} disabled={busy} onChange={e=>write(e.target.value)}
           onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&(e.metaKey||e.ctrlKey)){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/>
         {pool.length>0&&<p className="bm-hint">参考策略　{pool.map(k=>data.pool.find(s=>s.id===k)?.title).join('、')}</p>}
         <div className="bm-bar"><small>仅谈公开策略，请勿填写隐私或密钥。</small><div className="bm-choices">
           <button type="button" disabled={cancelling} onClick={()=>void restart()}>{cancelling?'正在取消…':'取消创建'}</button>
           <button type="submit" className="bm-main" disabled={busy||(!text.trim()&&!poolChanged)}>发送</button></div></div>
       </form>}
       {error&&<p role="alert">{error}</p>}
       {state?.problem&&(!changed||poolChanged)&&<p role="alert">还不能创建。{state.problem}</p>}
       {state&&!state.pending.length&&!current&&<button disabled={busy||poolChanged||unsubmitted} onClick={()=>void post('preview')}>重新预检方案</button>}
       {current&&<><Preview value={current}/>
         <p className="bm-hint">确认后独立建账并自动发布。完整策略、模型信息、调研与模拟交易对外公开，可被克隆。自动运行受本机额度设置限制。交易上限由模拟引擎逐笔强制执行。不会连接真实券商。</p>
         {unsubmitted&&<p>请先发送修改意见，或清空输入框再确认。</p>}
         <label>历史模拟周期 <select value={years} disabled={busy} onChange={e=>setYears(Number(e.target.value))}>{[1,2,3,4,5].map(y=><option key={y} value={y}>{y} 年</option>)}</select></label>
         <p>逐日决策可能消耗模型额度。完整记录保存在本机 creation-history 目录。</p>
         <button disabled={busy||unsubmitted} onClick={()=>void post('simulate')}>{busy?'处理中…':'开始深度历史模拟'}</button>
         {state?.trialResult&&<section><h3>{state.trialResult.from} 至 {state.trialResult.through}</h3>
           <p>结算 {state.trialResult.days}/{state.trialResult.expected} 天 · 数据受限 {state.trialResult.excludedCount??0} 次 · 成交 {state.trialResult.trades} 笔 · 末次估值 {state.trialResult.equity?.toLocaleString()??'待核'} 元</p>
           <p>{state.trialResult.reason}</p><small>记录编号 {state.trialResult.id}</small>
           {state.trialResult.daily?.length?<details><summary>查看每日净值、持股数、拟买和成交</summary>
             <div style={{maxHeight:310,overflow:'auto'}}><table><thead><tr>{['日期','净值','现金','持股数','拟买','成交'].map(h=><th key={h}>{h}</th>)}</tr></thead>
             <tbody>{state.trialResult.daily.map(row=><tr key={row.date}><td>{row.date}</td><td>{row.equity===null?'待核':(row.equity/1000000).toFixed(6)}</td><td>{row.cash.toLocaleString()}</td><td>{row.holdings}</td><td>{row.selected.join('、')}</td><td>{row.fills.join('、')}</td></tr>)}</tbody></table></div></details>:null}
           <p>{state.trialResult.allowed?'保留这只基金，还是调整策略后重新测试？':'请核对资料或调整策略后重测。'}</p>
           <button className="bm-main" disabled={busy||unsubmitted||!state.trialResult.allowed||years!==state.trialResult.years} onClick={()=>void post('confirm')}>保留并接续模拟盘，发布到市场</button>
           <button disabled={busy} onClick={()=>write('请调整策略，')}>调整策略后重测</button>
           <button onClick={()=>void restart()}>放弃创建</button></section>}</>}
     </div>
     <aside>
       <fieldset disabled={busy}><legend>Bot 资料</legend>
         <button type="button" className="bm-face" aria-expanded={portraits} onClick={()=>choose(!portraits)}><img src={botPortraitUrl(form.portrait)} alt=""/>选择头像</button>
         {portraits&&<div className="bm-faces">{data.portraits.map(p=><button key={p.id} aria-label={p.name} title={p.name} aria-pressed={form.portrait===p.id} onClick={()=>{edit({...form,portrait:p.id});choose(false);}}><img alt="" src={botPortraitUrl(p.id)}/></button>)}</div>}
         <label>中文名<input placeholder="3～10 个汉字" value={form.name} onChange={e=>edit({...form,name:e.target.value})}/></label>
         {form.name&&!/^\p{Script=Han}{3,10}$/u.test(form.name.trim().normalize())&&<small role="alert">请填写 3～10 个汉字。</small>}
         <label>英文名 · Bot ID<input placeholder="如 alpha_value" maxLength={32} value={form.id} onChange={e=>edit({...form,id:e.target.value.toLowerCase()})}/></label>
         <small>{profile.id?'完整 ID　'+profile.id:'小写字母开头，支持数字和下划线，自动补 _fund。'}</small>
         <label>简介 · {Array.from(form.introduction).length}/100<textarea rows={3} value={form.introduction} onChange={e=>edit({...form,introduction:Array.from(e.target.value).slice(0,100).join('')})}/></label>
       </fieldset>
       <details className="bm-pool"><summary>内置策略模板 · 已选 {pool.length} / {data.pool.length}</summary>
         <p>最多选 8 项。选好后发送给总顾问讨论，不会自动采用。</p>
         {data.pool.map(s=><div key={s.id}>
           <label><input type="checkbox" disabled={busy||(!pool.includes(s.id)&&pool.length>=8)} checked={pool.includes(s.id)}
             onChange={e=>pick(e.target.checked?[...pool,s.id]:pool.filter(k=>k!==s.id))}/>{s.title}</label>
           <details><summary>{intervals[s.cadence]} · 查看规则</summary><p>{s.rules}</p></details></div>)}
       </details>
       {state&&(!state.source||state.revision>0)&&<section className="bm-check"><h4>待确认 · {state.pending.length}</h4>
         {state.pending.length?<ol>{state.pending.map(k=><li key={k}>{data.questions[k]}</li>)}</ol>:<p>{current?"策略问题已明确，请核对资料和方案。":"请补全资料并通过方案预检。"}</p>}
         {!!Object.keys(state.answers).length&&<details><summary>已确认的细节</summary>{Object.entries(state.answers).map(([k,v])=><p key={k}><b>{data.questions[k]}</b><br/>{v}</p>)}</details>}
       </section>}
       <BotHostStatus/>
     </aside>
   </div>
 </section>;
}
