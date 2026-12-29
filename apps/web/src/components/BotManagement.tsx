import {BotStudio} from './BotStudio';
import {BotDetailsContext,BotInfoPanel} from "./BotInfoPanel";
import {useContext,useEffect,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {StrategyGuideDialog} from './StrategyGuide';
import {desk} from './deskApi';
import {botPortraitUrl} from './BotPortraitPicker';
import {FundBotInstall} from './FundBotInstall';
import './BotManagement.css';

type Local={execution?:{maxSinglePct:number;maxTotalPct:number;maxPositions:number};id:string;name:string;portrait:string;status:string;title:string;intro:string;holdings:number;initial:number;equity:number|null;composite:boolean};
type Data={questions:Record<string,string>;portraits:{id:string;name:string}[];pool:{id:string;title:string;summary:string;cadence:string;rules:string}[];bots:Local[]};
const states:Record<string,string>={running:'运行中',paused:'已暂停',archived:'已归档',trash:'回收站',new:'未启动'};
const tabs=['我的 Bot','已归档','回收站'];
const openMeeting='#/settings?tab=strategies&create=fund';
const message=(e:unknown)=>e instanceof Error?e.message:'操作失败，请重试。';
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
 if(meeting)return <BotStudio data={data} key={hash}/>;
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
   <details className="bm-import"><summary>导入已有基金 Bot</summary><FundBotInstall/></details>
 </div>{footer}</>;
}
