// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import type {BotSummary} from '@chives/server/protocol';
import {Dock} from './Dock';
import {WatchInbox} from './WatchInbox';
import * as api from '../api/client';

afterEach(()=>{cleanup();vi.restoreAllMocks();});

const bot: BotSummary = {
  id: 'ceo', name: '总经理', role: '', avatar: {emblem: '', tone: ''},
  skills: [], mcp: [], model: 'default', canDelegateTo: [], background: false,
  status: 'idle', runningTaskId: null, pendingApprovals: 0, panels: [],
};

it.each([[0, ''], [1, '1'], [9, '9'], [10, '10'], [99, '99'], [100, '99+'], [1234, '99+']] as const)(
  'renders both dock counts for a total of %i independently of the notification preview', (total, shown) => {
    const first = Math.floor(total / 2);
    const bots = [first, total - first].map((n, i) => ({
      ...bot, id: String(i), unreadNotifications: n, watchCount: 27,
    }));
    render(<Dock initialization={[]} onInitialize={vi.fn()} bots={bots} notifications={[]}
      searchOpen={false} onSearch={vi.fn()} onMarkAllRead={vi.fn()} onOpenNotification={vi.fn()}
      watchInbox={{revision:0,unread:total,open:vi.fn(),read:vi.fn()}}/>);
    for (const [label, unit] of [['通知', ' 条未读'], ['盯盘', ' 条未读盯盘提醒']] as const) {
      const button = screen.getByRole('button', {name: label});
      expect(button.textContent).toBe(label + shown);
      expect(button.getAttribute('aria-description')).toBe(total ? total + unit : null);
    }
  });

it('opens the actual trader message and reads only that reminder',async()=>{
  const entry={id:'analysis:x',messageId:'message-x',taskId:'x',title:'均线发生变化',body:'交易员的判断',createdAt:'2026-12-04T07:00:00Z',readAt:null};
  const older={...entry,id:'analysis:y',title:'此前分析',readAt:entry.createdAt};
  vi.spyOn(api,'fetchWatchInboxPage').mockImplementation(async(kind,before)=>kind==='condition'?{entries:[],next:null}:
    before?{entries:[older],next:null}:{entries:[entry],next:entry.id});
  const open=vi.fn(),close=vi.fn(),read=vi.fn().mockResolvedValue(undefined);
  render(<WatchInbox inbox={{revision:0,unread:1,open,read}} close={close}/>);
  expect(await screen.findByText('暂无条件触发提醒。')).toBeTruthy();
  expect(screen.getByRole('heading',{name:'盯盘分析提醒'})).toBeTruthy();
  fireEvent.click(await screen.findByRole('button',{name:'更早提醒'}));
  expect(await screen.findByText('此前分析')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'较新提醒'}));
  fireEvent.click(await screen.findByText('均线发生变化'));
  await waitFor(()=>expect(open).toHaveBeenCalledWith(entry));
  expect(read).toHaveBeenCalledWith(entry.id);
  expect(close).toHaveBeenCalledTimes(1);
});
