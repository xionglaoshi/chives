import {isFundBot} from '@chives/server/protocol';
import { SidebarToggleIcon } from './SidebarToggleIcon';
import {CollaborationToday} from './CollaborationToday';
import {AdviceInbox} from './AdviceInbox';
import type {AdviceItem} from '@chives/server/protocol';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import type { BotSummary, BotWorkbenchSection, ManagedTaskDto, TaskDto } from '@chives/server/protocol';
import { fetchManagedTasks } from '../api/client';
import { botPortraitUrl } from './BotPortraitPicker';
import './BotWorkbench.css';
import { minimumSidebarWidth } from './Sidebar';

const phoneQuery = '(max-width: 720px), (pointer: coarse) and (max-width: 960px) and (max-height: 520px)';
const minShare = 26;
const maxShare = 90;
const minimumChatSpace = 220;
const limitShare = (value: number) => Math.min(maxShare, Math.max(minShare, Math.round(value)));
export const sharedBotShareKey = 'chives.bot-workbench.share';

export function readWorkbenchShare(key: string, fallback = 34): number {
  try {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved > 0 ? limitShare(saved) : fallback;
  } catch { return fallback; }
}

export function storeWorkbenchShare(key: string, value: number) {
  try { localStorage.setItem(key, String(value)); }
  catch { /* The pane can still be resized for this session. */ }
}

const defaultSections: readonly BotWorkbenchSection[] = [
  { kind: 'identity' }, { kind: 'tasks' },
];

interface Props {
  bot: BotSummary;
  children?: ReactNode;
  runningTask?: TaskDto | undefined;
  watchRevision: number;
  dock?: ReactNode;
  chatCollapsed?: boolean;
  onChatCollapsed?: (collapsed:boolean)=>void;
  sharedShare?: number;
  onSharedShare?: (share: number) => void;
  onLocateTask: (id: string) => void;
  adviceRevision:number;
  onUnreadAdvice?:(bot:string,ids:string[])=>void;
  onAdvice:(item:AdviceItem)=>void;
}

export function BotWorkbench({ dock, children, chatCollapsed=false, onChatCollapsed, sharedShare, onSharedShare, ...props }: Props) {
  const shareKey = 'chives.bot-workbench.' + props.bot.id + '.share';
  const [ownShare, setOwnShare] = useState(() => readWorkbenchShare(shareKey, isFundBot(props.bot) ? 62 : 34));
  const share = sharedShare ?? ownShare;
  const [phone, setPhone] = useState(() => window.matchMedia(phoneQuery).matches);
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{start:number;share:number;span:number}|null>(null);
  useEffect(() => {
    const media = window.matchMedia(phoneQuery);
    const update = () => setPhone(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  function saveShare(value:number) {
    const next = limitShare(value);
    if (next === share) return;
    if (sharedShare !== undefined) {
      onSharedShare?.(next);
      return;
    }
    setOwnShare(next);
    storeWorkbenchShare(shareKey, next);
  }
  function foldThreshold() {
    const sidebar=panel.current?.parentElement?.querySelector<HTMLElement>('nav.sidebar');
    return !phone && sidebar?.offsetWidth ? minimumSidebarWidth(sidebar) : 144;
  }
  function applySplit(value:number,span:number) {
    const right=span*(100-value)/100;
    if(span>0 && right<foldThreshold()){
      onChatCollapsed?.(true);
      return;
    }
    if(chatCollapsed)onChatCollapsed?.(false);
    const usable=span>0 ? Math.min(minimumChatSpace, span*(100-minShare)/100) : 0;
    saveShare(span>0?Math.min(value,100-usable*100/span):value);
  }
  function beginResize(event:PointerEvent<HTMLDivElement>) {
    if(event.button!==0 || !panel.current?.nextElementSibling)return;
    const own=panel.current.getBoundingClientRect();
    const other=panel.current.nextElementSibling.getBoundingClientRect();
    const span=phone?own.height+other.height:own.width+other.width;
    if(span<=0)return;
    drag.current={start:phone?event.clientY:event.clientX,share:(phone?own.height:own.width)*100/span,span};
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function resize(event:PointerEvent<HTMLDivElement>) {
    const active=drag.current;
    if(!active)return;
    applySplit(active.share+((phone?event.clientY:event.clientX)-active.start)*100/active.span,active.span);
  }

  return <aside ref={panel} className="bot-workbench"
    aria-label={`${props.bot.name} · Bot工作台`}
    style={{'--workbench-grow':chatCollapsed ? 1 : share/(100-share)} as CSSProperties}>
    <div className="bot-workbench__grip" role="separator" tabIndex={0}
      aria-label="调整工作台占比" aria-orientation={phone?'horizontal':'vertical'}
      aria-valuemin={minShare} aria-valuemax={100} aria-valuenow={chatCollapsed?100:share} aria-valuetext={chatCollapsed?'资料与会话区已折叠':share+'%'}
      onPointerDown={beginResize}
      onPointerMove={resize} onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        const grow=phone?'ArrowDown':'ArrowRight';
        const shrink=phone?'ArrowUp':'ArrowLeft';
        if(event.key!==grow&&event.key!==shrink&&event.key!=='End')return;
        event.preventDefault();
        if(event.key==='End'){onChatCollapsed?.(true);return;}
        if(chatCollapsed){if(event.key===shrink)onChatCollapsed?.(false);return;}
        const own=panel.current?.getBoundingClientRect();
        const other=panel.current?.nextElementSibling?.getBoundingClientRect();
        const span=own&&other?(phone?own.height+other.height:own.width+other.width):0;
        // End provides the same explicit fold action when the resize reaches the readable limit.
        applySplit(share+(event.key===grow?2:-2),span);
      }} />
    <div className="bot-workbench__bar">
      <strong>Bot工作台</strong>
      {dock && <div className="bot-workbench__dock">{dock}</div>}
      {!chatCollapsed&&onChatCollapsed&&<button type="button" className="sidebar__toggle" onClick={()=>onChatCollapsed(true)}
        title="折叠 Bot资料与会话区" aria-label="折叠 Bot资料与会话区" aria-expanded="true">
        <SidebarToggleIcon collapsed={false} right />
      </button>}
    </div>
    <div className="bot-workbench__content">
      {children ? <div className="bot-workbench__scroll bot-workbench__custom">
        {props.bot.id==='advisor' && props.bot.runningTaskId && <button type="button" className="advisor-running-task"
          onClick={()=>props.onLocateTask(props.bot.runningTaskId!)}>查看执行中的任务</button>}
        {children}
      </div> : <BotWorkbenchContent {...props} />}
    </div>
  </aside>;
}

function taskStatus(task: ManagedTaskDto): '执行中' | '错误' | '已完成' | null {
  switch (task.kind) {
    case 'fund-review':
    case 'advisor-service': return task.lastRunAt ? '已完成' : null;
    case 'archive':
      if (task.state === '整理中') return '执行中';
      if (task.state.startsWith('已完成')) return '已完成';
      if (task.state === '等待检查') return null;
      return '错误';
    case 'technical':
      return ['行情源暂不可用', 'K线数据待核', '持仓数据待恢复', '待接证券行情', '技术指标计算失败', '盯盘结果保存失败'].includes(task.state)
        ? '错误' : '执行中';
    case 'watch':
      return '执行中';
    case 'routine':
      return task.lastRunAt ? '已完成' : null;
  }
}

function BotWorkbenchContent({ bot, runningTask, watchRevision, onLocateTask, adviceRevision,onAdvice,onUnreadAdvice }:
  Omit<Props, 'previewOpen' | 'onClosePreview'>) {
  const sections = bot.workbench?.filter(section => section.kind !== 'activity') ?? defaultSections;
  const hasTasks = sections.some(section => section.kind === 'tasks');
  const [tasks, setTasks] = useState<ManagedTaskDto[] | null>(null);
  const [tasksError, setTasksError] = useState(false);
  const [collaborating, showCollaboration] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!hasTasks) return;
    const controller = new AbortController();
    const refresh = () => {
      void fetchManagedTasks(controller.signal).then(rows => {
        if (controller.signal.aborted) return;
        setTasks(rows.filter(task => task.botId === bot.id && task.enabled && task.canEnable &&
          (task.kind !== 'watch' || Date.parse(task.expiresAt) > Date.now())));
        setTasksError(false);
      }).catch(() => { if (!controller.signal.aborted) setTasksError(true); });
    };
    refresh();
    const timer = window.setInterval(refresh, 20_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [bot.id, hasTasks, watchRevision, retry]);

  function renderSection(section: BotWorkbenchSection) {
    if (section.kind === 'identity') return <section key={section.kind} className="bot-workbench__identity" aria-label={section.title ?? '岗位档案'}>
      <img src={botPortraitUrl(bot.portraitId ?? 'man-01')} alt="" width="64" height="80" />
      <div><h2>{bot.name}</h2><p>{bot.role}</p></div>
    </section>;

    if (section.kind === 'tasks') return <section key={section.kind} aria-labelledby="bot-workbench-tasks">
        <h3 id="bot-workbench-tasks">{section.title ?? '现有任务'}</h3>
        <button type="button" onClick={()=>showCollaboration(true)}>今日协作 · 主责与协助</button>
        {collaborating&&<CollaborationToday owner={bot.id} close={()=>showCollaboration(false)}/>}
        {!bot.runningTaskId && tasks?.length === 0 && !tasksError && <p>无任务</p>}
        {!tasks && !tasksError && <p>正在读取任务…</p>}
        {tasksError && <p role="alert">暂时无法读取任务。 <button type="button" onClick={() => setRetry(n => n + 1)}>重试</button></p>}
        <ul>
          {bot.runningTaskId && <li><button type="button" onClick={() => onLocateTask(bot.runningTaskId!)}>
            {runningTask?.title || '当前会话任务'}<span>执行中</span>
          </button></li>}
          {tasks?.map(task => {
            const status = taskStatus(task);
            return <li key={`${task.kind}:${task.id}`}>
              <a href={`#/settings?tab=tasks&kind=${task.kind}&task=${encodeURIComponent(task.id)}`}>
                {task.title}{status && <span>{status}</span>}
              </a>
            </li>;
          })}
        </ul>
      </section>;
    return null;
  }

  const pinned = sections[0]?.kind === 'identity' ? sections[0] : undefined;
  return <>
    {pinned && renderSection(pinned)}
    <div className="bot-workbench__scroll">
      {(pinned ? sections.slice(1) : sections).map(renderSection)}
      <AdviceInbox key={bot.id} bot={bot.id} revision={adviceRevision} open={onAdvice} onUnread={onUnreadAdvice}/>
    </div>
  </>;
}
