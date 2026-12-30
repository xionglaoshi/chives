import {BotStudio} from './BotStudio';
import {BotDetailsContext,BotInfoPanel} from "./BotInfoPanel";
import {useContext,useEffect,useId,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {LocalArchive,useArchiveSync} from './FundArchive';
import {desk} from './deskApi';
import {BotDetailsAvatar} from './BotPortraitPicker';
import {FundBotInstall} from './FundBotInstall';
import './BotManagement.css';

type Local={execution?:{maxSinglePct:number;maxTotalPct:number;maxPositions:number};id:string;name:string;portrait:string;status:string;title:string;intro:string;holdings:number;initial:number;equity:number|null;composite:boolean};
type Data={questions:Record<string,string>;portraits:{id:string;name:string}[];pool:{id:string;title:string;summary:string;cadence:string;rules:string}[];bots:Local[]};
const states:Record<string,string>={running:'运行中',paused:'已暂停',archived:'已归档',trash:'回收站',new:'未启动'};
const tabs=['我的 Bot','已归档','回收站'];
const openMeeting='#/settings?tab=strategies&create=fund';
const message=(e:unknown)=>e instanceof Error?e.message:'操作失败，请重试。';
const actions={
 pause:['暂停','M8 5v14M16 5v14'],
 resume:['继续','M7 4v16l12-8z'],
 archive:['归档','M3 4h18v4H3zM5 8v12h14V8M10 12h4'],
 upload:['上传档案','M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5'],
 trash:['删除','M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'],
 restore:['恢复运行','M7 4v16l12-8z'],
 untrash:['移出回收站','M4 4v6h6M4 10a8 8 0 1 1 1 7'],
} as const;
type Action=keyof typeof actions;
function BotControls({bot,busy,change,details,archive}:{
 bot:Local;busy:boolean;change:(action:Exclude<Action,'upload'>)=>void;details:()=>void;archive:()=>void;
}){
 const id=useId(),trigger=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
 const [open,show]=useState<'first'|'last'>();
 const posting=useArchiveSync(bot.id);
 const items:Action[]=bot.status==='trash'?['untrash']:bot.status==='archived'?['restore','trash']:
   [bot.status==='paused'?'resume':'pause','archive','upload','trash'];
 useLayoutEffect(()=>{
   if(!open)return;
   const list=menu.current!,button=trigger.current!;
   const rect=button.getBoundingClientRect();
   const below=window.innerHeight-rect.bottom;
   if(below<list.getBoundingClientRect().height+12&&rect.top>below)list.dataset.above='true';
   const options=list.querySelectorAll('button');
   options[open==='last'?options.length-1:0]?.focus({preventScroll:true});
   function dismiss(e:Event){
     if(!list.contains(e.target as Node)&&!button.contains(e.target as Node))show(undefined);
   }
   document.addEventListener('pointerdown',dismiss,true);
   document.addEventListener('focusin',dismiss,true);
   return ()=>{
     document.removeEventListener('pointerdown',dismiss,true);
     document.removeEventListener('focusin',dismiss,true);
   };
 },[open]);
 function close(){
   show(undefined);
   trigger.current?.focus({preventScroll:true});
 }
 function keyDown(e:KeyboardEvent<HTMLDivElement>){
   const list=Array.from(e.currentTarget.querySelectorAll('button'));
   const index=list.indexOf(document.activeElement as HTMLButtonElement);
   switch(e.key){
     case 'ArrowUp':list[(index+list.length-1)%list.length]?.focus();break;
     case 'ArrowDown':list[(index+1)%list.length]?.focus();break;
     case 'Home':list[0]?.focus();break;
     case 'End':list.at(-1)?.focus();break;
     case 'Escape':close();break;
     case 'Tab':close();return;
     default:return;
   }
   e.preventDefault();e.stopPropagation();
 }
 return <>
   {(posting.busy||posting.feedback)&&<span className="bm-receipt" role={posting.problem?'alert':'status'}>
     {posting.busy?'正在上传档案…':posting.feedback}</span>}
   <div className="bm-kpi"><div>模拟净值<strong>{bot.equity==null?'待核':(bot.equity/bot.initial).toFixed(4)}</strong></div><div>当前持仓<strong>{bot.holdings} 只</strong></div></div>
   <footer>
     <button type="button" aria-haspopup="dialog" disabled={busy} onClick={details}>Bot详情</button>
     <button type="button" className="bm-main" aria-haspopup="dialog" disabled={busy||bot.status==='trash'}
       title={bot.status==='trash'?'移出回收站后可查看本机档案':undefined} onClick={archive}>Bot档案</button>
     <div className="bm-actions">
       <button type="button" disabled={busy||posting.busy} ref={trigger} aria-haspopup="menu" aria-controls={open?id:undefined}
         aria-expanded={!!open} onClick={()=>show(open?undefined:'first')} onKeyDown={e=>{
           if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();show(e.key==='ArrowDown'?'first':'last');}
         }}>Bot管理<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg></button>
       {open&&<div className="bm-menu" role="menu" aria-label={bot.name+'的 Bot 管理'} id={id} ref={menu} onKeyDown={keyDown}>
         {items.map(key=><button key={key} role="menuitem" type="button" tabIndex={-1}
           className={key==='trash'?'bm-danger':undefined} title={key==='upload'?'立即将本机最新公开档案上传到 Bot 市场':undefined}
           onClick={()=>{close();if(key==='upload')void posting.upload();else change(key);}}>
           <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={key==='pause'?2.5:1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
             <path d={actions[key][1]}/></svg>{actions[key][0]}</button>)}
       </div>}
     </div>
   </footer>
 </>;
}
export function BotManagement({footer}:{footer?:ReactNode}){
 const [hash,route]=useState(location.hash),[data,setData]=useState<Data>(),[error,fail]=useState(''),[busy,wait]=useState(false);
 const [tab,select]=useState(0),[query,find]=useState('');
 const [importReady,prepareImport]=useState(false);
 const context=useContext(BotDetailsContext);
 const [details,selectDetails]=useState(''),[archive,selectArchive]=useState('');
 const current=context?.bots.find(b=>b.id===details);
 const profile=context?.bots.find(b=>b.id===archive);
 function openBot(id:string,selectBot:(id:string)=>void){
   if(!context?.bots.some(b=>b.id===id)){fail('暂时无法读取 Bot 资料，请刷新后重试。');return;}
   fail('');selectBot(id);
 }
 const meeting=new URLSearchParams(hash.split('?')[1]).get('create')==='fund';
 async function refresh(){
   fail('');
   try{setData(await desk<Data>('bot-management'));}
   catch(e){fail(message(e));}
 }
 useEffect(()=>{const update=()=>route(location.hash);window.addEventListener('hashchange',update);return ()=>window.removeEventListener('hashchange',update);},[]);
 useEffect(()=>{void refresh();},[meeting]);
 async function change(bot:Local,action:Exclude<Action,'upload'>){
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
     const detailsForBot=()=>openBot(bot.id,selectDetails);
     return <article key={bot.id} className="bm-card">
       <header><BotDetailsAvatar name={bot.name} portrait={bot.portrait} disabled={busy}
         onOpen={detailsForBot}/><div><h3>{bot.name}</h3><small>{bot.id}</small></div>
       <span data-running={bot.status==='running'}>{states[bot.status]}</span></header>
       <b>{bot.composite?'复合':'单一'}策略 · {bot.title}</b><p>{bot.intro}</p>
       <small>{bot.execution?'单票 '+bot.execution.maxSinglePct+'% · 总仓 '+bot.execution.maxTotalPct+'% · 最多 '+bot.execution.maxPositions+' 只':'沿用原规则 · 可在 Bot 资料的「编辑交易规则」补设仓位'}</small>
       <BotControls bot={bot} busy={busy} details={detailsForBot} archive={()=>openBot(bot.id,selectArchive)}
         change={key=>void change(bot,key)}/>
     </article>;
   })}</div>
   {!rows.length&&<div className="bm-empty">{query?'没有找到匹配的 Bot':tab===0?'暂无运行中的 Bot。与总顾问一起创建，或到市场克隆策略。':tab===1?'暂时没有归档的 Bot':'回收站为空'}</div>}
   {current&&context&&createPortal(<BotInfoPanel key={current.id} {...context} bot={current}
     onUpdate={updated=>{context.onUpdate(updated);void refresh();}}
     onDismissDetails={()=>selectDetails('')}/>,document.body)}
   {profile&&<LocalArchive key={profile.id} bot={profile} close={()=>selectArchive('')} onDetails={()=>selectDetails(profile.id)}/>}
   <details className="bm-import" onToggle={e=>{if(e.currentTarget.open)prepareImport(true);}}>
     <summary>导入已有基金 Bot</summary>{importReady&&<FundBotInstall/>}
   </details>
 </div>{footer}</>;
}
