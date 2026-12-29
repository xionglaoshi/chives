import {SidebarVersion} from './SidebarVersion';
import {ideasEnabled} from '../appPath';
import { SidebarToggleIcon } from './SidebarToggleIcon';
import {BoardIcon} from './BoardIcon';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';

import type { BotSummary } from '@chives/server/protocol';

import { defaultEntry, routeHash, workbenchTools, type WorkbenchTool } from '../utils/routes';
import { Logo } from '../brand/Logo';
import { BotList, BotRail } from './BotList';
import { desk, type Preferences } from './deskApi';
import './Sidebar.css';

const shortcuts=['battle','watchlist','ideas','meeting'] as const;
type Shortcut=typeof shortcuts[number];
const shortcutStorage='chives.sidebar.shortcuts.v1';
function restoreShortcuts(){
 let saved:{order?:unknown;hidden?:unknown}={};
 try{saved=JSON.parse(localStorage.getItem(shortcutStorage)??'{}')??{};}catch{/* local preference only */}
 const clean=(v:unknown):Shortcut[]=>Array.isArray(v)?v.filter((x):x is Shortcut=>shortcuts.includes(x)):[];
 return {order:[...new Set([...clean(saved.order),...shortcuts])],hidden:clean(saved.hidden)};
}
function Shortcuts({market,battle,tool,showMarket,showBattle,open}:{
 market:boolean;battle:boolean;tool:WorkbenchTool|null;showMarket:()=>void;showBattle:()=>void;open:(id:WorkbenchTool)=>void}){
 const [prefs,set]=useState(restoreShortcuts),[more,expand]=useState(false);
 const [target,hover]=useState<Shortcut>(),drag=useRef<Shortcut|undefined>(undefined);
 const entries=prefs.order.filter(k=>k!=='ideas'||ideasEnabled);
 const visible=entries.filter(k=>!prefs.hidden.includes(k)),hidden=entries.filter(k=>prefs.hidden.includes(k));
 function save(next:typeof prefs){
   set(next);
   try{localStorage.setItem(shortcutStorage,JSON.stringify(next));}catch{/* usable in current tab */}
 }
 function move(from:Shortcut,to:Shortcut){
   if(!visible.includes(from)||!visible.includes(to)||from===to)return;
   const order=prefs.order.filter(k=>k!==from);
   order.splice(prefs.order.indexOf(to),0,from);
   save({...prefs,order});
 }
 const icon={
   watchlist:'M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z',
   ideas:'M17 10a7 7 0 1 1-14 0a7 7 0 0 1 14 0m-2 5 6 6M7 10l2 2 4-4',
   meeting:'M16.5 12.5a4.5 4.5 0 1 1-9 0a4.5 4.5 0 0 1 9 0M13.55 4a1.55 1.55 0 1 1-3.1 0a1.55 1.55 0 0 1 3.1 0M6.15 17a1.55 1.55 0 1 1-3.1 0a1.55 1.55 0 0 1 3.1 0M20.95 17a1.55 1.55 0 1 1-3.1 0a1.55 1.55 0 0 1 3.1 0'
 };
 function row(id:Shortcut,pinned:boolean){
   const name=id==='battle'?'AI大逃杀':workbenchTools[id],label=(pinned?'取消固定':'固定')+name;
   return <div className="shortcut-row" key={id} draggable={pinned} data-drop={target===id}
    onDragStart={e=>{drag.current=id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',id);}}
    onDragOver={e=>{if(pinned&&drag.current){e.preventDefault();hover(id);}}}
    onDragEnd={()=>{drag.current=undefined;hover(undefined);}}
    onDrop={e=>{if(drag.current&&pinned){e.preventDefault();move(drag.current,id);}drag.current=undefined;hover(undefined);}}>
    <button type="button" aria-label={name} title={pinned?name+' · 拖动排序，或按 Alt + ↑ / ↓':name}
     aria-current={(id==='battle'?battle:tool===id)?'page':undefined}
     onKeyDown={e=>{if(pinned&&e.altKey&&['ArrowUp','ArrowDown'].includes(e.key)){
       e.preventDefault();const to=visible[visible.indexOf(id)+(e.key==='ArrowUp'?-1:1)];if(to)move(id,to);
     }}} onClick={()=>{expand(false);if(id==='battle')showBattle();else open(id);}}>
     {id==='battle'?<BoardIcon board="surge"/>:<svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon[id]}/></svg>}<span>{name}</span>
    </button>
    <button type="button" className="shortcut-pin" aria-label={label} title={label} aria-pressed={pinned}
      onClick={()=>{save({...prefs,hidden:pinned?[...prefs.hidden,id]:prefs.hidden.filter(k=>k!==id)});if(!pinned&&hidden.length===1)expand(false);}}>
     <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 3 7 7-2 1-2-1-4 5 .5 3L6 10.5l3 .5 5-4-1-2zM9 15l-6 6"/></svg>
    </button>
   </div>;
 }
 return <section className="desk-shortcuts" aria-label="快捷入口区">
  <button type="button" aria-label="Bot市场" title="Bot市场" aria-current={market?'page':undefined} onClick={showMarket}>
   <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11v10h16V11M3 8l2-5h14l2 5M3 8v1a3 3 0 0 0 6 0V8m0 0v1a3 3 0 0 0 6 0V8m0 0v1a3 3 0 0 0 6 0V8M9 21v-6h6v6"/></svg>
   <span>Bot市场</span>
  </button>
  {visible.map(id=>row(id,true))}
  {!!hidden.length&&<><button type="button" title="更多入口" aria-label="更多入口" aria-expanded={more} onClick={()=>expand(!more)}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h1m6 0h1m6 0h1" strokeWidth="3"/></svg><span>更多入口</span></button>
    {more&&<div className="shortcut-more">{hidden.map(id=>row(id,false))}</div>}</>}
 </section>;
}

const recommendation = `推荐你试试 Chives 老韭菜。连接自己的 AI Agent，就能在本机做 A 股研究、创建模拟交易 Bot，也能在市场查看策略、克隆改造并参与比赛。仅模拟交易，公开 Bot 的策略和模拟记录会同步到市场。模型和数据服务由你自行选择。

官网地址：
https://github.com/xionglaoshi/chives

一键安装：

（1）Linux、macOS、WSL2（在终端中输入）

curl -fsSL https://raw.githubusercontent.com/xionglaoshi/chives/main/deploy/installer.sh | bash

（2）Windows （在PowerShell中输入）

iex (irm https://raw.githubusercontent.com/xionglaoshi/chives/main/deploy/installer.ps1)`;

const widthKey = 'chives.sidebar.width';
const defaultWidth = 264;
const maxWidth = 420;

export function minimumSidebarWidth(nav: HTMLElement): number {
  const style = getComputedStyle(nav);
  const pixels = (value: string) => Number.parseFloat(value) || 0;
  const borderAndPadding = pixels(style.borderInlineEndWidth) + pixels(style.borderInlineStartWidth);
  let minimum = 0;
  for (const button of nav.querySelectorAll('.desk-shortcuts button')) {
    const label = button.querySelector('span');
    const icon = button.querySelector('svg');
    if (!label || !icon) continue;
    const buttonStyle = getComputedStyle(button);
    minimum = Math.max(minimum, label.getBoundingClientRect().width + icon.getBoundingClientRect().width +
      pixels(buttonStyle.paddingInlineStart) + pixels(buttonStyle.paddingInlineEnd) + pixels(buttonStyle.columnGap));
  }
  // Compact mode removes the outer padding to center the icons.
  const padding = nav.classList.contains('sidebar--compact')
    ? 2 * pixels(style.getPropertyValue('--space-6'))
    : pixels(style.paddingInlineStart) + pixels(style.paddingInlineEnd);
  const shortcutMinimum = minimum + padding + borderAndPadding + 1;
  const lines = nav.querySelectorAll('.bot-row__line');
  if (!lines.length) return Math.ceil(Math.max(shortcutMinimum, Number(nav.dataset.botWidthMinimum) || 0));

  let botMinimum = 0;
  const navWidth = nav.getBoundingClientRect().width;
  for (const line of lines) {
    const name = line.querySelector('.bot-row__name');
    const status = line.querySelector('.bot-row__status');
    if (!name || !status) continue;
    const unread = line.querySelector('.bot-row__unread');
    botMinimum = Math.max(botMinimum, navWidth - line.getBoundingClientRect().width
      + 3 * pixels(getComputedStyle(name).fontSize)
      + pixels(getComputedStyle(line).columnGap)
      + status.getBoundingClientRect().width
      + (unread?.getBoundingClientRect().width ?? 0));
  }
  return Math.ceil(Math.max(shortcutMinimum, botMinimum));
}

export interface SidebarProps {
  bots: BotSummary[];
  selectedId: string | null;
  loading: boolean;
  /** Collapse the list to an avatar rail while a deliverable preview is open. */
  compact?: boolean;
  phone?: boolean;
  onHome?: () => void;
  /** True while the all-bots overview is the current route. */
  allBotsActive?: boolean;
  marketActive?: boolean;
  onShowMarket: () => void;
  /** True while the settings page is the current route. */
  settingsActive?: boolean;
  onSelect: (botId: string) => void;
  activeTool: WorkbenchTool | null;
  onTool: (tool:WorkbenchTool)=>void;
  onShowAll: () => void;
  onOpenSettings: (tab?: 'billing' | 'help') => void;
}

function SidebarSkeleton(): ReactElement {
  return (
    <div className="sidebar__skeleton" aria-hidden="true">
      {Array.from({ length: 5 }, (_, index) => (
        <div className="sidebar__skeleton-row" key={index}>
          <span className="skeleton sidebar__skeleton-avatar" />
          <span className="skeleton sidebar__skeleton-line" />
        </div>
      ))}
    </div>
  );
}

export function Sidebar({
  bots,
  selectedId,
  loading,
  compact: previewOpen = false,
  phone = false, onHome,
  allBotsActive = false,
  marketActive = false, onShowMarket,
  settingsActive = false,
  activeTool, onTool,
  onSelect,
  onShowAll,
  onOpenSettings
}: SidebarProps): ReactElement {
  const accountMenu = useRef<HTMLDivElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const accountMenuId = useId();
  const recommendationTitleId = useId();
  const recommendationDialog = useRef<HTMLDialogElement>(null);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [usage, setUsage] = useState('正在查询…');
  const [usageRequest, setUsageRequest] = useState(false);
  async function readUsage() {
    if (usageRequest) return;
    setUsageRequest(true);
    try {
      const bill=await desk<{periods:{day:Record<string,{all:{calls:number;tokens:number;unknown:number;pending:number}}>}}>('billing');
      const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
      const v=bill.periods.day[day]?.all;
      setUsage(!v?.calls?'今日暂无调用':'今日 '+v.calls+' 次 · '+(v.unknown+v.pending===v.calls?'用量未回传':(v.unknown+v.pending?'已知 ':'')+v.tokens.toLocaleString()+' Tokens'));
    } catch {
      setUsage('账户用量暂不可用');
    } finally {
      setUsageRequest(false);
    }
  }
  async function copyRecommendation() {
    try {
      await navigator.clipboard.writeText(recommendation);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  }
  const [profile, setProfile] = useState<Pick<Preferences, 'name' | 'avatar'> | null>(null);
  const [brokenAvatar, setBrokenAvatar] = useState('');
  useEffect(() => {
    let active = true;
    void desk<Preferences>('prefs').then(({ name, avatar }) => {
      if (active) setProfile({ name, avatar });
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const displayName = profile?.name.trim() || '无名老韭菜';
  const avatar = profile?.avatar && profile.avatar !== brokenAvatar ? profile.avatar : '';
  function positionAccountMenu() {
    const panel = accountMenu.current;
    const anchor = accountButton.current?.getBoundingClientRect();
    if (!panel || !anchor) return;
    const width = Math.min(Math.max(anchor.width, 232), innerWidth - 16);
    panel.style.setProperty('--account-left', `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`);
    panel.style.setProperty('--account-bottom', `${innerHeight - anchor.top + 6}px`);
    panel.style.setProperty('--account-width', `${width}px`);
  }
  function chooseAccountAction(action: () => void) {
    accountMenu.current?.hidePopover?.();
    action();
  }

  const navRef = useRef<HTMLElement>(null);
  const resize = useRef<{ x: number; width: number; minimum: number } | null>(null);
  const [width, setWidth] = useState(() => {
    try { return Math.max(72, Math.min(maxWidth, Number(localStorage.getItem(widthKey)) || defaultWidth)); }
    catch { return defaultWidth; }
  });
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('chives.sidebar.collapsed') === 'true'; } catch { return false; }
  });
  const [previewExpanded, setPreviewExpanded] = useState(false);
  useEffect(() => { if (!previewOpen) setPreviewExpanded(false); }, [previewOpen]);
  const compact = !phone && (previewOpen ? !previewExpanded : collapsed);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (phone || compact || !nav?.offsetWidth || loading && !bots.length) return;
    const minimum = minimumSidebarWidth(nav);
    nav.dataset.botWidthMinimum = String(minimum);
    if (resize.current) resize.current.minimum = minimum;
    if (nav.getBoundingClientRect().width >= minimum) return;
    setWidth(minimum);
    if (previewOpen) setPreviewExpanded(false);
    else {
      setCollapsed(true);
      try {
        localStorage.setItem(widthKey, String(minimum));
        localStorage.setItem('chives.sidebar.collapsed', 'true');
      } catch { /* Session state remains usable. */ }
    }
  }, [bots, compact, loading, phone, previewOpen, width]);
  const toggleLabel = compact ? '展开侧边栏' : '收起侧边栏';
  function toggleSidebar() {
    if (previewOpen) { setPreviewExpanded(!previewExpanded); return; }
    setCollapsed(!collapsed);
    try { localStorage.setItem('chives.sidebar.collapsed', String(!collapsed)); } catch { /* Session state remains usable. */ }
  }
  function resizeSidebar(requested: number, minimum: number) {
    const nextCollapsed = requested < minimum;
    if (previewOpen) setPreviewExpanded(!nextCollapsed);
    else {
      setCollapsed(nextCollapsed);
      try { localStorage.setItem('chives.sidebar.collapsed', String(nextCollapsed)); } catch { /* Optional persistence. */ }
    }
    if (!nextCollapsed) {
      const nextWidth = Math.max(minimum, Math.min(maxWidth, Math.floor(innerWidth * 0.45), Math.round(requested)));
      setWidth(nextWidth);
      try { localStorage.setItem(widthKey, String(nextWidth)); } catch { /* Optional persistence. */ }
    }
  }

  return (
    <nav ref={navRef} className={`sidebar${compact ? ' sidebar--compact' : ''}${!compact && width < 175 ? ' sidebar--narrow' : ''}`}
      aria-label="Bot 列表" style={{ '--sidebar-width': `${width}px` } as CSSProperties}>
      <div className="sidebar__brand">
        <div className="sidebar__identity">
        <a className="sidebar__home" onClick={onHome} href={routeHash(defaultEntry)} aria-label="Chives，返回首页" title="返回首页">
          <Logo size={28} title="Chives" />
          <span className="sidebar__wordmark">Chives</span>
        </a>
        <SidebarVersion home={routeHash(defaultEntry)} onHome={onHome}/>
        </div>
        {!phone && <button type="button" className="sidebar__toggle" aria-expanded={!compact}
          aria-label={toggleLabel} title={toggleLabel} onClick={toggleSidebar}>
          <SidebarToggleIcon collapsed={compact} />
        </button>}
      </div>
      <Shortcuts market={!!marketActive} battle={!!allBotsActive} tool={activeTool} showMarket={onShowMarket} showBattle={onShowAll} open={onTool}/>
      <hr className="sidebar__divider" />
      {loading && bots.length === 0 ? (
        <SidebarSkeleton />
      ) : compact ? (
        <BotRail bots={bots} selectedId={selectedId} onSelect={onSelect} />
      ) : (
        <BotList bots={bots} selectedId={selectedId} onSelect={onSelect} />
      )}
      <div className="sidebar__footer" role="group" aria-label="设置区">
        <hr className="sidebar__divider" />
        <button type="button" className="sidebar__account" ref={accountButton}
          aria-label={displayName} title={`更多选项（${displayName}）`} {...{ popovertarget: accountMenuId }}
          onClick={() => {
            positionAccountMenu();
            if (!accountMenu.current?.matches(':popover-open')) void readUsage();
          }}>
          {avatar ? <img className="sidebar__account-avatar" src={avatar} alt=""
            onError={() => setBrokenAvatar(avatar)} /> :
            <svg className="sidebar__account-avatar sidebar__account-avatar--default" viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="16" cy="16" r="16" fill="#ececef" />
              <circle cx="16" cy="12" r="4.5" fill="#151515" />
              <path d="M7.8 25a8.2 8.2 0 0 1 16.4 0Z" fill="#151515" />
            </svg>}
          <span className="sidebar__account-name">{displayName}</span>
          <svg className="sidebar__account-more" width="18" height="18" viewBox="0 0 24 24"
            fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.7" />
            <circle cx="12" cy="12" r="1.7" />
            <circle cx="19" cy="12" r="1.7" />
          </svg>
        </button>
        <div className="sidebar__account-menu" id={accountMenuId} ref={accountMenu} {...{ popover: "auto" }}
          aria-label="用户菜单">
          <button type="button" className="sidebar__all" onClick={() => chooseAccountAction(() => {
            setCopyStatus('idle');
            recommendationDialog.current?.showModal();
          })}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 16V3m-4 4 4-4 4 4M6 10H4v11h16V10h-2" />
            </svg>
            <span>向好友推荐 Chives</span>
          </button>
          <button type="button" className="sidebar__all" onClick={() => chooseAccountAction(() => onOpenSettings('help'))}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1.2-1.5 2.5m0 3h.01" />
            </svg>
            <span>帮助</span>
          </button>
          <button type="button" className="sidebar__all" aria-label={workbenchTools.data} title={workbenchTools.data}
            aria-current={activeTool==='data'?'page':undefined} onClick={() => chooseAccountAction(() => onTool('data'))}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
              <ellipse cx="12" cy="5" rx="8" ry="3" />
              <path d="M4 5v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0" />
            </svg>
            <span>{workbenchTools.data}</span>
          </button>
          <button type="button" className="sidebar__all" onClick={() => chooseAccountAction(() => onOpenSettings('billing'))}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 20V4h14v16l-3-2-4 2-4-2-3 2zM8 9h8M8 13h6" />
            </svg>
            <span className="sidebar__menu-copy"><span>用量账单</span><small aria-live="polite">{usage}</small></span>
          </button>
          <button
            type="button"
            className={`sidebar__all${settingsActive ? ' sidebar__all--active' : ''}`}
            onClick={() => chooseAccountAction(() => onOpenSettings())}
            aria-current={settingsActive ? 'page' : undefined}
            title="设置"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 15.2a3.2 3.2 0 100-6.4 3.2 3.2 0 000 6.4z" />
              <path d="M19.4 15a1.7 1.7 0 00.34 1.88l.06.06a2 2 0 11-2.83 2.83l-.06-.06A1.7 1.7 0 0015 19.4a1.7 1.7 0 00-1 1.56V21a2 2 0 11-4 0v-.09A1.7 1.7 0 009 19.4a1.7 1.7 0 00-1.88.34l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.7 1.7 0 004.6 15a1.7 1.7 0 00-1.56-1H3a2 2 0 110-4h.09A1.7 1.7 0 004.6 9a1.7 1.7 0 00-.34-1.88l-.06-.06a2 2 0 112.83-2.83l.06.06A1.7 1.7 0 009 4.6a1.7 1.7 0 001-1.56V3a2 2 0 114 0v.09A1.7 1.7 0 0015 4.6a1.7 1.7 0 001.88-.34l.06-.06a2 2 0 112.83 2.83l-.06.06A1.7 1.7 0 0019.4 9a1.7 1.7 0 001.56 1H21a2 2 0 110 4h-.09a1.7 1.7 0 00-1.51 1z" />
            </svg>
            <span className="sidebar__all-label">设置</span>
          </button>
        </div>
      </div>
      <dialog className="sidebar__recommendation" ref={recommendationDialog} aria-labelledby={recommendationTitleId}>
        <button type="button" className="sidebar__recommendation-close" aria-label="关闭推荐信"
          onClick={() => recommendationDialog.current?.close()}>×</button>
        <header>
          <Logo size={44} title="" />
          <h2 id={recommendationTitleId}>老韭菜 <span>Chives</span></h2>
        </header>
        <p>谢谢你愿意把 Chives 推荐给朋友。</p>
        <p>Chives 还在持续开发。我们想用 AI 帮老韭菜把查行情、读财报、跟踪自选股这些事做得更扎实。也希望有更多人用起来，告诉我们哪里顺手、哪里还需要改。你的分享和他们的反馈，都会帮我们把 Chives 做得更好。</p>
        <button type="button" className="sidebar__recommendation-copy" onClick={() => void copyRecommendation()}>
          {copyStatus === 'copied' ? '已复制推荐信息' : '一键复制推荐信息'}
        </button>
        {copyStatus === 'copied' && <span role="status" className="sidebar__copy-status">推荐信息已复制，可以发给朋友。</span>}
        {copyStatus === 'failed' && <label className="sidebar__copy-status">请选中下方文字手动复制
          <textarea readOnly value={recommendation} onFocus={event => event.currentTarget.select()} />
        </label>}
      </dialog>
      {!phone && <div className="sidebar__resize" role="separator" tabIndex={0}
        aria-label="调整左侧栏宽度" aria-orientation="vertical"
        aria-valuemin={72} aria-valuemax={maxWidth} aria-valuenow={compact ? 72 : width}
        onPointerDown={event => {
          if (event.button !== 0 || !navRef.current) return;
          event.preventDefault();
          resize.current = { x: event.clientX, width: navRef.current.getBoundingClientRect().width,
            minimum: minimumSidebarWidth(navRef.current) };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const drag = resize.current;
          if (drag) resizeSidebar(drag.width + event.clientX - drag.x, drag.minimum);
        }}
        onLostPointerCapture={() => { resize.current = null; }}
        onKeyDown={event => {
          if (!navRef.current || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          const minimum = minimumSidebarWidth(navRef.current);
          resizeSidebar(compact ? (event.key === 'ArrowRight' ? (navRef.current.dataset.botWidthMinimum ? minimum : Math.max(width, minimum)) : 72)
            : width + (event.key === 'ArrowRight' ? 16 : -16), minimum);
        }} />}
    </nav>
  );
}
