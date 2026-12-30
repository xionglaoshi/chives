import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {Meeting,MeetingEntry,BotSummary,Seat,MessageAttachmentDto} from '@chives/server/protocol';
import {useFollowupSuggestion} from '../hooks/useFollowupSuggestion';
import {useBrowserOnline} from '../hooks/useBrowserOnline';
import {appPath} from '../appPath';
import {useFileBatch} from '../hooks/useFileBatch';
import {botPortraitUrl} from './BotPortraitPicker';
import {Markdown} from './Markdown';
import {Composer} from './Composer';
import './MeetingRoom.css';

import { compareBotNetAssetValues, meetingSeatNames as legacyNames } from '@chives/server/protocol';

const when=(t:string)=>{const d=new Date(Date.parse(t)+8*3600000);return d.getUTCFullYear()+'年'+(d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日 '+String(d.getUTCHours()).padStart(2,'0')+'时';};
type Snapshot={meeting:Meeting;history:MeetingEntry[];live:string;chairBusy?:boolean};
class MeetingRequestError extends Error {constructor(message:string,readonly code:string){super(message);}}
function discardPreview(id:string){
 void fetch(appPath('/api/meetings/'+encodeURIComponent(id)+'/discard'),{method:'POST',keepalive:true,
 headers:{'X-Chives-Meeting':'1','Content-Type':'application/json'},body:'{}'}).catch(()=>{});
}
async function api<T=Snapshot>(path:string,body?:object,signal?:AbortSignal):Promise<T>{
 const res=await fetch(appPath('/api/meetings'+path),{method:body?'POST':'GET',headers:{'X-Chives-Meeting':'1','Content-Type':'application/json'},cache:'no-store',...(body?{body:JSON.stringify(body)}:{}),...(signal?{signal}:{})});
 const data=await res.json();if(!res.ok)throw new MeetingRequestError(data.error?.message||'无法读取会议',data.error?.code||'');return data;
}
function suggestMeeting(id:string,signal:AbortSignal){
 return api<{draft:string|null}>('/'+encodeURIComponent(id)+'/suggest',{},signal);
}
const initialId=()=>new URLSearchParams(location.hash.split('?')[1]).get('id');
const errText=(e:unknown)=>e instanceof Error?e.message:'操作失败，请重试';
export function MeetingRoom({bots}:{bots:BotSummary[]}){
 const [snap,setSnap]=useState<Snapshot|null>(null),[selected,select]=useState<Seat>('advisor'),[text,setText]=useState(''),[notice,note]=useState('');
 const [showHistory,setShowHistory]=useState(false);
 const [voting,setVoting]=useState(false),[vote,setVote]=useState(''),[tools,setTools]=useState(false),[desk,setDesk]=useState(false);
 const [files,setFiles]=useState<MessageAttachmentDto[]>([]),[sending,sendState]=useState(false);
 const {uploading,cancel:cancelFiles,upload:uploadFiles}=useFileBatch();
 const [membersOpen,setMembersOpen]=useState(false),[changingMember,setChangingMember]=useState(false);
 const membersDialog=useRef<HTMLDialogElement>(null);
 const [speaking,speak]=useState<Seat|null>(null);
 const strip=useRef<HTMLDivElement>(null),dialog=useRef<HTMLDialogElement>(null);
 const current=useRef(''),alive=useRef(false),navigation=useRef(0),idle=useRef(Date.now()),speechTimer=useRef(0),closeTools=useRef<HTMLDivElement>(null);
 const [play,playText]=useState<{bot:Seat;id:string;part:'speech'|'summary';text:string}|null>(null),chosen=useRef<Seat>('advisor');
 const display=useRef<HTMLDivElement>(null),nearEnd=useRef(true),posting=useRef(false);
 const preview=useRef(''),[continuing,setContinuing]=useState(false);
 const online=useBrowserOnline();
 const [entering,setEntering]=useState(true),[enterError,setEnterError]=useState(false);
 const requested=useRef<string|null>(initialId()),draftRoom=useRef(initialId()||'@current');
 const drafts=useRef(new Map<string,{text:string;files:MessageAttachmentDto[]}>());
 const draft=useRef({text,files});draft.current={text,files};
 const m=snap?.meeting,round=m?.rounds.at(-1),activeRound=m?.rounds.find(r=>r.state==='working');
 const names=m?.participants??legacyNames;
 const open=m?.phase==='open'||continuing,archive=m?.phase==='closed',waiting=!!m&&!m.rounds.length;
 const roster=new Map(bots.map(bot=>[bot.id,bot]));
 const unread=new Set(archive?[]:m?.rounds.flatMap(r=>r.speeches.filter(s=>s.state==='raised').map(s=>s.bot)));
 const attendees=m?.attendees??Object.keys(names);
 const availableBots=bots.filter(bot=>bot.id!=='advisor'&&bot.hired!==false&&!attendees.includes(bot.id));
 const managing=m?.phase==='open';
 const seats=(archive?Object.keys(names):attendees).filter(id=>archive||!bots.length||id==='advisor'||roster.has(id)&&roster.get(id)?.hired!==false)
  .sort((a,b)=>{
   const priority=Number(b==='advisor')-Number(a==='advisor') || Number(unread.has(b))-Number(unread.has(a));
   return priority||compareBotNetAssetValues(roster.get(a)??{id:a},roster.get(b)??{id:b});
  });
 const selectedUnreadRounds=m?.rounds.filter(r=>r.speeches.some(s=>s.bot===selected&&s.state==='raised')).map(r=>r.id).join(',')??'';
 function useAddress(room:Meeting){history.replaceState(null,'','#/workspace/meeting'+(room.rounds.length?'?id='+encodeURIComponent(room.id):''));}
 function leavePreview(){const id=preview.current;preview.current='';if(id&&!posting.current)discardPreview(id);}
 const accept=useCallback((d:Snapshot)=>{if(alive.current&&current.current===d.meeting.id){
    if(d.meeting.rounds.length&&preview.current===d.meeting.id){preview.current='';useAddress(d.meeting);}
    setSnap(prev=>prev?.meeting.id===d.meeting.id&&prev.meeting.revision>d.meeting.revision?prev:d);
   }},[]);
 const enter=useCallback(async(id?:string|null)=>{
  cancelFiles();
  const generation=++navigation.current;
  requested.current=id??null;setEntering(true);setEnterError(false);
  const dst=id||'@current';
  if(dst!==draftRoom.current){
   drafts.current.set(draftRoom.current,draft.current);draftRoom.current=dst;
   const saved=drafts.current.get(dst)??{text:'',files:[]};draft.current=saved;setText(saved.text);setFiles(saved.files);
  }
  try{const d=id?await api('/'+encodeURIComponent(id)).catch(e=>{if(e instanceof MeetingRequestError&&e.code==='meeting_missing')return api('',{});throw e;}):await api('',{});
   if(!alive.current||generation!==navigation.current){if(!d.meeting.rounds.length)discardPreview(d.meeting.id);return;}
   if(preview.current&&preview.current!==d.meeting.id)leavePreview();
   preview.current=d.meeting.rounds.length?'':d.meeting.id;setContinuing(false);
   current.current=d.meeting.id;setSnap(d);chosen.current='advisor';select('advisor');stopPlayback();nearEnd.current=true;setDesk(false);setShowHistory(false);setTools(false);setMembersOpen(false);note('');
   if(draftRoom.current==='@current'&&!draft.current.text&&!draft.current.files.length){
    const saved=drafts.current.get(d.meeting.id);if(saved){draft.current=saved;setText(saved.text);setFiles(saved.files);}
   }
   draftRoom.current=d.meeting.id;drafts.current.delete('@current');setEntering(false);idle.current=Date.now();
   useAddress(d.meeting);
  }catch(e){if(alive.current&&generation===navigation.current){setEntering(false);setEnterError(true);note(errText(e));}}
 },[cancelFiles]);
 useEffect(()=>{alive.current=true;void enter(initialId());const start=()=>void enter();const hide=(ev:PageTransitionEvent)=>{if(!ev.persisted)leavePreview();};window.addEventListener('pagehide',hide);
 window.addEventListener('chives-start-meeting',start);return()=>{alive.current=false;leavePreview();window.removeEventListener('pagehide',hide);window.removeEventListener('chives-start-meeting',start);window.clearTimeout(speechTimer.current);};},[enter]);
 useEffect(()=>{if(!m||archive)return;let stopped=false;const abort=new AbortController();const id=m.id;
  let busy=false;async function load(){if(document.hidden||busy)return;busy=true;try{const d=await api('/'+id,undefined,abort.signal);if(!stopped)accept(d);}catch(e){if(!stopped&&!(preview.current===id&&e instanceof MeetingRequestError&&e.code==='meeting_missing'))note(errText(e));}finally{busy=false;}}
  const timer=window.setInterval(()=>void load(),1000);document.addEventListener('visibilitychange',load);return()=>{stopped=true;abort.abort();clearInterval(timer);document.removeEventListener('visibilitychange',load);};
 },[m?.id,archive,accept]);
 function touch(){idle.current=Date.now();}
 function stopPlayback(){window.clearInterval(speechTimer.current);speak(null);playText(null);}
 function present(bot:Seat,id:string,part:'speech'|'summary',full:string){
  stopPlayback();if(!full||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const step=Math.max(5,Math.ceil(full.length/45));let n=Math.min(step,full.length);speak(bot);playText({bot,id,part,text:full.slice(0,n)});
  speechTimer.current=window.setInterval(()=>{if(chosen.current!==bot||n>=full.length){stopPlayback();return;}n+=step;playText({bot,id,part,text:full.slice(0,n)});},32);
 }
 async function act(op:string,body:object){const id=current.current;const d=await api('/'+id+'/'+op,body);accept(d);return d;}
 async function changeMember(op:'invite'|'remove',bot:Seat){
  setChangingMember(true);note('');
  try{await act(op,{bot});}
  catch(e){note(errText(e));}
  finally{setChangingMember(false);}
 }
 useEffect(()=>{
  if(membersOpen&&managing)membersDialog.current?.showModal();
  else membersDialog.current?.close();
 },[membersOpen,managing]);
 useEffect(()=>{
  if(!m||archive||selected==='advisor'||(m.attendees??Object.keys(m.participants??legacyNames)).includes(selected))return;
  chosen.current='advisor';select('advisor');stopPlayback();nearEnd.current=true;
 },[m,archive,selected]);
 function pick(bot:Seat){touch();chosen.current=bot;select(bot);nearEnd.current=true;stopPlayback();
  const row=open?m?.rounds.findLast(r=>r.speeches.some(s=>s.bot===bot&&s.state==='raised')):undefined;
  if(row)present(bot,row.id,'speech',row.speeches.find(s=>s.bot===bot)!.text);
 }
 useEffect(()=>{
  if(!m?.id||!open||archive||selected==='advisor'||!selectedUnreadRounds)return;
  const room=m.id,bot=selected,roundIds=selectedUnreadRounds.split(',');
  let checking=false,active=true,started=Date.now();
  function visible(){started=Date.now();}
  document.addEventListener('visibilitychange',visible);
  const timer=window.setInterval(()=>{
   if(checking||document.hidden||posting.current||current.current!==room||chosen.current!==bot||
      Date.now()-Math.max(started,idle.current)<5000)return;
   checking=true;
   void api('/'+room+'/read',{bot,roundIds}).then(d=>{accept(d);}).catch(error=>{
    if(active){note(errText(error));started=Date.now();checking=false;}
   });
  },100);
  return ()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[m?.id,selected,selectedUnreadRounds,open,archive,accept]);
 const previousSummary=useRef('');useEffect(()=>{if(!m||archive)return;const latest=m.rounds.filter(r=>r.summary).at(-1)?.id??'';
  if(latest&&latest!==previousSummary.current){idle.current=Date.now();if(selected==='advisor'){const r=m.rounds.find(r=>r.id===latest)!;present('advisor',r.id,'summary',r.summary);}}previousSummary.current=latest;
 },[m?.revision,archive]);
 useEffect(()=>{if(selected==='advisor'||!m)return;const tick=window.setInterval(()=>{if(!document.hidden&&!voting&&!tools&&Date.now()-idle.current>=30000){chosen.current='advisor';select('advisor');stopPlayback();nearEnd.current=true;}},400);return()=>clearInterval(tick);},[selected,m?.id,archive,voting,tools]);
 useLayoutEffect(()=>{
  const el=strip.current;
  const button=el?.querySelector<HTMLElement>('button[data-selected="true"]');
  if(el&&button&&el.scrollWidth>el.clientWidth) button.scrollIntoView?.({block:'nearest',inline:'nearest'});
 },[selected,m?.id,seats.length,desk]);
 useEffect(()=>{if(nearEnd.current&&display.current)display.current.scrollTop=display.current.scrollHeight;},[m?.revision,snap?.live,selected]);
 useEffect(()=>{if(!tools)return;const close=(e:PointerEvent)=>{if(!closeTools.current?.contains(e.target as Node))setTools(false);};const esc=(e:KeyboardEvent)=>{if(e.key==='Escape')setTools(false);};document.addEventListener('pointerdown',close);document.addEventListener('keydown',esc);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',esc);};},[tools]);
 useEffect(()=>{if(voting)dialog.current?.showModal();else dialog.current?.close();},[voting]);
 const followup=useFollowupSuggestion(
  m?.phase==='open' && online && !entering && !enterError && !activeRound && round?.summary &&
  !text && !files.length && !uploading && !sending && !voting && !tools ? m.id : null,
  round?.id??null, suggestMeeting
 );
 async function send(kind:'question'|'vote',question:string){if(posting.current||!m||entering||enterError||!online||!(open||archive)||(!question.trim()&&!files.length))return;
  posting.current=true;sendState(true);note('');const id=current.current,generation=navigation.current;
  const sameRoom=()=>alive.current&&current.current===id&&navigation.current===generation;try{await act(kind,{text:question.trim()||'请讨论所附资料。',key:crypto.randomUUID(),attachments:kind==='question'?files:[],resume:continuing||archive});if(!sameRoom())return;setContinuing(false);
   if(kind==='question'){setMention(null);setText(prev=>prev.trim()===question.trim()?'':prev);setFiles(prev=>prev.filter(f=>!files.some(sent=>sent.path===f.path)));}else{setVote('');setVoting(false);}chosen.current='advisor';select('advisor');stopPlayback();nearEnd.current=true;touch();
  }catch(e){
   if(!sameRoom())return;
   if(preview.current===id&&e instanceof MeetingRequestError&&e.code==='meeting_missing'){
    try{const d=await api('',{});if(sameRoom()){current.current=d.meeting.id;draftRoom.current=d.meeting.id;preview.current=d.meeting.rounds.length?'':d.meeting.id;
      setSnap(d);useAddress(d.meeting);note('会议室已重新打开，草稿已保留。请核对后发送。');}else if(!d.meeting.rounds.length)discardPreview(d.meeting.id);
    }catch(err){if(sameRoom())note(errText(err));}
   }else note(errText(e));
  }finally{posting.current=false;sendState(false);}}
 async function resume(){
  note('');
  nearEnd.current=true;
  try{const d=await act('resume',{});if(d.meeting.id===current.current)setContinuing(d.meeting.phase==='closed');touch();}catch(e){note(errText(e));}
 }
 async function close(){setTools(false);if(waiting){leavePreview();location.hash='/bot/advisor';return;}if(continuing){setContinuing(false);return;}chosen.current='advisor';select('advisor');stopPlayback();nearEnd.current=true;try{await act('close',{});}catch(e){note(errText(e));}}
 async function upload(list:File[]){
  if(entering||enterError||!current.current)return;
  await uploadFiles('advisor',list,item=>setFiles(prev=>[...prev,item]),error=>note(errText(error)));
 }
 const loadingPanel=<div className="meeting-loading"><p role="status">{notice||'正在打开会议室…'}</p>{notice&&<button onClick={()=>void enter(requested.current)}>重试打开会议</button>}</div>;
 const state=(b:Seat)=>{if(!m||!snap)return '空闲';const speeches=m.rounds.flatMap(r=>r.speeches).filter(s=>s.bot===b);
  if(speaking===b||(b==='advisor'&&snap.live))return '发言中';if(b==='advisor'&&(m.phase==='closing'||snap.chairBusy))return '思考中';
  if(!archive&&unread.has(b))return '已举手';
  if(speeches.some(s=>['waiting','thinking','ready'].includes(s.state)))return '思考中';
  if(!archive&&round?.speeches.some(s=>s.bot===b&&s.state==='read'))return '已读';
  return '空闲';};
 const blocked=!online||entering||enterError||!m||!(open||archive);
 const canTool=online&&!entering&&!enterError&&(open||m?.phase==='close-failed');
 const reason=!online?'网络已断开，草稿可以继续编辑。':enterError?'会议尚未连接，重试后可以发送。':!m||entering?'正在打开会议，可以先写草稿。':m.phase==='close-failed'?'请先重试结束会议，草稿会保留。':'总顾问正在整理纪要，完成后可继续发送。';
 const portrait=(b:Seat)=>botPortraitUrl(bots.find(x=>x.id===b)?.portraitId??'man-01');
 const [collapsed,setCollapsed]=useState(false);
 const compose=useRef<HTMLDivElement>(null);
 const [mention,setMention]=useState<{start:number;end:number;query:string}|null>(null);
 const [cursor,setCursor]=useState(0);
 const choices=mention?seats.filter(b=>attendees.includes(b)).filter(b=>names[b]?.includes(mention.query)):[];
 useEffect(()=>{setMention(null);},[m?.id,desk]);
 useEffect(()=>{
  if(!mention)return;
  const dismiss=(e:PointerEvent)=>{if(!(e.target as Element).closest('.meeting-at'))setMention(null);};
  document.addEventListener('pointerdown',dismiss);
  return()=>document.removeEventListener('pointerdown',dismiss);
 },[mention]);
 function openPicker(){
  const input=compose.current?.querySelector('textarea');
  if(!input)return;
  input.focus();setCursor(0);setMention({start:input.selectionStart,end:input.selectionEnd,query:''});
 }
 function changeDraft(value:string){
  touch();setText(value);setCursor(0);
  const end=compose.current?.querySelector('textarea')?.selectionStart??value.length;
  const token=value.slice(0,end).match(/(?:^|[，。、；：！？\s])[@＠]([^@＠\s]*)$/u);
  setMention(token?{start:end-token[1]!.length-1,end,query:token[1]!}:null);
 }
 function address(bot:Seat){
  if(!mention)return;
  const before=text.slice(0,mention.start);
  const prefix=before+(/\S$/.test(before)?' ':'')+'@'+names[bot]+' ';
  setText(prefix+text.slice(mention.end));setMention(null);
  requestAnimationFrame(()=>{const input=compose.current?.querySelector('textarea');input?.focus();input?.setSelectionRange(prefix.length,prefix.length);});
 }
 return <section className="meeting-room" onPointerMove={touch} onPointerDown={touch} onKeyDown={touch} onWheel={touch} onTouchMove={touch}>
 <header className="meeting-top">
  <a href="#/bot/advisor"><span aria-hidden="true">‹</span> 返回工作台</a>
  <h1 aria-label="Chives会议室">Chives 会议室</h1>
  <div className="meeting-actions">
   <span className="meeting-status"><i data-live={open&&!waiting}/>{!m?'连接中':continuing?'准备继续':archive?'历史会议':m.phase==='closing'?'正在收尾':m.phase==='close-failed'?'收尾失败':waiting?'尚未开会':'会议中'}</span>
   <div className="meeting-tools" ref={closeTools}><button type="button" className="meeting-tools-trigger" disabled={!canTool} aria-expanded={tools} onClick={()=>setTools(!tools)}><svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 6h4m4 0h8M2 14h9m4 0h3"/><circle cx="8" cy="6" r="2"/><circle cx="13" cy="14" r="2"/></svg>会议工具</button>{tools&&<div className="meeting-menu"><button type="button" disabled={!open} onClick={()=>{setTools(false);setVoting(true);}}>发起投票</button><button type="button" onClick={()=>void close()}>{waiting?'离开会议室':continuing?'取消继续':'结束会议'}</button></div>}</div>
   <button className="meeting-desk-toggle" disabled={!m||!snap} aria-label="会议工作台" aria-expanded={desk} onClick={()=>setDesk(!desk)}>{desk?'返回':'纪要'}</button>
   <button className="meeting-collapse" aria-label={collapsed?'展开会议侧栏':'收起会议侧栏'} aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}><svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="3"/><path d="M12 3v14"/></svg></button>
  </div></header>
 <div className="meeting-layout" data-desk={desk} data-collapsed={collapsed}><div className="meeting-floor">
 {!m||!snap?loadingPanel:<>
 <div ref={strip} className="meeting-seats" aria-label="选择发言岗位">{seats.map(b=>{const s=state(b);return (
 <button key={b} data-seat={b} data-selected={selected===b} aria-pressed={selected===b} onClick={()=>pick(b)} aria-label={names[b]+'，'+s}>
 <img src={portrait(b)} alt=""/><strong>{names[b]}</strong><span className="meeting-badge" data-state={s}>{s}</span></button>
 );})}
 {managing&&<button type="button" className="meeting-add-bot" onClick={()=>setMembersOpen(true)} aria-label="添加 Bot" title="添加 Bot" aria-haspopup="dialog"><span aria-hidden="true">+Bot</span></button>}
 </div>
 <section className="meeting-panel">
 <header><img src={portrait(selected)} alt=""/><span>{names[selected]}</span>{selected==='advisor'&&<small>主持人</small>}{round&&<time>{new Date(round.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'})}</time>}</header>
 <div ref={display} className="meeting-feed" onScroll={e=>{const el=e.currentTarget;nearEnd.current=el.scrollHeight-el.scrollTop-el.clientHeight<55;}}>
 {selected==='advisor'&&m.opening&&<article className="meeting-welcome" aria-label="总顾问开场致辞">
 <p>{m.opening.greeting}</p><p>{m.opening.proposal}</p>{m.opening.sources.length>0&&<details><summary>议题依据</summary><ul>{m.opening.sources.map(source=><li key={source}>{source}</li>)}</ul></details>}</article>}
 {!m.rounds.length&&(selected!=='advisor'||!m.opening)&&<div className="meeting-empty"><strong>{selected==='advisor'?'今天想和大家讨论什么？':'还没有这位经理的发言'}</strong><p>{selected==='advisor'?'议题默认交给总顾问。添加基金经理后，由总顾问派工并归纳意见。':'总顾问派工后，这里会保留该岗位的历轮意见。'}</p></div>}
 {m.rounds.map((r,i)=>{const own=r.speeches.find(s=>s.bot===selected);
  if(selected!=='advisor'&&!own)return null;
  const show=own&&(archive||m.phase!=='open'||own.state==='read'||own.state==='raised');
  return <article key={r.id}><small>第 {i+1} 轮 · {r.kind==='vote'?'投票':'讨论'}</small><div className="meeting-question">{r.question}{r.files.map(f=><small key={f}>附件&#x3000;{f.split('/').at(-1)}</small>)}</div>
  {show&&own.text&&<div className="meeting-prose">{own.vote&&<strong>投票 · {own.vote}</strong>}<Markdown botId={selected}>{play?.id===r.id&&play.bot===selected&&play.part==='speech'?play.text:own.text}</Markdown></div>}
  {selected!=='advisor'&&!show&&<p className="meeting-muted">{own?.error||(own?.state==='cancelled'?'本次派工已停止。':own?.state==='waiting'?'已派工，等待研究。':'正在准备发言…')}</p>}
  {selected==='advisor'&&r.kind==='vote'&&(r.summary||archive)&&<div className="meeting-votes">{(['赞同','反对','弃权'] as const).map(v=><p key={v}><b>{v} {r.speeches.filter(s=>s.vote===v).length}</b>&#x3000;{r.speeches.filter(s=>s.vote===v).map(s=>names[s.bot]).join('、')||'无'}</p>)}</div>}
  {selected==='advisor'&&r.summary&&<Markdown botId="advisor">{play?.id===r.id&&play.bot==='advisor'&&play.part==='summary'?play.text:r.summary}</Markdown>}
  {selected==='advisor'&&!r.summary&&!r.error&&<p className="meeting-muted">{r.state==='queued'?'已收下，待前一轮结束后讨论。':r.speeches.length?'正在听取各岗意见。已举手的岗位可点开查看。':'总顾问正在梳理议题与派工。'}</p>}
  {r.error&&<p role="status">{r.error} {open&&['failed','interrupted'].includes(r.state)&&<button onClick={()=>void act('retry',{roundId:r.id}).catch(e=>note(errText(e)))}>重试本轮</button>}</p>}</article>;})}
 {selected!=='advisor'&&m.rounds.length>0&&!m.rounds.some(r=>r.speeches.some(s=>s.bot===selected))&&<p className="meeting-muted">本场会议尚未给该岗位派工。</p>}
 {selected==='advisor'&&snap.live&&<Markdown botId="advisor">{snap.live}</Markdown>}
 {selected==='advisor'&&m.pastClosings?.map((closing,index)=><article key={index}>
  <small>历次散会总结 · {when(closing.at)}</small>
  {closing.reason&&<p>{closing.reason}</p>}<Markdown botId="advisor">{closing.conclusion}</Markdown>
 </article>)}
 {selected==='advisor'&&m.conclusion&&<article><small>散会总结 · 总顾问</small><Markdown botId="advisor">{m.conclusion}</Markdown></article>}</div></section>
 {notice&&<p className="meeting-notice" role="alert">{notice}<button onClick={()=>note('')} aria-label="关闭提示">×</button></p>}
 {m.error&&<p role="alert">{m.error} <button onClick={()=>void close()}>重试结束会议</button></p>}
 {enterError&&<button type="button" onClick={()=>void enter(requested.current)}>重试打开会议</button>}
 </>}
 </div>{m&&snap&&(<aside className="meeting-desk">
 <div className="meeting-overview">
  <small>会议主题</small><h2>{waiting?'等待第一个议题':m.topic}</h2>
  <time dateTime={m.at}>{waiting?'尚未开始':when(m.at)}</time>
  <dl className="meeting-totals">
   <div><dt>参会人数</dt><dd>{seats.length}</dd></div>
   <div><dt>讨论轮次</dt><dd>{m.rounds.length}</dd></div>
   <div><dt>举手待看</dt><dd>{unread.size}</dd></div>
  </dl>
 </div>
 <nav className="meeting-tabs" aria-label="会议资料">
  <button type="button" aria-pressed={!showHistory} onClick={()=>setShowHistory(false)}>会议纪要</button>
  <button type="button" aria-pressed={showHistory} onClick={()=>setShowHistory(true)}>历史会议</button>
 </nav>
 <div className="meeting-minutes" hidden={showHistory}>{!m.rounds.length&&<p>发起讨论或投票后，纪要会显示在这里。</p>}{m.rounds.map((r,i)=><details key={r.id}>
  <summary>{i+1}. {r.questionNote||r.question}</summary>
  {r.speeches.map(s=>s.note?<p key={s.bot}><b>{names[s.bot]}</b>&#x3000;{s.note}</p>:null)}
  {r.error&&<p>{r.error}</p>}
  {r.summary&&<div><strong>主持归纳</strong><Markdown>{r.summary}</Markdown></div>}
  {!r.error&&!r.summary&&!r.speeches.some(s=>s.note)&&<p>本轮纪要尚未生成。</p>}
 </details>)}</div>
 {m.closeReason&&<p>{m.closeReason}</p>} {m.memoryNotice&&<p>{m.memoryNotice}</p>}<section className="meeting-history" hidden={!showHistory}>{!snap.history.length&&<p>结束后可在这里回看。</p>}{snap.history.map(h=><button key={h.id} onClick={()=>void enter(h.id)}>{h.topic}<time>{when(h.at)}</time></button>)}</section></aside>)}
 <div className="meeting-compose" ref={compose} onKeyDownCapture={e=>{
  if(!choices.length||e.nativeEvent.isComposing||!(e.target instanceof HTMLTextAreaElement))return;
  if(!['ArrowUp','ArrowDown','Enter','Escape'].includes(e.key)||e.shiftKey)return;
  e.preventDefault();e.stopPropagation();
  if(e.key==='Escape')setMention(null);
  else if(e.key==='Enter')address(choices[cursor]!);
  else {const next=(cursor+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length;
   setCursor(next);compose.current?.querySelectorAll('.meeting-picker button')[next]?.scrollIntoView?.({block:'nearest'});}
 }}>
 {archive&&!continuing&&<div className="meeting-closed"><button onClick={()=>void resume()}>继续会议</button><button onClick={()=>void enter()}>打开当前会议或新建</button></div>}
 <Composer notice={null} value={text} onChange={changeDraft} onSend={v=>void send('question',v)} disabled={blocked} disabledReason={reason} onStop={()=>{}} running={false} sending={sending} placeholder={archive?'输入新议题，发送后继续本场会议…':'给总顾问发言，或 @ 指定参会 Bot…'} botId="advisor" attachments={files} uploading={uploading} onAddFiles={f=>void upload(f)} onRemoveAttachment={p=>setFiles(files.filter(f=>f.path!==p))} suggestion={followup.text} suggesting={followup.loading}
 composerTools={<div className="meeting-at">
  <button type="button" aria-label="指定参会人员" aria-expanded={!!choices.length} onClick={()=>choices.length?setMention(null):openPicker()}>@</button>
  {!!choices.length&&<div className="meeting-picker" aria-label="参会人员">{choices.map((b,i)=>
   <button type="button" key={b} data-current={i===cursor} onMouseDown={e=>e.preventDefault()} onClick={()=>address(b)}>
    <img src={portrait(b)} alt=""/>{names[b]}
   </button>)}</div>}
 </div>}/>
 </div></div>
 <dialog ref={membersDialog} className="meeting-dialog meeting-members" aria-label="会议成员" onCancel={()=>setMembersOpen(false)}>
  <header><h2>会议成员</h2><button type="button" onClick={()=>setMembersOpen(false)}>关闭</button></header>
  <p>成员变动从下一轮生效，已经开始的议题继续进行。</p>
  {notice&&<p role="alert">{notice}</p>}
  <div className="meeting-members__list">
   {attendees.filter(bot=>bot!=='advisor').map(bot=><div key={bot}><img src={portrait(bot)} alt=""/><span>{names[bot]}</span>
    <button type="button" disabled={changingMember} onClick={()=>void changeMember('remove',bot)} aria-label={'移出 '+names[bot]}>移出</button></div>)}
   {availableBots.map(bot=><div key={bot.id}><img src={portrait(bot.id)} alt=""/><span>{bot.name}</span>
    <button type="button" disabled={changingMember} onClick={()=>void changeMember('invite',bot.id)} aria-label={'添加 '+bot.name}>添加</button></div>)}
   {!availableBots.length&&attendees.length===1&&<p>暂无可添加的 Bot。</p>}
  </div>
 </dialog>
 <dialog ref={dialog} className="meeting-dialog" onCancel={()=>setVoting(false)}><form onSubmit={e=>{e.preventDefault();if(!blocked)void send('vote',vote);}}><h2>发起投票</h2><label>投票问题<textarea autoFocus value={vote} onChange={e=>setVote(e.target.value)} placeholder="输入希望参会基金经理表态的问题" required maxLength={20000}/></label><p>基金经理每位一票，可选赞同、反对或弃权。总顾问汇报结果。</p>{notice&&<p role="alert">{notice}</p>}<div><button type="button" onClick={()=>setVoting(false)}>取消</button><button disabled={blocked||sending||!vote.trim()}>提交投票</button></div></form></dialog>
 </section>;
}
