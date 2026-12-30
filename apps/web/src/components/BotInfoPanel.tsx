import {ArchiveButton} from './FundArchive';
import {StudyButton} from './FundResearch';
import {MarkdownDocument} from './MarkdownDocument';
import {createContext,useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {isFundBot,type BotSummary} from '@chives/server/protocol';
import {BotPortraitPicker, botPortraitUrl} from './BotPortraitPicker';
import {BotProfile, type BotManagementPage, type BotProfileProps} from './BotProfile';
import {desk} from './deskApi';
import {StrategyGuideDialog} from './StrategyGuide';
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
  onDismissDetails?:()=>void;
  marketTasks?:ReactNode;
  strategy?:Pick<Strategy,'id'|'title'>;
};

export const BotDetailsContext=createContext<(Omit<Props,"bot">&{bots:BotSummary[]})|null>(null);

export function officialBotIntroduction(botId:string):string|undefined {
  return Object.hasOwn(officialIntroductions,botId)
    ? officialIntroductions[botId as keyof typeof officialIntroductions] : undefined;
}

export function BotInfoPanel({bot,onDismissDetails,onUpdate,onOpenDeliverable,onOpenWorkspaceMap,memoryRevision,marketTasks,strategy}:Props) {
  const management=useRef<HTMLDialogElement>(null);
  const managementScroll=useRef<HTMLDivElement>(null);
  const video=useRef<HTMLDialogElement>(null);
  const managementTitle=useId();
  const videoTitle=useId();
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState<BotManagementPage|'manage'>('memory');
  const [portrait,setPortrait]=useState(false);
  const [profileResult,setProfileResult]=useState<{id:string;data:{
    role:string; introduction?:string; hasResearch?:boolean; hasIntroVideo?:boolean; editable?:boolean; exportable?:boolean; strategyGuide?:{id:string;title:string;markdown:string};
  }}>();
  const profileCopy=profileResult?.id===bot.id?profileResult.data:undefined;
  const role=profileCopy?.role??'';
  const [persona,setPersona]=useState<string>();
  const [error,setError]=useState('');
  const [videoError,setVideoError]=useState(false);
  const [showGuide,setShowGuide]=useState(false);
  const [guideError,setGuideError]=useState('');
  const guide=profileCopy?.strategyGuide;
  const fund=isFundBot(bot)||!!strategy||!!guide;
  const current=useRef(0);
  async function openGuide(){
    const ticket=++current.current;
    setGuideError('');
    try{
      const data=await desk<NonNullable<typeof profileCopy>>('bot-guide'+query);
      if(ticket!==current.current)return;
      if(!data.strategyGuide?.markdown?.trim())throw Error();
      setProfileResult({id:bot.id,data});
      setShowGuide(true);
    }catch{if(ticket===current.current)setGuideError('无法读取本机策略文件，请重试。');}
  }
  const query='?botId='+encodeURIComponent(bot.id);
  const introduction=bot.fundIntroduction??profileCopy?.introduction??(fund?undefined:officialBotIntroduction(bot.id));
  useEffect(()=>{
    const ticket=++current.current;
    setShowGuide(false);setGuideError('');
    void desk<NonNullable<typeof profileCopy>>('bot-guide'+query+(isFundBot(bot)&&!marketTasks?'&brief=1':'')).then(row=>{
      if(ticket===current.current)setProfileResult({id:bot.id,data:row});
    }).catch(()=>{});
    return ()=>{current.current++;};
  },[bot.id,query]);
  function openManagement(target?:BotManagementPage) {
    management.current?.showModal();
    setPage(target??bot.fundCards?.profileTab??'memory');
    setOpen(true);
    setError('');
    setPersona(undefined);
    void desk<{persona:string}>('bot-persona'+query).then(row=>setPersona(row.persona))
      .catch(()=>setError('暂时无法读取人格设定。'));
  }
  useEffect(()=>{
    if(onDismissDetails&&!management.current?.open)openManagement('identity');
  },[bot.id,!!onDismissDetails]);
  const [showIntro,toggleIntro]=useState(false);
  const manageFund=bot.id!=='advisor'&&fund;
  const tabs=[...pages,...(manageFund?[['manage','Bot管理'] as const]:marketTasks?[['tasks','现有任务'] as const]:[])];
  const actions=<div className="bot-info__actions">
              <button type="button" onClick={()=>setPortrait(true)}>更换头像</button>
              <button type="button" className="bot-info__tasks" onClick={()=>{
                management.current?.close();
                window.location.hash='#/settings?tab=tasks';
              }}>任务管理</button>
            </div>;
  return <><section className={manageFund&&!marketTasks?'bot-info bot-info--fund':'bot-info'} style={onDismissDetails?{display:'contents'}:undefined} aria-label="Bot资料区">
    {!onDismissDetails&&<>
    <div className="bot-info__identity">
      <img alt="" src={botPortraitUrl(bot.portraitId??'man-01')}/>
      <strong>{bot.name}</strong>
      <button type="button" className="bot-info__more" aria-expanded={showIntro}
        onClick={()=>toggleIntro(!showIntro)}>{showIntro?'收起简介':'展开简介'}</button>
    </div>
    <div data-expanded={showIntro} className={introduction?'bot-info__description bot-info__description--introduction':'bot-info__description'}>
      <p>{introduction??(role||bot.role)}</p>
    </div>
    <div className="bot-info__media">
      <button type="button" className="bot-info__guide" aria-haspopup="dialog" onClick={()=>openManagement('identity')}>Bot详情</button>
      {manageFund&&!marketTasks?<ArchiveButton key={bot.id} bot={bot}/>:<>
      {bot.id==='advisor'?<button type="button" className="bot-info__guide" onClick={()=>{location.hash='/settings?tab=strategies&create=fund';}}>创建Bot</button>:(!fund||profileCopy?.hasIntroVideo)&&
      <button className="bot-info__video" type="button" aria-haspopup="dialog" onClick={()=>{setVideoError(false);video.current?.showModal();}}>
        <span aria-hidden="true">▶</span><span>Bot简介</span>
      </button>}
      {bot.id!=='advisor'&&fund&&<button className="bot-info__guide" type="button" aria-haspopup="dialog" onClick={()=>void openGuide()}>
        策略详解
      </button>}
      {profileCopy?.hasResearch&&<StudyButton key={bot.id} id={bot.id} name={bot.name}/>}
      </>}
    </div>
    {guideError&&<small role="alert" style={{gridColumn:"1 / -1"}}>{guideError}</small>}
    <dialog className="bot-info__modal bot-info__video-modal" ref={video} aria-labelledby={videoTitle}
      onClose={()=>video.current?.querySelector('video')?.pause()}>
      <header><h2 id={videoTitle}>{bot.name} · Bot简介</h2><button type="button" aria-label="关闭Bot简介" onClick={()=>video.current?.close()}>×</button></header>
      {profileCopy?.hasIntroVideo?<video key={bot.id} className="bot-info__intro-player" controls playsInline preload="none"
        onError={()=>setVideoError(true)} aria-label={bot.name+'的简介视频'} src={appPath('/api/bots/'+encodeURIComponent(bot.id)+'/intro-video')}/>
        :<div className="bot-info__video-empty">Bot简介视频待上线</div>}
      {videoError&&<p role="alert">暂时无法播放简介视频。</p>}
    </dialog>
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
              <p>{role||bot.role}</p>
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
  </section>
    {showGuide&&guide&&<StrategyGuideDialog key={guide.id} strategy={guide} onClose={()=>setShowGuide(false)}/>}
  </>;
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
