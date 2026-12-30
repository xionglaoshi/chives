import {ArchiveButton} from './FundArchive';
import {StudyButton} from './FundResearch';
import {MarkdownDocument} from './MarkdownDocument';
import {createContext,useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {isFundBot,type BotSummary} from '@chives/server/protocol';
import {BotDetailsAvatar, BotPortraitPicker, botPortraitUrl} from './BotPortraitPicker';
import {BotProfile, type BotManagementPage, type BotProfileProps} from './BotProfile';
import {desk} from './deskApi';
import {type Strategy} from './strategyCatalog';
import officialIntroductions from './bot-introductions.json';
import {FundUsagePanel} from './FundUsagePanel';
import {FundPersonaRevisions} from './FundPersonaRevisions';
import {FundExportPanel} from './FundExportPanel';
import {appPath} from '../appPath';
import './BotInfoPanel.css';

const pages = [
  ['memory', 'Bot记忆'],
  ['identity', '职责与人格'],
  ['capabilities', '工具与权限'],
  ['files', '本地数据'],
] as const satisfies ReadonlyArray<readonly [BotManagementPage, string]>;

type Props = Pick<BotProfileProps,'bot'|'onOpenDeliverable'|'onOpenWorkspaceMap'|'memoryRevision'> & {
  onUpdate:(bot:BotSummary)=>void;
  onQuoteFund?:(text:string)=>void;
  onDismissDetails?:()=>void;
  marketTasks?:ReactNode;
  strategy?:Pick<Strategy,'id'|'title'>;
};

export const BotDetailsContext=createContext<(Omit<Props,"bot">&{bots:BotSummary[]})|null>(null);

export function officialBotIntroduction(botId:string):string|undefined {
  return Object.hasOwn(officialIntroductions,botId)
    ? officialIntroductions[botId as keyof typeof officialIntroductions] : undefined;
}

function ProfileDescription({name,text}:{name:string;text:string}){
  const id=useId(),body=useRef<HTMLParagraphElement>(null);
  const [expanded,toggle]=useState(false);
  const [clipped,setClipped]=useState(false);
  useEffect(()=>{
    const el=body.current;
    if(!el||expanded||typeof ResizeObserver==='undefined')return;
    const measure=()=>setClipped(el.scrollHeight>el.clientHeight+1);
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return ()=>observer.disconnect();
  },[text,expanded]);
  return <div className="bot-info__description">
    <div className="bot-info__title">
      <h2>{name}</h2>
      {(clipped||expanded)&&<button type="button" className="bot-info__more" aria-controls={id}
        aria-expanded={expanded} aria-label={expanded?'收起简介':'展开简介'}
        onClick={()=>toggle(!expanded)}>{expanded?'收起':'展开'}</button>}
    </div>
    <p id={id} ref={body} data-expanded={expanded}>{text}</p>
  </div>;
}

export function BotInfoPanel({bot,onQuoteFund,onDismissDetails,onUpdate,onOpenDeliverable,onOpenWorkspaceMap,memoryRevision,marketTasks,strategy}:Props) {
  const management=useRef<HTMLDialogElement>(null);
  const managementScroll=useRef<HTMLDivElement>(null);
  const video=useRef<HTMLDialogElement>(null);
  const managementTitle=useId();
  const videoTitle=useId();
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState<BotManagementPage|'manage'>('identity');
  const [portrait,setPortrait]=useState(false);
  const [profileResult,setProfileResult]=useState<{id:string;data:{
    role:string; introduction?:string; hasResearch?:boolean; hasIntroVideo?:boolean; editable?:boolean; exportable?:boolean; strategyGuide?:{id:string;title:string;markdown:string};
  }}>();
  const profileCopy=profileResult?.id===bot.id?profileResult.data:undefined;
  const [duties,setDuties]=useState<string>();
  const role=duties??profileCopy?.role??'';
  const [persona,setPersona]=useState<string>();
  const [error,setError]=useState('');
  const [videoError,setVideoError]=useState(false);
  const knownFund=isFundBot(bot)||!!strategy;
  const fund=knownFund||!!profileCopy?.strategyGuide;
  const query='?botId='+encodeURIComponent(bot.id);
  const introduction=bot.fundIntroduction??profileCopy?.introduction??(fund?undefined:officialBotIntroduction(bot.id));
  useEffect(()=>{
    let active=true;
    void desk<NonNullable<typeof profileCopy>>('bot-guide'+query+(knownFund?'&brief=1':'')).then(row=>{
      if(active)setProfileResult({id:bot.id,data:row});
    }).catch(()=>{});
    return ()=>{active=false;};
  },[bot.id,query,knownFund]);
  function openDetails() {
    management.current?.showModal();
    setPage('identity');
    setOpen(true);
    setError('');
    setPersona(undefined);
    setDuties(undefined);
  }
  useEffect(()=>{
    if(!open)return;
    let active=true;
    void desk<{persona:string;duties?:string}>('bot-persona'+query).then(row=>{
      if(active){setPersona(row.persona);setDuties(row.duties);}
    }).catch(()=>{if(active)setError('暂时无法读取人格设定。');});
    return ()=>{active=false;};
  },[open,query]);
  useEffect(()=>{
    if(onDismissDetails&&!management.current?.open)openDetails();
  },[bot.id,!!onDismissDetails]);
  const manageFund=bot.id!=='advisor'&&fund;
  const tabs=[...pages,...(manageFund?[['manage','Bot管理'] as const]:marketTasks?[['tasks','现有任务'] as const]:[])];
  const actions=<div className="bot-info__actions">
              <button type="button" onClick={()=>setPortrait(true)}>更换头像</button>
              <button type="button" className="bot-info__tasks" onClick={()=>{
                management.current?.close();
                window.location.hash='#/settings?tab=tasks';
              }}>任务管理</button>
            </div>;
  return <section className="bot-info" style={onDismissDetails?{display:'contents'}:undefined} aria-label="Bot资料区">
    {!onDismissDetails&&<>
    <div className="bot-info__identity">
      <BotDetailsAvatar name={bot.name} portrait={bot.portraitId} onOpen={openDetails}/>
      {bot.id==='advisor'?<button type="button" className="bot-info__guide" onClick={()=>{location.hash='/settings?tab=strategies&create=fund';}}>创建Bot</button>
        :manageFund?<ArchiveButton key={bot.id} bot={bot} select={onQuoteFund} onDetails={openDetails}/>
        :<>
          <button className="bot-info__video" type="button" aria-haspopup="dialog" onClick={()=>{setVideoError(false);video.current?.showModal();}}>
            <span aria-hidden="true">▶</span> Bot简介
          </button>
          {profileCopy?.hasResearch&&<StudyButton key={bot.id} id={bot.id} name={bot.name}/>}
        </>}
    </div>
    <ProfileDescription name={bot.name} text={introduction??(role||bot.role)}/>
    {!manageFund&&bot.id!=='advisor'&&<dialog className="bot-info__modal bot-info__video-modal" ref={video} aria-labelledby={videoTitle}
      onClose={()=>video.current?.querySelector('video')?.pause()}>
      <header><h2 id={videoTitle}>{bot.name} · Bot简介</h2><button type="button" aria-label="关闭Bot简介" onClick={()=>video.current?.close()}>×</button></header>
      {profileCopy?.hasIntroVideo?<video key={bot.id} className="bot-info__intro-player" controls playsInline preload="none"
        onError={()=>setVideoError(true)} aria-label={bot.name+'的简介视频'} src={appPath('/api/bots/'+encodeURIComponent(bot.id)+'/intro-video')}/>
        :<div className="bot-info__video-empty">Bot简介视频待上线</div>}
      {videoError&&<p role="alert">暂时无法播放简介视频。</p>}
    </dialog>}
    </>}
    <dialog className="bot-info__modal bot-info__manager" ref={management}
      aria-labelledby={managementTitle} aria-describedby={managementTitle+'-label'} onClose={()=>{setOpen(false);setPortrait(false);onDismissDetails?.();}}>
      <header className="bot-management__header">
        <img src={botPortraitUrl(bot.portraitId??'man-01')} alt="" />
        <div><h2 id={managementTitle}>{bot.name}</h2><span id={managementTitle+'-label'}>Bot详情</span></div>
        <button type="button" className="bot-management__close" aria-label="关闭 Bot详情" onClick={()=>management.current?.close()}>×</button>
      </header>
      <nav className={'bot-management__sections'+(manageFund||marketTasks?' bot-management__sections--market':'')} aria-label="Bot管理分区">
        {tabs.map(([id,label])=><button key={id} type="button" aria-pressed={page===id} onClick={()=>{
          setPage(id);managementScroll.current?.scrollTo?.(0,0);
        }}>{label}</button>)}
      </nav>
      {open && <>
        <div className="bot-management__body" ref={managementScroll}>
        {page==='capabilities'&&isFundBot(bot)&&bot.hired!==false&&
          <div className="bot-info__settings"><FundUsagePanel botId={bot.id}/></div>}
        {page==='manage'?<>
          <FundDisplayForm bot={bot} introduction={introduction} onUpdate={onUpdate}/>
          {actions}
          {marketTasks}
        </>:<BotProfile bot={bot} memoryRevision={memoryRevision??0} activeDeliverableId={null}
          managementPage={page}
          managementTasks={manageFund?undefined:marketTasks}
          managementIntro={<div className="bot-info__settings">
            <section aria-labelledby="bot-management-role">
              <h3 id="bot-management-role">职责说明</h3>
              <MarkdownDocument>{role||bot.role}</MarkdownDocument>
            </section>
            <section aria-labelledby="bot-management-persona">
              <h3 id="bot-management-persona">人格设定</h3>
              {error ? <p role="alert">{error}</p> : <MarkdownDocument>{persona??'正在读取人格设定…'}</MarkdownDocument>}
              {profileCopy?.editable&&persona!==undefined&&<FundPersonaRevisions botId={bot.id} persona={persona} onChange={setPersona}/>}
            </section>
            {profileCopy?.exportable&&<FundExportPanel key={bot.id} botId={bot.id}/>}
            {!manageFund&&actions}
          </div>}
          onOpenConversation={()=>management.current?.close()}
          onOpenDeliverable={(item,trigger)=>{management.current?.close();onOpenDeliverable(item,trigger);}}
          onOpenWorkspaceMap={id=>{management.current?.close();onOpenWorkspaceMap?.(id);}} />}
        </div>
        {portrait&&<BotPortraitPicker bot={bot} onClose={()=>setPortrait(false)} onSaved={updated=>{onUpdate(updated);setPortrait(false);}}/>}
      </>}
    </dialog>
  </section>;
}

function FundDisplayForm({bot,introduction,onUpdate}:{bot:BotSummary;introduction:string|undefined;onUpdate:Props['onUpdate']}){
  const [name,setName]=useState(bot.name);
  const [draft,setDraft]=useState<string>();
  const [message,notify]=useState('');
  const [busy,setBusy]=useState(false);
  const intro=draft??introduction??'';
  const count=Array.from(intro).length;
  async function save(){
    if(busy)return;
    if(!/^\p{Script=Han}{3,10}$/u.test(name.trim()))return notify('中文名须为 3～10 个汉字。');
    if(!intro.trim()||count>100)return notify('详细介绍须为 1～100 字。');
    setBusy(true);
    try{
      const updated=await desk<BotSummary>('fund-display?botId='+encodeURIComponent(bot.id),'PUT',{name:name.trim(),introduction:intro.trim()});
      onUpdate(updated);
      setName(updated.name);
      setDraft(updated.fundIntroduction);
      notify('已保存，联网后同步到 Bot 市场。');
    }catch(e){notify(e instanceof Error?e.message:'保存失败，请重试。');}
    finally{setBusy(false);}
  }
  return <form className="fund-display" onSubmit={e=>{e.preventDefault();void save();}}>
    <label>英文名 · Bot ID（不可修改）<input readOnly value={bot.id}/></label>
    <label>中文名<input value={name} disabled={busy} onChange={e=>{setName(e.target.value);notify('');}} placeholder="3～10 个汉字"/></label>
    <label>详细介绍 · {count}/100<textarea rows={4} disabled={busy} value={intro} onChange={e=>{setDraft(e.target.value);notify('');}}/></label>
    <small>中文名、详细介绍和头像会在 Bot 市场公开。新版简介用第一人称写 90～100 字，讲清收益机会、选股和买卖时机。</small>
    <div><button className="bot-info__tasks" disabled={busy} type="submit">{busy?'保存中…':'保存资料'}</button> <span role="status">{message}</span></div>
  </form>;
}
