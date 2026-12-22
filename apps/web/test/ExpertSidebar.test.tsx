import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MarketDashboardDto, PortfolioDashboardDto } from '@chives/server/protocol';
import { refreshIntervalMs,useExpertSidebarData } from '../src/components/ExpertSidebarData';
import { ExpertSidebarMarket } from '../src/components/ExpertSidebarMarket';
import { jsonResponse } from './testUtils';

function marketDto(overrides: Partial<MarketDashboardDto> = {}): MarketDashboardDto {
  return {
    indexes: [
      {
        code: '000001.SH',
        name: '上证指数',
        price: 3580.1,
        changePct: 0.62,
        amountYuan: 681622296204,
        spark: [3570, 3575, 3580]
      },
      {
        code: '399001.SZ',
        name: '深证成指',
        price: 10647.7,
        changePct: -0.4,
        amountYuan: 759832962733,
        spark: []
      },
      { code: '399006.SZ', name: '创业板指', price: 2295.2, changePct: -1.07, amountYuan: null, spark: [] },
      { code: '000300.SH', name: '沪深300', price: 3972.64, changePct: -0.18, amountYuan: null, spark: [] },
      { code: '000688.SH', name: '科创50', price: 1221.24, changePct: 0.42, amountYuan: null, spark: [] }
    ],
    amountYuan: 1441455258937,
    breadth: { up: 1236, down: 3930, upRatioPct: 23.93 },
    limit: { limitUp: 37, limitDown: 70 },
    asOf: '2026-11-17T15:00:00+08:00',
    session: 'trading',
    stale: false,
    ...overrides
  };
}

function portfolioDto(overrides: Partial<PortfolioDashboardDto> = {}): PortfolioDashboardDto {
  return {
    asOf: '2026-11-17T10:30:00+08:00',
    cash: 5000,
    summary: {
      positionCount: 1,
      pricedCount: 1,
      unpricedCount: 0,
      totalMarketValue: 10000,
      totalPnl: 2000,
      totalPnlPct: 25,
      todayPnl: 1000,
      todayPnlPct: 12.5
    },
    positions: [
      {
        code: '600000.SH',
        name: '浦发银行',
        qty: 1000,
        costPrice: 8,
        price: 10,
        prevClose: 9,
        changePct: 11.11,
        marketValue: 10000,
        pnl: 2000,
        pnlPct: 25,
        todayPnl: 1000,
        priceAvailable: true
      }
    ],
    unpriced: [],
    empty: false,
    warnings: [],
    ...overrides
  };
}

interface FetchHandlers {
  market?: () => Promise<Response> | Response;
  portfolio?: () => Promise<Response> | Response;
}

function stubDashboardFetch(handlers: FetchHandlers = {}): {
  market: ReturnType<typeof vi.fn>;
  portfolio: ReturnType<typeof vi.fn>;
} {
  const market = vi.fn(async () =>
    handlers.market === undefined ? jsonResponse(marketDto()) : await handlers.market()
  );
  const portfolio = vi.fn(async () =>
    handlers.portfolio === undefined ? jsonResponse(portfolioDto()) : await handlers.portfolio()
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/dashboard/market') return market();
      if (url === '/api/dashboard/portfolio') return portfolio();
      return jsonResponse({ error: { code: 'not_found', message: 'not found' } }, 404);
    })
  );
  return { market, portfolio };
}

function MarketHarness({token=0}:{token?:number}){
  const data=useExpertSidebarData('market',token);
  return <p>{data.market.status}</p>;
}
function renderPanel(_panel:'market',token=0){
  return {ui:render(<MarketHarness token={token}/>)};
}

beforeEach(() => {
  window.localStorage.clear();
  // A returning user who closed every panel; the first-visit default is tested on its own.
  for (const bot of ['expert', 'research', 'zhushenglang']) window.localStorage.setItem(`chives.panel.v2.${bot}`, '');
  window.innerWidth = 1400;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('SidePanel refresh', () => {
  it('maps trading and the call auction to 10s, pre-open to 1 minute, anything else to 5 minutes', () => {
    expect(refreshIntervalMs('trading')).toBe(10_000);
    expect(refreshIntervalMs('auction')).toBe(10_000);
    expect(refreshIntervalMs('pre_open')).toBe(60_000);
    expect(refreshIntervalMs('lunch_break')).toBe(300_000);
    expect(refreshIntervalMs('closed')).toBe(300_000);
    expect(refreshIntervalMs('holiday')).toBe(300_000);
    expect(refreshIntervalMs(null)).toBe(300_000);
  });

  it('refreshes only the open panel every 10s while trading', async () => {
    vi.useFakeTimers();
    const { market, portfolio } = stubDashboardFetch();
    renderPanel('market');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(market).toHaveBeenCalledTimes(1);
    expect(portfolio).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(market).toHaveBeenCalledTimes(2);
    expect(portfolio).not.toHaveBeenCalled();
  });

  it('pauses while the page is hidden and refreshes once when visible', async () => {
    vi.useFakeTimers();
    const { market } = stubDashboardFetch();
    renderPanel('market');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(market).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(market).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(market).toHaveBeenCalledTimes(2);
  });

  it('refreshes once when the bot task ends', async () => {
    const { market } = stubDashboardFetch();
    const { ui } = renderPanel('market', 0);
    await screen.findByText('ready');
    expect(market).toHaveBeenCalledTimes(1);

    ui.rerender(<MarketHarness token={1}/>);
    await waitFor(() => expect(market).toHaveBeenCalledTimes(2));
  });
});


it('renders market quotes in the dashboard and preserves the last quote on refresh errors',()=>{
  const data=marketDto();
  const ui=render(<ExpertSidebarMarket state={{status:'ready',data}} embedded/>);
  expect(screen.getByText('上证指数')).toBeTruthy();
  expect(screen.getByText('+0.62%').className).toContain('expert-sidebar__price--up');
  ui.rerender(<ExpertSidebarMarket state={{status:'error',data}} embedded/>);
  expect(screen.getByText('上证指数')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('稍后自动重试');
});
