import {ideasEnabled} from './appPath';

import {FundWelcome,type Brief} from './components/FundDashboard';
import {FundWorkbench, StrategyBoard, StrategyMarket} from './components/StrategyMarket';
import { SidebarToggleIcon } from './components/SidebarToggleIcon';
import { BotInfoPanel, BotDetailsContext } from './components/BotInfoPanel';
import {useWatchInbox} from './components/WatchInbox';
import {MeetingRoom} from './components/MeetingRoom';
import { DataMarket } from './components/DataMarket';
import { BotWorkbench, readWorkbenchShare, sharedBotShareKey, storeWorkbenchShare } from './components/BotWorkbench';
import {useAdviceRead,type AdviceTarget} from './hooks/useAdviceRead';
import { useFollowupSuggestion } from './hooks/useFollowupSuggestion';
import {useInitialization,type InitializationStep} from './components/DockInitialization';
import { Hotspots } from './components/Hotspots';
import { DashboardBotMessagesDemo } from './components/DashboardBotMessagesDemo';
import { DashboardBotMessages } from './components/DashboardBotMessages';
import { MarketBoard } from './components/MarketBoard';
import {UserPortrait} from './components/UserPortrait';
import {portraitDescription} from './components/SettingsNav';
import {InvestmentWatchlist} from './components/InvestmentWatchlist';
import { workbenchTools } from './utils/routes';
import {desk,applyDesk,type Preferences} from './components/deskApi';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isFundBot } from '@chives/server/protocol';
import type { DragEvent, ReactElement } from 'react';

import type {
  BotSummary,
  DeliverableDto,
  MessageAttachmentDto,
  NotificationDto,
  ProactiveSettingsDto,
  SearchTaskGroup,
  ServerEvent
} from '@chives/server/protocol';

import {
  ApiError,
  cancelBot,
  cancelWatch,
  fetchNotifications,
  fetchProactiveSettings,
  markAllNotificationsRead,
  markNotificationRead,
  cancelReopenTask,
  decideApproval,
  deleteRoutine,
  postMessage,
  reopenTask,
  retryTask,
  revealBotPath,
  updateRoutine,
  uploadBotFile
} from './api/client';
import { BotProfile } from './components/BotProfile';
import { ResponsiveNavigation } from './components/ResponsiveNavigation';
import { Dock } from './components/Dock';
import {useFileBatch} from './hooks/useFileBatch';
import {useComposerDraft} from './hooks/useComposerDraft';
import {HostNotice,useHostStatus} from './components/HostNotice';
import { Composer } from './components/Composer';
import { DeliverablePreview } from './components/DeliverablePreview';
import { SearchOverlay } from './components/SearchOverlay';
import { ServiceBanner } from './components/ServiceBanner';
const IdeaDesk=lazy(()=>import('./components/IdeaDesk').then(m=>({default:m.IdeaDesk})));
const Settings=lazy(()=>import('./components/Settings').then(m=>({default:m.Settings})));
import { Sidebar } from './components/Sidebar';
import { Timeline, type PendingMessage } from './components/Timeline';
import { Welcome } from './components/Welcome';
import {useBrowserOnline} from './hooks/useBrowserOnline';
import { useBots } from './hooks/useBots';
import { useEventStream } from './hooks/useEventStream';
import { useTimeline } from './hooks/useTimeline';
import { applyAppearance, watchSystemTheme } from './theme/appearance';
import { defaultBotId, isBotRunning } from './utils/bots';
import { readRoute, routeHash, routeKey, type AppRoute } from './utils/routes';
import './App.css';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  'pdf',
  'md',
  'txt',
  'csv',
  'tsv',
  'json',
  'xlsx',
  'xls',
  'docx',
  'pptx',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif'
]);

function uploadExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function uploadError(files: readonly File[], existing: number): string | null {
  if (existing + files.length > MAX_ATTACHMENTS) {
    return `一条消息最多 ${MAX_ATTACHMENTS} 个文件`;
  }
  for (const file of files) {
    const extension = uploadExtension(file.name);
    if (!ALLOWED_UPLOAD_EXTENSIONS.has(extension)) {
      return `不支持的文件类型：${file.name}（允许 pdf、md、txt、csv、tsv、json、xlsx、xls、docx、pptx 和图片）`;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return `${file.name} 超过 20 MB，未上传`;
    }
  }
  return null;
}

let pendingCounter = 0;

function newPendingId(): string {
  pendingCounter += 1;
  return `pending-${Date.now()}-${pendingCounter}`;
}

function TimelineSkeleton(): ReactElement {
  return (
    <div className="timeline-skeleton" role="status" aria-label="时间线加载中" aria-busy="true">
      <div className="timeline-skeleton__row timeline-skeleton__row--short">
        <span className="skeleton timeline-skeleton__bubble" />
      </div>
      <div className="timeline-skeleton__row">
        <span className="skeleton timeline-skeleton__block" />
      </div>
      <div className="timeline-skeleton__row timeline-skeleton__row--short">
        <span className="skeleton timeline-skeleton__bubble" />
      </div>
      <div className="timeline-skeleton__row">
        <span className="skeleton timeline-skeleton__block" />
      </div>
    </div>
  );
}

function MainError({ message, onRetry }: { message: string; onRetry: () => void }): ReactElement {
  return (
    <div className="main-error" role="alert">
      <div className="main-error__title">时间线没有加载出来</div>
      <div className="main-error__message">{message}</div>
      <button type="button" className="main-error__retry" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

interface PreviewState {
  deliverable: DeliverableDto;
  /** Set for MAP.md, which is read from the workspace instead of the deliverables table. */
  workspaceFile?: { botId: string; path: string };
}

interface ConversationTarget {
  inspiration?: boolean;
  advice?:boolean;
  botId: string;
  messageId?: string;
  taskId?: string;
  draft?: string;
  askFile?: File;
  reference?: string;
}

const GlobalSearch = lazy(() => import('./components/GlobalSearch'));

export function App(): ReactElement {
  const initialization=useInitialization();
  const [initializationFocus,setInitializationFocus]=useState<InitializationStep|null>(null);

  const { bots, loading, error: serverError, setBots, setBotStatus, reload } = useBots();
  const [route, setRoute] = useState<AppRoute>(() => readRoute(window.location.hash));
  const settingsQuery = route.name === 'settings' ? new URLSearchParams(window.location.hash.split('?')[1]) : null;
  const creatingFund = settingsQuery?.get('tab') === 'strategies' && settingsQuery.get('create') === 'fund';
  const [reference,setReference] = useState('');
  const [fundBrief,recordBrief]=useState<Brief>();
  const [composerText, setComposerText] = useState('');
  const [askFile, setAskFile] = useState<{botId:string;file:File} | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [browserPopup,setBrowserPopup]=useState<{title:string;body:string;open?:()=>void}|null>(null);
  const showBrowserPopup = useCallback((title:string,body:string,open?:()=>void) => {
    try {
      if(typeof Notification!=='undefined' && Notification.permission==='granted'){
        const popup=new Notification(title,{body});
        if(open)popup.onclick=()=>{window.focus();open();};
        return;
      }
    } catch {
      // Some embedded browsers expose the constructor but cannot present native notifications.
    }
    setBrowserPopup({title,body,...(open?{open}:{})});
  },[]);
  useEffect(()=>{
    if(!browserPopup)return;
    const timer=window.setTimeout(()=>setBrowserPopup(null),12000);
    return ()=>window.clearTimeout(timer);
  },[browserPopup]);
  const [sending, setSending] = useState(false);
  const [unifiedBotLayout, setUnifiedBotLayout] = useState(true);
  const [sharedShare, setSharedShare] = useState(() => readWorkbenchShare(sharedBotShareKey,0));
  useEffect(()=>{
    let active = true;
    void desk<Preferences>('prefs').then(prefs => {
      if (!active) return;
      applyDesk(prefs);
      setUnifiedBotLayout(prefs.unifiedBotLayout !== false);
    }).catch(()=>{});
    return () => { active = false; };
  },[]);
  const [attachments, setAttachments] = useState<MessageAttachmentDto[]>([]);
  const {uploading,cancel:cancelFiles,upload:uploadFiles}=useFileBatch();
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [pendingByBot, setPendingByBot] = useState<Record<string, PendingMessage[]>>({});
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewTriggerRef = useRef<HTMLElement | null>(null);
  const [search, setSearch] = useState<'global' | 'timeline' | null>(null);
  const [continuation, setContinuation] = useState<{ taskId: string; title: string } | null>(null);
  const [locateTarget, setLocateTarget] = useState<string | null>(null);
  const [memoryRevision, setMemoryRevision] = useState(0);
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  const [composerFocusToken, setComposerFocusToken] = useState(0);
  const [notifications, setNotifications] = useState<NotificationDto[]>([]);
  const [expandedNotifications, setExpandedNotifications] = useState(false);
  const [loadingUnread, setLoadingUnread] = useState(false);
  const [unreadLoadError, setUnreadLoadError] = useState(false);

  async function loadUnreadNotifications() {
    setLoadingUnread(true);
    setUnreadLoadError(false);
    try {
      const unread = await fetchNotifications({ allUnread: true });
      setNotifications(current => {
        const seen = new Set(current.map(entry => entry.id));
        return [...current, ...unread.filter(entry => !seen.has(entry.id))]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
      setExpandedNotifications(true);
    } catch {
      setUnreadLoadError(true);
    } finally {
      setLoadingUnread(false);
    }
  }
  const [proactiveSettings, setProactiveSettings] = useState<ProactiveSettingsDto | null>(null);
  const [locateTaskId, setLocateTaskId] = useState<string | null>(null);
  const [watchRevision, setWatchRevision] = useState(0);
  const watchInbox=useWatchInbox(watchRevision);

  const ceoPortraitId=bots.find(bot=>bot.id==='advisor')?.portraitId??'man-01';
  const hiredBots = useMemo(() => bots.filter(bot => bot.hired !== false), [bots]);
  const selectedId =
    route.name === 'conversation' || route.name === 'profile' ? route.botId : null;
  const selectedBot = useMemo(
    () => bots.find((bot) => bot.id === selectedId) ?? null,
    [bots, selectedId]
  );
  const manager = isFundBot(selectedBot);
  const [chatCollapsed, setChatCollapsed] = useState(() => {
    try { return localStorage.getItem('chives.bot-chat.collapsed') === 'true'; }
    catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('chives.bot-chat.collapsed', String(chatCollapsed)); }
    catch { /* The current session can still toggle the pane. */ }
  }, [chatCollapsed]);

  const timeline = useTimeline(selectedBot?.id ?? null);
  const { applyEvent } = timeline;


  const navigate = useCallback((next: AppRoute, replace = false): void => {
    setRoute(next);
    const hash = routeHash(next);
    if (window.location.hash === hash) return;
    if (replace) window.history.replaceState(null, '', hash);
    else window.history.pushState(null, '', hash);
  }, []);

  useEffect(() => {
    if (bots.length === 0) return;
    if (route.name !== 'conversation' && route.name !== 'profile') return;
    if (bots.some(bot=>bot.id===route.botId&&isFundBot(bot)&&bot.hired===false)) {
      navigate({name:'overview',market:true},true);return;
    }
    if (route.botId !== null && bots.some((bot) => bot.id === route.botId)) return;
    const fallback = defaultBotId(hiredBots);
    if (fallback !== null) {
      navigate({ name: 'conversation', botId: fallback }, true);
    }
  }, [bots, hiredBots, route, navigate]);

  useEffect(() => {
    const onHashChange = (): void => {
      setRoute(readRoute(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    return watchSystemTheme(() => {
      const root = document.documentElement.dataset;
      if (root['themePreference'] !== 'system') return;
      applyAppearance({
        theme: 'system',
        changeColor: root['changeColor'] === 'green-up' ? 'green-up' : 'red-up'
      });
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([fetchNotifications({limit:50,signal:controller.signal}),fetchNotifications({allUnread:true,signal:controller.signal})]).then(([latest,unread])=>[...new Map([...latest,...unread].map(n=>[n.id,n])).values()])
      .then((list) => {
        if (!controller.signal.aborted) setNotifications(current => {
          const seen = new Set(current.map(entry => entry.id));
          return [...current, ...list.filter(entry => !seen.has(entry.id))]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        });
      })
      .catch(() => undefined);
    void fetchProactiveSettings(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setProactiveSettings(value);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearch('global');
        return;
      }
      if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setSearch('global');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const inspirationReply = useRef<{botId:string;messageId:string}|null>(null);
  const [readingAdvice,setReadingAdvice]=useState<AdviceTarget|null>(null);
  const [unreadAdvice,setUnreadAdvice]=useState<AdviceTarget[]>([]);
  const updateUnreadAdvice=useCallback((bot:string,ids:string[])=>{
    setUnreadAdvice(prev=>prev.length===ids.length&&prev.every((t,i)=>t.bot===bot&&t.message===ids[i])
      ?prev:ids.map(message=>({bot,message})));
  },[]);
  const visibleAdvice=useMemo(()=>unreadAdvice.filter(t=>t.bot===selectedId),[unreadAdvice,selectedId]);
  const [adviceRevision,bumpAdvice]=useState(0);
  const adviceRead=useCallback((t:AdviceTarget)=>{
    setNotifications(list=>list.map(n=>n.botId===t.bot&&n.messageId===t.message&&!n.readAt?{...n,readAt:new Date().toISOString()}:n));
    bumpAdvice(v=>v+1);setWatchRevision(v=>v+1);setReadingAdvice(prev=>prev?.message===t.message?null:prev);reload();
  },[reload]);
  useAdviceRead(selectedId===readingAdvice?.bot?readingAdvice:null,route.name==='conversation'&&!preview&&!search,adviceRead,visibleAdvice);
  const pendingTarget = useRef<ConversationTarget | null>(null);
  const openConversationTarget = useCallback((target: ConversationTarget) => {
    if (target.messageId || target.taskId || target.draft !== undefined || target.reference !== undefined) setChatCollapsed(false);
    setSearch(null);
    setReadingAdvice(target.advice&&target.messageId?{bot:target.botId,message:target.messageId}:null);
    inspirationReply.current=target.inspiration&&target.messageId?{botId:target.botId,messageId:target.messageId}:null;
    if (route.name !== 'conversation' || selectedId !== target.botId) {
      pendingTarget.current = target;
      navigate({name: 'conversation', botId: target.botId});
      return;
    }
    setPreview(null);
    if (target.messageId) {setHighlightMessageId(null);setLocateTarget(target.messageId);}
    if (target.taskId) setLocateTaskId(target.taskId);
    if (target.reference !== undefined) setReference(target.reference);
    if (target.draft !== undefined) {
      setComposerText(target.draft);
      if (target.askFile) {
        cancelFiles();
        setAttachments([]);
        setAskFile({botId:target.botId,file:target.askFile});
        setNotice(null);
        setUploadNotice(null);
        setContinuation(null);
      }
    }
    if (target.draft !== undefined || target.reference !== undefined) setComposerFocusToken(value => value + 1);
  }, [navigate, route.name, selectedId,cancelFiles]);
  const currentRouteKey = routeKey(route);
  useEffect(() => {
    cancelFiles();
    const target = pendingTarget.current?.botId === selectedId ? pendingTarget.current : null;
    pendingTarget.current = null;
    if(!target?.inspiration)inspirationReply.current=null;
    if(!target?.advice)setReadingAdvice(null);
    setReference(target?.reference ?? '');
    setComposerText(target?.draft ?? '');
    if (target?.draft !== undefined || target?.reference !== undefined) setComposerFocusToken(value => value + 1);
    setNotice(null);
    setAttachments([]);
    setAskFile(target?.askFile ? {botId:target.botId,file:target.askFile} : null);
    setUploadNotice(null);
    setDragActive(false);
    setPreview(null);
    setSearch(null);
    setContinuation(null);
    setLocateTarget(target?.messageId ?? null);
    setLocateTaskId(target?.taskId ?? new URLSearchParams(window.location.hash.split('?')[1]).get('task'));
    setHighlightMessageId(null);
    previewTriggerRef.current = null;
  }, [currentRouteKey,selectedId,cancelFiles]);

  useEffect(() => {
    if (!askFile || route.name !== 'conversation' || selectedId !== askFile.botId) return;
    const request = new AbortController();
    void uploadBotFile(askFile.botId, askFile.file, request.signal)
      .then(attachment => {
        if (!request.signal.aborted) setAttachments(current => [...current, attachment]);
      })
      .catch(() => {
        if (!request.signal.aborted) setUploadNotice('附件未上传，请返回原页面重新点击「问AI」。');
      })
      .finally(() => {
        if (!request.signal.aborted) setAskFile(null);
      });
    return () => request.abort();
  }, [askFile, route.name, selectedId]);

  const removePending = useCallback((botId: string, pendingId: string) => {
    setPendingByBot((current) => {
      const list = current[botId];
      if (list === undefined) return current;
      const next = list.filter((item) => item.id !== pendingId);
      return { ...current, [botId]: next };
    });
  }, []);

  const markPending = useCallback((botId: string, pendingId: string, status: PendingMessage['status']) => {
    setPendingByBot((current) => {
      const list = current[botId];
      if (list === undefined) return current;
      return {
        ...current,
        [botId]: list.map((item) => (item.id === pendingId ? { ...item, status } : item))
      };
    });
  }, []);

  const addPending = useCallback(
    (botId: string, text: string, attachmentList: readonly MessageAttachmentDto[] = []): string => {
      const id = newPendingId();
      setPendingByBot((current) => ({
        ...current,
        [botId]: [
          ...(current[botId] ?? []),
          { id, text, status: 'sending', attachments: [...attachmentList] }
        ]
      }));
      return id;
    },
    []
  );

  const applyBotUpdate = useCallback(
    (updated: BotSummary): void => {
      setBots((current) =>
        current.some(bot => bot.id === updated.id)
          ? current.map(bot => bot.id === updated.id ? { ...bot, ...updated } : bot)
          : [...current, updated]
      );
    },
    [setBots]
  );

  const openNotification = useCallback(
    async (notification: Pick<NotificationDto, 'id' | 'botId' | 'taskId' | 'readAt'|'messageId'|'title'|'body'>, messageId=notification.messageId??undefined, requireRead = false): Promise<void> => {
      if (notification.taskId.startsWith('system:updates.')) window.location.hash='/settings?tab=updates';
      else if (notification.taskId === 'system:doctor'||notification.taskId === 'system:fund.trading-guard') window.location.hash='/settings?tab=kernels';
      else if(notification.taskId.startsWith('system:fund.workbench.health.'))
        window.location.hash='/bot/'+encodeURIComponent(notification.taskId.slice('system:fund.workbench.health.'.length));
      else if(notification.taskId.startsWith('archive:'))window.location.hash='/settings?tab=history';
      else if(notification.taskId.startsWith('system:surge.'))openConversationTarget({botId:'advisor',draft:'请解读这条策略提醒并说明投资机会和风险：'+notification.title+' '+notification.body});
      else if(notification.taskId.startsWith('system:'))window.location.hash='/settings';
      else openConversationTarget({botId: notification.botId,advice:true,inspiration:notification.id.startsWith('inspiration:'), ...(messageId ? { messageId } : { taskId: notification.taskId })});
      if (notification.readAt !== null) return;
      const readAt = new Date().toISOString();
      setNotifications((current) =>
        current.map((entry) => (entry.id === notification.id ? { ...entry, readAt } : entry))
      );
      setBots((current) =>
        current.map((bot) =>
          bot.id === notification.botId
            ? { ...bot, unreadNotifications: Math.max(0, (bot.unreadNotifications ?? 0) - 1) }
            : bot
        )
      );
      try {
        await markNotificationRead(notification.id);
      } catch (error) {
          setNotifications(current => current.map(entry =>
            entry.id === notification.id && entry.readAt === readAt ? { ...entry, readAt: null } : entry));
          setBots(current => current.map(bot => bot.id === notification.botId
            ? { ...bot, unreadNotifications: (bot.unreadNotifications ?? 0) + 1 } : bot));
          if(requireRead)throw error;
          setNotice('未能保存已读状态，请重试。');
      }
    },
    [openConversationTarget, setBots]
  );

  const maybeShowBrowserNotification = useCallback(
    (notification: NotificationDto): void => {
      if (proactiveSettings?.browserNotify === false) return;
      if (proactiveSettings?.importantOnly !== false && notification.level === 'info') return;
      if (document.hasFocus() && route.name === 'conversation' && selectedId === notification.botId) return;
      showBrowserPopup(notification.botName ? `${notification.botName} · ${notification.title}` : notification.title,
        notification.body,()=>void openNotification(notification));
    },
    [openNotification, proactiveSettings, route.name, selectedId, showBrowserPopup]
  );

  const handleEvent = useCallback(
    (event: ServerEvent) => {
      applyEvent(event);
      if(event.type==='notification.created'||event.type==='task.updated'&&event.task.status==='done')bumpAdvice(n=>n+1);
      if(event.type==='message.created' && event.message.role==='bot' && event.message.kind==='text')setWatchRevision(v=>v+1);
      if (event.type === 'bot.status') {
        setBotStatus(event.botId, { status: event.status, runningTaskId: event.runningTaskId });
        // Idle is when a report-back child count becomes visible in the bot list.
        if (event.status === 'idle') reload();
      } else if (event.type === 'delegation.updated' || event.type === 'roster.changed' ||
                 ((event.type==='task.started'||event.type==='task.updated') && event.task.delegated)) {
        reload();
      } else if (event.type === 'bot.updated') {
        applyBotUpdate(event.bot);
      } else if (event.type === 'fund.workbench') {
        window.dispatchEvent(new CustomEvent('chives:fund-changed',{detail:event.botId}));
      } else if (event.type === 'fund.net-values') {
        setBots(current => current.map(bot => {
          const fundNetAssetValue = event.values[bot.id];
          if (fundNetAssetValue === undefined) return bot;
          const annualized = event.annualizedReturns?.[bot.id];
          if (fundNetAssetValue === bot.fundNetAssetValue &&
              (annualized === undefined || annualized === bot.fundAnnualizedReturn)) return bot;
          return {...bot,fundNetAssetValue,...(annualized === undefined ? {} : {fundAnnualizedReturn:annualized})};
        }));
      } else if (event.type === 'memory.updated') {
        setBots((current) =>
          current.map((bot) =>
            bot.id === event.botId
              ? {
                  ...bot,
                  memoryCount: event.count,
                  memoryUpdatedAt: event.memory?.writtenAt ?? new Date().toISOString()
                }
              : bot
          )
        );
        setMemoryRevision((value) => value + 1);
      } else if (event.type === 'approval.requested') {
        setBotStatus(event.botId, { status: 'awaiting_approval' });
        reload();
      } else if (event.type === 'approval.decided') {
        reload();
      } else if (event.type === 'message.created' && event.message.role === 'user') {
        setPendingByBot((current) => {
          const list = current[event.botId];
          if (list === undefined) return current;
          const index = list.findIndex((item) => item.text === event.message.content);
          if (index === -1) return current;
          return { ...current, [event.botId]: list.filter((_, at) => at !== index) };
        });
      } else if (event.type === 'notification.created') {
        if(event.botId==='advisor')setWatchRevision(value=>value+1);
        setNotifications((current) =>
          current.some((entry) => entry.id === event.notification.id)
            ? current
            : [event.notification, ...current].filter((entry, index) => index < 50 || entry.readAt === null)
        );
        setBots((current) =>
          current.map((bot) =>
            bot.id === event.notification.botId
              ? { ...bot, unreadNotifications: (bot.unreadNotifications ?? 0) + 1 }
              : bot
          )
        );
        maybeShowBrowserNotification(event.notification);
      } else if (event.type === 'watch.created' || event.type === 'watch.updated') {
        setWatchRevision((value) => value + 1);
        reload();
      }
    },
    [applyBotUpdate, applyEvent, maybeShowBrowserNotification, reload, setBots, setBotStatus]
  );

  const handleDecideApproval = useCallback(
    async (approvalId: string, decision: 'allow' | 'reject'): Promise<void> => {
      await decideApproval(approvalId, decision);
      timeline.reload();
      reload();
    },
    [timeline.reload, reload]
  );

  const handleEnableRoutine = useCallback(async (routineId: string): Promise<void> => {
    await updateRoutine(routineId, { enabled: true });
    timeline.reload();
    reload();
  }, [timeline.reload, reload]);

  const handleDismissRoutine = useCallback(async (routineId: string): Promise<void> => {
    await deleteRoutine(routineId);
    timeline.reload();
    reload();
  }, [timeline.reload, reload]);

  const markAllRead = useCallback(async (): Promise<void> => {
    const readAt = new Date().toISOString();
    try {
      await markAllNotificationsRead();
      setNotifications((current) => current.map((entry) => ({ ...entry, readAt })));
      setBots((current) => current.map((bot) => ({ ...bot, unreadNotifications: 0 })));
    } catch {
      setNotice('标记已读失败，可以再试一次');
    }
  }, [setBots]);

  const handleCancelWatch = useCallback(
    async (watchId: string): Promise<void> => {
      await cancelWatch(watchId);
      await timeline.reload();
      reload();
    },
    [reload, timeline.reload]
  );

  const addFiles = useCallback(
    async (files: readonly File[]): Promise<void> => {
      if (selectedBot === null || selectedBot.hired === false || files.length === 0 || uploading || askFile) return;
      const error = uploadError(files, attachments.length);
      if (error !== null) {
        setUploadNotice(error);
        return;
      }
      setUploadNotice(null);
      await uploadFiles(selectedBot.id,files,
        item=>setAttachments(current=>[...current,item]),
        cause=>setUploadNotice(cause instanceof Error ? `上传失败：${cause.message}` : '上传失败，可以再试一次'));
    },
    [attachments.length, selectedBot, uploading, askFile, uploadFiles]
  );

  const removeAttachment = useCallback((path: string): void => {
    setAttachments((current) => current.filter((attachment) => attachment.path !== path));
  }, []);

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (selectedBot === null) return;
    if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
    event.preventDefault();
    setDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragActive(false);
    if (selectedBot === null) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) void addFiles(files);
  };

  const eventStatus = useEventStream(handleEvent);
  const hostStatus=useHostStatus(route.name==='conversation'&&!!selectedBot);
  const saveDraft=useComposerDraft(hostStatus?.draftScope,route.name==='conversation'?selectedId:null,currentRouteKey,setComposerText,setNotice);
  const editor=useRef({bot:selectedId,text:composerText,attachments,reference,askFile});
  editor.current={bot:route.name==='conversation'?selectedId:null,text:composerText,attachments,reference,askFile};
  const running = selectedBot !== null && isBotRunning(selectedBot);
  const send = useCallback(
    async (
      botId: string,
      text: string,
      existingPendingId?: string,
      attachmentList: readonly MessageAttachmentDto[] = [],
    ): Promise<void> => {
      const pendingId = existingPendingId ?? addPending(botId, text, attachmentList);
      if (existingPendingId !== undefined) markPending(botId, pendingId, 'sending');
      setSending(true);
      try {
        const query=new URLSearchParams(window.location.hash.split('?')[1]);
        const clarificationTaskId=botId==='advisor'&&window.location.hash.startsWith('#/bot/advisor?')&&query.get('clarify')==='1'
          ? query.get('task')??undefined : undefined;
        const result=await postMessage(botId, text, attachmentList, botId !== selectedId || running,clarificationTaskId,inspirationReply.current?.botId===botId?inspirationReply.current.messageId:undefined);
        if(inspirationReply.current?.botId===botId)inspirationReply.current=null;
        removePending(botId, pendingId);
        if(editor.current.bot!==botId)return;
        setContinuation(null);
        setNotice(result.queued?"消息已进入待处理队列":null);
      } catch (cause) {
        const current=editor.current;
        if(current.bot!==botId){
          markPending(botId,pendingId,'failed');
          return;
        }
        if (cause instanceof ApiError && cause.status === 409 &&
            !current.text&&!current.attachments.length&&!current.reference&&!current.askFile) {
          removePending(botId, pendingId);
          setNotice('上一个任务还在进行');
          setComposerText(text);
          saveDraft(text);
          if (attachmentList.length > 0) setAttachments([...attachmentList]);
        } else {
          markPending(botId, pendingId, 'failed');
          setNotice('发送失败，可以点击消息旁的「重试」');
        }
      } finally {
        setSending(false);
      }
    },
    [addPending, markPending, removePending, running, selectedId,saveDraft]
  );

  function openInitialization(step: InitializationStep) {
    setInitializationFocus(step);
    if(step==='model'||step==='profile'||step==='weixin'){
      window.location.hash='/settings?tab='+({model:'models',profile:'account',weixin:'channels'}[step]);
    }else if(step==='holdings'||step==='watchlist'){
      navigate({name:'workspace',tool:step});
    }else if(step==='portrait'){
      navigate({name:'workspace',tool:'portrait'});
    }
  }

  function askOperator(prompt: string, askFile: File) {
    openConversationTarget({botId: 'advisor', draft: prompt, askFile});
  }

  const handleSend = useCallback(
    (text: string): void => {
      if (selectedBot === null || selectedBot.hired === false || askFile !== null) return;
      if (text.trim() === '' && attachments.length === 0) return;
      if(selectedBot.id==='advisor'&&!attachments.length&&!reference&&!continuation&&
        window.location.hash==='#/bot/advisor'&&/^请从 Chives 官方市场安装 ([a-z0-9_-]{1,64})@([a-z0-9_-]{1,64}) 版本 ([0-9]+\.[0-9]+\.[0-9]+)，核验签名并创建独立模拟账户。$/.test(text.trim())){
        setNotice('这是旧版市场安装指令，未创建 Bot。请打开侧栏的 Bot市场，核对作者、Bot ID 和策略版本后再克隆。');
        return;
      }
      const outgoing = [...attachments];
      saveDraft('');
      setComposerText('');
      setAttachments([]);
      setUploadNotice(null);
      setNotice(null);
      const message = manager && reference ? '【'+selectedBot.name+' · '+reference+'】\n'+text : text;
      setReference('');
      void send(selectedBot.id, message, undefined, outgoing);
    },
    [askFile, attachments, selectedBot, send, manager, reference, continuation,saveDraft]
  );

  const handleSearchReopen = useCallback(async (group: SearchTaskGroup): Promise<void> => {
    await reopenTask(group.taskId);
    setSearch(null);
    setContinuation({ taskId: group.taskId, title: group.title });
    setComposerText('');
    setComposerFocusToken((value) => value + 1);
  }, []);

  const handleLocate = useCallback((messageId: string): void => {
    setSearch(null);
    setLocateTarget(messageId);
  }, []);

  const handleCancelContinuation = useCallback((): void => {
    if (continuation === null) return;
    const taskId = continuation.taskId;
    setContinuation(null);
    void cancelReopenTask(taskId).catch(() => {
      setNotice('取消延续失败，可以再试一次');
    });
  }, [continuation]);

  const handleRetry = useCallback(
    (pending: PendingMessage): void => {
      if (selectedBot === null) return;
      void send(selectedBot.id, pending.text, pending.id, pending.attachments ?? []);
    },
    [selectedBot, send]
  );

  const openDeliverable = useCallback((deliverable: DeliverableDto, trigger: HTMLElement): void => {
    previewTriggerRef.current = trigger;
    setPreview({ deliverable });
  }, []);

  const openAttachment = useCallback(
    (attachment: MessageAttachmentDto, botId: string, trigger: HTMLElement): void => {
      if (attachment.kind === 'image') {
        previewTriggerRef.current = trigger;
        setPreview({
          deliverable: {
            id: `upload-${botId}-${attachment.path}`,
            taskId: '',
            botId,
            path: attachment.path,
            kind: 'image',
            size: attachment.size,
            createdAt: new Date().toISOString()
          },
          workspaceFile: { botId, path: attachment.path }
        });
        return;
      }
      void revealBotPath(botId, attachment.path).catch(() => {
        setNotice('无法在文件管理器中显示这个文件');
      });
    },
    []
  );

  const openWorkspaceMap = useCallback(
    (botId: string): void => {
      previewTriggerRef.current = null;
      setPreview({
        deliverable: {
          id: `workspace-map-${botId}`,
          taskId: '',
          botId,
          path: 'MAP.md',
          kind: 'markdown',
          size: 0,
          createdAt: new Date().toISOString()
        },
        workspaceFile: { botId, path: 'MAP.md' }
      });
    },
    []
  );

  const closePreview = useCallback((): void => {
    setPreview(null);
    const trigger = previewTriggerRef.current;
    previewTriggerRef.current = null;
    if (trigger !== null) {
      window.setTimeout(() => trigger.focus(), 0);
    }
  }, []);

  const handleRetryTask = useCallback(
    async (taskId: string): Promise<void> => {
      try {
        await retryTask(taskId);
        setNotice(null);
        timeline.reload();
      } catch (cause) {
        setNotice(
          cause instanceof ApiError && cause.status === 409
            ? '这个 Bot 还有任务在进行'
            : '重试失败，请稍后再试'
        );
      }
    },
    [timeline.reload]
  );

  const handleStop = useCallback(async (): Promise<void> => {
    if (selectedBot === null) return;
    try {
      await cancelBot(selectedBot.id);
      setNotice(null);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setNotice('当前没有正在进行的任务');
      } else {
        setNotice('停止失败，请稍后再试');
      }
    }
  }, [selectedBot]);

  const currentPending = selectedBot === null ? [] : (pendingByBot[selectedBot.id] ?? []);
  const timelineMatchesBot = selectedBot !== null && timeline.state.botId === selectedBot.id;
  const failedTask = useMemo(() => {
    if (selectedBot === null) return null;
    return (
      Object.values(timeline.state.tasks)
        .filter(
          (task) =>
            task.botId === selectedBot.id && !task.delegated &&
            (task.status === 'failed' || task.status === 'interrupted')
        )
        .sort((left, right) =>
          (right.endedAt ?? right.startedAt).localeCompare(left.endedAt ?? left.startedAt)
        )[0] ?? null
    );
  }, [selectedBot, timeline.state.tasks]);
  const online=useBrowserOnline();
  const serverUnavailable = serverError !== null || !online;
  const latestFollowupMessage = timelineMatchesBot && timeline.state.status === 'ready'
    ? timeline.state.messages.findLast(message => message.role === 'user' || message.role === 'bot')
    : undefined;
  const followup = useFollowupSuggestion(
    route.name === 'conversation' && selectedBot && selectedBot.hired !== false &&
      !serverUnavailable && !running && !selectedBot.incomingDelegations && !sending && !uploading && !askFile &&
      composerText === '' && attachments.length === 0 ? selectedBot.id : null,
    latestFollowupMessage?.id ?? null
  );
  const showConversation = route.name === 'conversation';
  const showWelcome =
    showConversation &&
    selectedBot !== null &&
    timelineMatchesBot &&
    timeline.state.status === 'ready' &&
    timeline.state.messages.length === 0 &&
    currentPending.length === 0;

  const showTimeline = showConversation && selectedBot !== null && !showWelcome;

  useEffect(() => {
    if (locateTaskId === null) return;
    if (!timelineMatchesBot || timeline.state.status !== 'ready') return;
    const inClarification=new URLSearchParams(window.location.hash.split('?')[1]).get('clarify')==='1';
    const messages=timeline.state.messages;
    const message = (inClarification?[...messages].reverse():messages).find(entry=>entry.taskId===locateTaskId);
    if (message !== undefined) {
      setLocateTarget(message.id);
      setLocateTaskId(null);
      return;
    }
    if (timeline.state.hasMore && !timeline.state.loadingOlder) {
      timeline.loadOlder();
    } else if (!timeline.state.hasMore) {
      setLocateTaskId(null);
      setNotice('这条通知对应的任务不在当前时间线里');
    }
  }, [locateTaskId, timelineMatchesBot, timeline]);

  useEffect(() => {
    if (locateTarget === null) return;
    if (!timelineMatchesBot || timeline.state.status !== 'ready') return;
    if (timeline.state.messages.some((message) => message.id === locateTarget)) {
      setHighlightMessageId(locateTarget);
      setLocateTarget(null);
      return;
    }
    if (timeline.state.hasMore && !timeline.state.loadingOlder) {
      timeline.loadOlder();
    } else if (!timeline.state.hasMore) {
      setNotice('这条消息暂时无法定位，请刷新会话后重试。');
      setLocateTarget(null);
    }
  }, [locateTarget, timelineMatchesBot, timeline]);

  useEffect(() => {
    if (highlightMessageId === null) return;
    const timer = window.setTimeout(() => setHighlightMessageId(null), 2400);
    return () => window.clearTimeout(timer);
  }, [highlightMessageId]);

  const workbenchVisible = showConversation && selectedBot !== null;
  const dock = (<Dock
        initialization={import.meta.env.VITE_CHIVES_HIDE_INITIALIZATION === '1' ? [] : initialization.steps} onInitialize={openInitialization}
        searchOpen={search !== null} onSearch={() => setSearch('global')}
        bots={bots} notifications={notifications.slice(0, 50)} systemUnread={notifications.filter(n=>n.botId==='system'&&n.readAt===null).length}
        onMarkAllRead={markAllRead} onOpenNotification={notification => void openNotification(notification)}
        watchInbox={{...watchInbox,open:entry=>openConversationTarget({botId:entry.botId??'advisor',advice:entry.id.startsWith('condition:'),
          ...(entry.messageId?{messageId:entry.messageId}:entry.taskId?{taskId:entry.taskId}:{})})}}
      />);

  return (
    <div className="app" data-initialization-focus={initialization.steps.some(([id])=>id===initializationFocus)?initializationFocus:undefined}>
      {browserPopup&&<aside className="browser-notification" role="status">
        <strong>{browserPopup.title}</strong>
        <p>{browserPopup.body}</p>
        {browserPopup.open&&<button type="button" onClick={()=>{browserPopup.open?.();setBrowserPopup(null);}}>查看</button>}
        <button type="button" aria-label="关闭浏览器通知" onClick={()=>setBrowserPopup(null)}>关闭</button>
      </aside>}
      <ServiceBanner serverError={serverError} eventStatus={eventStatus} onRetry={reload} />
      {!workbenchVisible && !(route.name==='workspace' && route.tool==='meeting') && dock}
      <div className={`app__body${workbenchVisible ? ' app__body--bot' : ''}${preview === null ? '' : ' app__body--preview'}`}>
        {(route.name !== 'settings' || creatingFund) && !(route.name==='workspace'&&route.tool==='meeting') && (
          <ResponsiveNavigation label="工作台导航" shortLabel="导航" closeLabel="关闭导航">
            {(close, phone) => <Sidebar
              bots={hiredBots} selectedId={selectedId} loading={loading}
              compact={preview !== null} phone={phone}
              activeTool={route.name === 'workspace' ? (route.tool === 'holdings' ? 'watchlist' : route.tool) : null}
              onTool={tool => { close(); if(tool==='meeting'&&route.name==='workspace'&&route.tool==='meeting')window.dispatchEvent(new Event('chives-start-meeting'));navigate({name: 'workspace', tool}); }}
              allBotsActive={route.name === 'overview' && !route.market}
              marketActive={route.name === 'overview' && !!route.market}
              onShowMarket={() => { close(); navigate({name:'overview',market:true}); }}
              settingsActive={false}
              onSelect={botId => { close(); navigate({name: 'conversation', botId}); }}
              onShowAll={() => { close(); navigate({name: 'overview'}); }}
              onOpenSettings={tab => {
                close();
                if (tab) window.location.hash = '#/settings?tab=' + tab;
                else navigate({name: 'settings'});
              }}
              onHome={close}
            />}
          </ResponsiveNavigation>
        )}

        {showConversation && selectedBot && <BotWorkbench
          key={selectedBot.id} bot={selectedBot}
          runningTask={timelineMatchesBot && selectedBot.runningTaskId ? timeline.state.tasks[selectedBot.runningTaskId] : undefined}
          watchRevision={watchRevision} adviceRevision={adviceRevision} onUnreadAdvice={updateUnreadAdvice}
          onAdvice={item=>openConversationTarget({botId:selectedBot.id,messageId:item.messageId,advice:true,inspiration:item.kind==='inspiration'})}
          dock={dock} chatCollapsed={chatCollapsed} onChatCollapsed={setChatCollapsed}
          {...(unifiedBotLayout ? {sharedShare:sharedShare||(manager?62:34), onSharedShare: (share: number) => {
            setSharedShare(share);
            storeWorkbenchShare(sharedBotShareKey, share);
          }} : {})}
          onLocateTask={id => openConversationTarget({ botId: selectedBot.id, taskId: id })}
        >
          {manager ? <FundWorkbench bot={selectedBot} open={openConversationTarget} report={recordBrief}/>
            : selectedBot.id === 'advisor' ? <Hotspots onAskExpert={askOperator} /> : undefined}
        </BotWorkbench>}

        <main className={`main${workbenchVisible&&chatCollapsed?' main--bot-chat-folded':''}`}>
          {workbenchVisible&&chatCollapsed&&<div className="bot-chat-rail">
            <button type="button" className="sidebar__toggle" aria-expanded="false" aria-label="展开 Bot资料与会话区"
              title="展开 Bot资料与会话区" onClick={()=>setChatCollapsed(false)}><SidebarToggleIcon collapsed right /></button>
            <button type="button" className="bot-chat-rail__label" onClick={()=>setChatCollapsed(false)}>会话区已折叠，点击展开</button>
          </div>}
          {route.name==='workspace' && route.tool==='meeting' && <MeetingRoom bots={bots}/>}
          {route.name==='workspace' && (route.tool==='holdings' || route.tool==='watchlist') &&
            <InvestmentWatchlist onAskExpert={askOperator} onConversation={()=>openConversationTarget({botId:'advisor'})} />}
          {route.name==='workspace' && route.tool==='portrait' && <section className="desk-settings desk-workspace-portrait"><div className="desk-content"><div className="desk-page">
            <header className="desk-header"><p>工作台</p><h2>{workbenchTools.portrait}</h2><p>{portraitDescription}</p></header>
            <UserPortrait ceoPortraitId={ceoPortraitId} onSaved={initialization.portraitSaved}/>
          </div></div></section>}
          {route.name==='workspace' && route.tool==='surge' &&
            <StrategyBoard bot={{id:'advisor',name:'主升浪',fundBoard:'official-wave'}} open={openConversationTarget}/>}
          {route.name==='workspace' && route.tool==='trends' && <Hotspots onAskExpert={askOperator} />}
          {route.name==='workspace' && route.tool==='market' && <MarketBoard onAskExpert={askOperator} messages={
            import.meta.env.DEV && window.location.hostname === '127.0.0.1' &&
              new URLSearchParams(window.location.search).get('demo') === 'bot-messages'
              ? <DashboardBotMessagesDemo/> : <DashboardBotMessages
            notifications={notifications} bots={bots} expanded={expandedNotifications} loading={loadingUnread}
            error={unreadLoadError} onLoadMore={() => void loadUnreadNotifications()}
            onOpen={notification => void openNotification(notification)}
          />} />}
          {route.name==='workspace' && route.tool==='ideas' && (ideasEnabled?<Suspense fallback={<p role="status">正在打开验证想法…</p>}><IdeaDesk/></Suspense>:<p>验证想法已停用。<a href="#/bot/advisor">返回总顾问</a></p>)}
          {route.name==='workspace' && route.tool==='data' && <DataMarket/>}
          {route.name === 'settings' ? (
            <BotDetailsContext.Provider value={{bots,onUpdate:applyBotUpdate,onOpenDeliverable:openDeliverable,onOpenWorkspaceMap:openWorkspaceMap,memoryRevision}}>
            <Suspense fallback={<p role="status">正在打开设置…</p>}>
            <Settings creatingFund={creatingFund} onProactiveSaved={setProactiveSettings} onLayoutSaved={setUnifiedBotLayout} onBrowserTest={()=>showBrowserPopup("Chives · 浏览器通知测试","这是一条来自 Chives 工作台的测试通知。")} ceoPortraitId={ceoPortraitId} onPortraitSaved={initialization.portraitSaved} initializeModel={initializationFocus==='model'} onModelInitialized={()=>setInitializationFocus(null)}
            />
            </Suspense>
            </BotDetailsContext.Provider>
          ) : null}

          {route.name === 'overview' ? (
            <StrategyMarket bots={bots} market={route.market??false} detail={route.detail} open={openConversationTarget}
              onUpdate={updated=>setBots(items=>items.map(item=>item.id===updated.id?updated:item))}
              onRoster={(id,active)=>setBots(items=>items.map(item=>item.id===id?{...item,hired:active}:item))}
              onEnter={botId=>navigate({name:'conversation',botId})}
              onOpenDeliverable={openDeliverable} onOpenWorkspaceMap={openWorkspaceMap} />
          ) : null}

          {route.name === 'profile' ? (
            selectedBot === null ? (
              loading ? (
                <TimelineSkeleton />
              ) : (
                <div className="main-error" role="status">
                  还没有这个 Bot 的资料。
                </div>
              )
            ) : (
              <BotProfile
                view={route.view}
                bot={selectedBot}
                onOpenConversation={(botId) =>
                  navigate({ name: 'conversation', botId })
                }
                onOpenDeliverable={openDeliverable}
                onOpenWorkspaceMap={openWorkspaceMap}
                activeDeliverableId={preview?.deliverable.id ?? null}
                memoryRevision={memoryRevision}
              />
            )
          ) : null}

          {showConversation ? (
              <div
                className={`conversation${dragActive ? ' conversation--drag' : ''}`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                {dragActive ? <div className="conversation__drop">松开以上传文件</div> : null}
                {selectedBot && <BotInfoPanel key={selectedBot.id} bot={selectedBot} onUpdate={applyBotUpdate}
                  onQuoteFund={reference=>openConversationTarget({botId:selectedBot.id,reference})}
                  onOpenDeliverable={openDeliverable}
                  onOpenWorkspaceMap={openWorkspaceMap} memoryRevision={memoryRevision} />}
                <div className="conversation__body">
                <div className="conversation__chat" role="region" aria-label="Bot聊天区">
                <div className="conversation__history">
                {selectedBot === null ? (
                  loading || serverError !== null ? <TimelineSkeleton /> : (
                    <div className="main-error" role="status">还没有可用的 Bot。</div>
                  )
                ) : (<>
                {selectedBot.hired === false ? (
                  <div className="bots-overview__quiet" role="status">这位 Bot 待聘，历史记录可继续查看。
                    <button type="button" className="bots-overview__action" onClick={() => navigate({name:'overview',market:true})}>去Bot市场聘用</button>
                  </div>
                ) : null}
                {selectedBot.status === 'error' && selectedBot.hired !== false ? (
                  <div className="main__bot-error" role="alert">
                    <span>这个 Bot 的运行环境没有启动成功。检查 dsh 是否可用后重试。</span>
                    <button
                      type="button"
                      className="main__bot-error-retry"
                      onClick={() => {
                        if (failedTask === null) reload();
                        else void handleRetryTask(failedTask.id);
                      }}
                    >
                      重试
                    </button>
                  </div>
                ) : null}
                {showWelcome&&manager&&selectedBot.hired!==false ? (
                  <FundWelcome id={selectedBot.id} name={selectedBot.name} brief={fundBrief} draft={composerText}
                    ask={draft=>{openConversationTarget({botId:selectedBot.id,draft});saveDraft(draft);}}/>
                ) : showWelcome ? (
                  <Welcome botId={selectedBot.id} botName={selectedBot.name} botRole={selectedBot.role}
                    onSend={handleSend} disabled={serverUnavailable || selectedBot.hired === false} />
                ) : null}
                {showTimeline ? (
                  <>
                    {(!timelineMatchesBot || timeline.state.status === 'loading') &&
                    currentPending.length === 0 ? (
                      <TimelineSkeleton />
                    ) : null}
                    {timelineMatchesBot && timeline.state.status === 'error' ? (
                      <MainError
                        message={timeline.state.error ?? '未知错误'}
                        onRetry={timeline.reload}
                      />
                    ) : null}
                    {timelineMatchesBot && timeline.state.status === 'ready' ? (
                      <Timeline
                        botId={selectedBot.id}
                        bots={bots}
                        messages={timeline.state.messages}
                        tasks={timeline.state.tasks}
                        toolEvents={timeline.state.toolEvents}
                        draft={timeline.state.draft}
                        assignmentDrafts={timeline.state.assignmentDrafts}
                        pending={currentPending}
                        hasMore={timeline.state.hasMore}
                        loadingOlder={timeline.state.loadingOlder}
                        onLoadOlder={timeline.loadOlder}
                        onRetryPending={handleRetry}
                        onRetryTask={handleRetryTask}
                        onDecideApproval={handleDecideApproval}
                        onEnableRoutine={handleEnableRoutine}
                        onDismissRoutine={handleDismissRoutine}
                        onCancelWatch={handleCancelWatch}
                        activeDeliverableId={preview?.deliverable.id ?? null}
                        onOpenDeliverable={openDeliverable}
                        onOpenAttachment={(attachment, trigger) =>
                          openAttachment(attachment, selectedBot.id, trigger)
                        }
                        highlightMessageId={highlightMessageId}
                      />
                    ) : null}
                  </>
                ) : null}
                </>)}
                </div>
                <div className="main__composer">
                  {continuation === null ? null : (
                    <div className="main__continuation" role="status">
                      <span>接着：{continuation.title}</span>
                      <button
                        type="button"
                        className="main__continuation-cancel"
                        onClick={handleCancelContinuation}
                      >
                        取消
                      </button>
                    </div>
                  )}
                  {manager && reference && <div className="fund-reference">
                    <span>{reference}</span>
                    <button aria-label="取消引用" onClick={()=>setReference('')}>×</button>
                  </div>}
                  {hostStatus?.pull&&<HostNotice key={hostStatus.name} status={hostStatus}/>}
                  <Composer
                    hostUnavailable={Boolean(hostStatus?.pull&&!hostStatus.linked)}
                    value={composerText}
                    onChange={text=>{setComposerText(text);saveDraft(text);}}
                    onSend={handleSend}
                    onStop={() => void handleStop()}
                    running={running}
                    sending={sending}
                    notice={notice}
                    focusToken={composerFocusToken}
                    disabled={!selectedBot || serverUnavailable || selectedBot.hired === false}
                    disabledReason={!selectedBot && !serverUnavailable ? "正在确认岗位，您可以先写草稿。" : selectedBot?.hired === false ? "这位 Bot 待聘，聘用后可以继续对话。" : "连不上 Chives 服务，恢复后才能发送。"}
                    botId={selectedBot?.id ?? selectedId ?? 'advisor'}
                    placeholder={selectedBot ? `给 ${selectedBot.name} 发消息` : '写下您想问的问题…'}
                    attachments={attachments}
                    onAddFiles={(files) => void addFiles(files)}
                    onRemoveAttachment={removeAttachment}
                    uploading={uploading || askFile !== null}
                    suggesting={followup.loading}
                    suggestion={followup.text}
                    uploadNotice={uploadNotice}
                  />
                </div>
                </div>
                </div>
              </div>
          ) : null}
        </main>
        {preview !== null ? (
          <DeliverablePreview
            deliverable={preview.deliverable}
            bots={bots}
            workspaceFile={preview.workspaceFile}
            onClose={closePreview}
          />
        ) : null}
      </div>
      {search === 'global' && <Suspense fallback={null}><GlobalSearch
        bots={bots} onLocate={openConversationTarget} onClose={() => setSearch(null)}
        currentBot={showConversation ? selectedBot : null} onTimeline={() => setSearch('timeline')}
      /></Suspense>}
      {search === 'timeline' && selectedBot !== null && showConversation ? (
        <SearchOverlay
          bot={selectedBot}
          onClose={() => setSearch(null)}
          onReopen={handleSearchReopen}
          onLocate={handleLocate}
          onOpenDeliverable={openDeliverable}
        />
      ) : null}
    </div>
  );
}
