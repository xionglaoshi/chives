import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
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
  marketTasks?:ReactNode;
  strategy?:Pick<Strategy,'id'|'title'>;
};

export function officialBotIntroduction(botId:string):string|undefined {
  return Object.hasOwn(officialIntroductions,botId)
    ? officialIntroductions[botId as keyof typeof officialIntroductions] : undefined;
}

export function BotInfoPanel({bot,onUpdate,onOpenDeliverable,onOpenWorkspaceMap,memoryRevision,marketTasks,strategy}:Props) {
  const management=useRef<HTMLDialogElement>(null);
  const managementScroll=useRef<HTMLDivElement>(null);
  const video=useRef<HTMLDialogElement>(null);
  const managementTitle=useId();
  const videoTitle=useId();
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState<BotManagementPage>('memory');
  const [portrait,setPortrait]=useState(false);
  const [profileResult,setProfileResult]=useState<{id:string;data:{
    role:string; introduction?:string; hasIntroVideo?:boolean; editable?:boolean; exportable?:boolean; strategyGuide?:{id:string;title:string;markdown:string};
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
  const introduction=profileCopy?.introduction??(fund?undefined:officialBotIntroduction(bot.id));
  useEffect(()=>{
    const ticket=++current.current;
    setShowGuide(false);setGuideError('');
    void desk<NonNullable<typeof profileCopy>>('bot-guide'+query).then(row=>{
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
  return <><section className="bot-info" aria-label="Bot资料区">
    <div className="bot-info__identity">
      <img alt="" src={botPortraitUrl(bot.portraitId??'man-01')}/>
      <strong>{bot.name}</strong>
    </div>
    <div className={introduction?'bot-info__description bot-info__description--introduction':'bot-info__description'}>
      <p>{introduction??(role||bot.role)}</p>
    </div>
    <div className="bot-info__media">
      <button type="button" className="bot-info__guide" aria-haspopup="dialog" onClick={()=>openManagement('identity')}>Bot详情</button>
      {bot.id==='advisor'?<button type="button" className="bot-info__guide" onClick={()=>{location.hash='/settings?tab=strategies&create=fund';}}>创建Bot</button>:(!fund||profileCopy?.hasIntroVideo)&&
      <button className="bot-info__video" type="button" aria-haspopup="dialog" onClick={()=>{setVideoError(false);video.current?.showModal();}}>
        <span aria-hidden="true">▶</span><span>Bot简介</span>
      </button>}
      {bot.id!=='advisor'&&fund&&<button className="bot-info__guide" type="button" aria-haspopup="dialog" onClick={()=>void openGuide()}>
        策略详解
      </button>}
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
    <dialog className="bot-info__modal bot-info__manager" ref={management}
      aria-labelledby={managementTitle} aria-describedby={managementTitle+'-label'} onClose={()=>{setOpen(false);setPortrait(false);}}>
      <header className="bot-management__header">
        <img src={botPortraitUrl(bot.portraitId??'man-01')} alt="" />
        <div><h2 id={managementTitle}>{bot.name}</h2><span id={managementTitle+'-label'}>Bot详情</span></div>
        <button type="button" className="bot-management__close" aria-label="关闭 Bot详情" onClick={()=>management.current?.close()}>×</button>
      </header>
      <nav className={'bot-management__sections'+(marketTasks?' bot-management__sections--market':'')} aria-label="Bot管理分区">
        {(marketTasks?[...pages,['tasks','现有任务'] as const]:pages).map(([id,label])=><button key={id} type="button" aria-pressed={page===id} onClick={()=>{
          setPage(id);managementScroll.current?.scrollTo?.(0,0);
        }}>{label}</button>)}
      </nav>
      {open && <>
        <div className="bot-management__body" ref={managementScroll}>
        <BotProfile bot={bot} memoryRevision={memoryRevision??0} activeDeliverableId={null}
          managementPage={page}
          managementTasks={marketTasks}
          managementIntro={<div className="bot-info__settings">
            <section aria-labelledby="bot-management-role">
              <h3 id="bot-management-role">职责说明</h3>
              <p>{role||bot.role}</p>
            </section>
            <section aria-labelledby="bot-management-persona">
              <h3 id="bot-management-persona">人格设定</h3>
              {error ? <p role="alert">{error}</p> : <p className="bot-info__persona-text">{persona??'正在读取人格设定…'}</p>}
              {profileCopy?.editable&&persona!==undefined&&<FundPersonaRevisions botId={bot.id} persona={persona} onChange={setPersona}/>}
            </section>
            {isFundBot(bot)&&bot.hired!==false&&<FundUsagePanel botId={bot.id}/>}
            {profileCopy?.exportable&&<FundExportPanel key={bot.id} botId={bot.id}/>}
            <div className="bot-info__actions">
              <button type="button" onClick={()=>setPortrait(true)}>更换头像</button>
              <button type="button" className="bot-info__tasks" onClick={()=>{
                management.current?.close();
                window.location.hash='#/settings?tab=tasks';
              }}>任务管理</button>
            </div>
          </div>}
          onOpenConversation={()=>management.current?.close()}
          onOpenDeliverable={(item,trigger)=>{management.current?.close();onOpenDeliverable(item,trigger);}}
          onOpenWorkspaceMap={id=>{management.current?.close();onOpenWorkspaceMap?.(id);}} />
        </div>
        {portrait&&<BotPortraitPicker bot={bot} onClose={()=>setPortrait(false)} onSaved={updated=>{onUpdate(updated);setPortrait(false);}}/>}
      </>}
    </dialog>
  </section>
    {showGuide&&guide&&<StrategyGuideDialog key={guide.id} strategy={guide} onClose={()=>setShowGuide(false)}/>}
  </>;
}
