import { useRef } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';

import type { BotSummary } from '@chives/server/protocol';
import { compareBotNetAssetValues } from '@chives/server/protocol';

import { botPortraitUrl } from './BotPortraitPicker';
import { BOT_STATUS_TONES, botStatusLabel } from '../utils/bots';
import './BotList.css';

const STATUS_TONES = BOT_STATUS_TONES;
function sidebarStatusLabel(bot: BotSummary): string {
  return bot.status === 'working' ? '思考' : botStatusLabel(bot);
}

export function approvalCount(bot: Pick<BotSummary, 'status' | 'pendingApprovals'>): number {
  if (typeof bot.pendingApprovals === 'number') return bot.pendingApprovals;
  return bot.status === 'awaiting_approval' ? 1 : 0;
}

export interface BotRowProps {
  bot: BotSummary;
  selected: boolean;
  onSelect: (botId: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, botId: string) => void;
  buttonRef: (element: HTMLButtonElement | null) => void;
}

export function BotRow({ bot, selected, onSelect, onKeyDown, buttonRef }: BotRowProps): ReactElement {
  const jobTitle = bot.name;
  const isFundManager = bot.id !== 'advisor';
  const netValue = bot.fundNetAssetValue?.toFixed(4) ?? '—';
  const annualReturn = bot.fundAnnualizedReturn == null ? '—' : `${(bot.fundAnnualizedReturn * 100).toFixed(2)}%`;
  const performanceLabel = `基金净值 ${netValue} · 平均年化收益率 ${annualReturn}`;
  const statusLabel = sidebarStatusLabel(bot);
  const onAssignment = bot.status==='idle' && (bot.incomingDelegations??0)>0;
  const idle = bot.status === 'idle' && !onAssignment && !(bot.waitingDelegations ?? 0);
  const count = approvalCount(bot);
  const unread = bot.unreadNotifications ?? 0;
  const classes = ['bot-row', `bot-row--${bot.status}`, `bot-row--${bot.background ? 'background' : 'foreground'}`];
  if (selected) classes.push('bot-row--selected');

  return (
    <li className="bot-list__item" data-dot-id={bot.id}>
      <button
        ref={buttonRef}
        type="button"
        className={classes.join(' ')}
        onClick={() => onSelect(bot.id)}
        onKeyDown={(event) => onKeyDown(event, bot.id)}
        aria-current={selected ? 'page' : undefined}
        aria-label={`${jobTitle}，${statusLabel}${count > 0 ? `，${count} 项待你批准` : ''}${unread > 0 ? `，${unread} 条未读通知` : ''}`}
        aria-description={isFundManager ? performanceLabel : undefined}
        title={jobTitle}
      >
        <img className="bot-row__portrait" src={botPortraitUrl(bot.portraitId ?? 'man-01')}
          alt="" width={32} height={40} draggable={false} />
        <span className="bot-row__body">
          <span className="bot-row__line">
            <span className="bot-row__identity">
              <span className="bot-row__name">{jobTitle}</span>
              {unread > 0 && <span className="bot-row__unread" aria-hidden="true">（{unread}）</span>}
            </span>
            <span className={`bot-row__status bot-row__status--${STATUS_TONES[onAssignment?'working':bot.status]}`}>
              <span className="bot-row__dot" aria-hidden="true" />
              <span className={idle ? "bot-row__status-label bot-row__status-label--idle" : "bot-row__status-label"}>{statusLabel}</span>
            </span>
          </span>
          <span className="bot-row__role" title={isFundManager ? performanceLabel : undefined}>
            {isFundManager ? `${netValue} · ${annualReturn}` : '盯盘、问答、调研'}
          </span>
        </span>
        {count > 0 ? (
          <span className="bot-row__badge" aria-label={`${count} 项待你批准`}>
            {count}
          </span>
        ) : null}
      </button>
    </li>
  );
}

export interface BotListProps {
  bots: BotSummary[];
  selectedId: string | null;
  onSelect: (botId: string) => void;
}

export function BotList({ bots, selectedId, onSelect }: BotListProps): ReactElement {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const ordered = [...bots].sort(compareBotNetAssetValues);

  const move = (botId: string, offset: number): void => {
    const index = ordered.findIndex((bot) => bot.id === botId);
    if (index === -1 || ordered.length === 0) return;
    const next = ordered[(index + offset + ordered.length) % ordered.length];
    if (next === undefined) return;
    onSelect(next.id);
    refs.current.get(next.id)?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, botId: string): void => {
    if(event.altKey)return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(botId, 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(botId, -1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = ordered[0];
      if (first !== undefined) {
        onSelect(first.id);
        refs.current.get(first.id)?.focus();
      }
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = ordered.at(-1);
      if (last !== undefined) {
        onSelect(last.id);
        refs.current.get(last.id)?.focus();
      }
    }
  };

  return <div className="bot-list">
    <ul className="bot-list__list" aria-label="总顾问与基金经理">{ordered.map(bot=><BotRow key={bot.id} bot={bot}
      selected={bot.id===selectedId} onSelect={onSelect} onKeyDown={handleKeyDown}
      buttonRef={el=>{if (el) refs.current.set(bot.id,el); else refs.current.delete(bot.id);}}/>)}</ul>
  </div>;
}

export interface BotRailProps {
  bots: BotSummary[];
  selectedId: string | null;
  onSelect: (botId: string) => void;
}

/** Avatar-only list used beside an open deliverable preview (画板 07). */
export function BotRail({ bots, selectedId, onSelect }: BotRailProps): ReactElement {
  return (
    <ul className="bot-rail" aria-label="Bot 列表（头像栏）">
      {[...bots].sort(compareBotNetAssetValues).map((bot) => {
        const jobTitle = bot.name;
        const count = approvalCount(bot);
        const selected = bot.id === selectedId;
        const onAssignment=bot.status==='idle' && (bot.incomingDelegations??0)>0;
        return (
          <li key={bot.id} className="bot-rail__item">
            <button
              type="button"
              className={`bot-rail__button bot-rail__button--${bot.status}${
                selected ? ' bot-rail__button--selected' : ''
              }`}
              onClick={() => onSelect(bot.id)}
              aria-current={selected ? 'page' : undefined}
              aria-label={`${jobTitle}，${sidebarStatusLabel(bot)}${
                count > 0 ? `，${count} 项待你批准` : ''
              }`}
              title={jobTitle}
            >
              <img className="bot-rail__portrait" src={botPortraitUrl(bot.portraitId ?? 'man-01')} alt="" width={24} height={24} />
              <span
                className={`bot-rail__status bot-rail__status--${STATUS_TONES[onAssignment?'working':bot.status]}`}
                aria-hidden="true"
              />
              {count > 0 ? (
                <span className="bot-rail__badge" aria-hidden="true">
                  {count}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
