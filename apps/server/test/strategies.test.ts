import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp, type ChivesApp } from '../src/app.js';
import type { StrategyPoolsDto } from '../src/api/protocol.js';
import { StrategyService } from '../src/strategies/index.js';
import { FakeDriver } from '../src/harness/fake.js';
import { closeServer, listen, testConfig } from './support.js';

const POOLS: StrategyPoolsDto = {
  strategy: 'zhushenglang',
  name: '主升浪',
  date: '2026-11-17',
  latest_date: '2026-11-17',
  status: '已计算',
  counts: { first: 1, main: 1 },
  pools: {
    first: [{ code: '600519.SH', name: '贵州茅台', score: 85, k: 12, status: '优先级一', priority: 'p1' }],
    main: [{ code: '600519.SH', name: '贵州茅台', score: 90, gain: 0.12, drawdown: 0.01, ma10_count: 1 }]
  }
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  } as Response;
}

describe('StrategyService', () => {
  it('caches one strategy/date for 60 seconds and merges concurrent loads', async () => {
    let now = 1_000;
    const fetchMock = vi.fn(async () => jsonResponse(POOLS));
    const service = new StrategyService({
      baseUrl: 'http://127.0.0.1:8869',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => now
    });
    const first = await service.pools('zhushenglang', '2026-11-17');
    const second = await service.pools('zhushenglang', '2026-11-17');
    expect(first).toEqual({ status: 200, body: POOLS });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'http://127.0.0.1:8869/v1/zhushenglang/pools?date=2026-11-17'
    );

    now += 60_001;
    await service.pools('zhushenglang', '2026-11-17');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns the hub Chinese error instead of inventing data', async () => {
    const service = new StrategyService({
      baseUrl: 'http://127.0.0.1:8869',
      fetchImpl: (async () =>
        jsonResponse({ ok: false, message: '策略还没有计算过任何交易日' }, 503)) as unknown as typeof fetch
    });
    await expect(service.pools('zhushenglang')).resolves.toEqual({
      status: 503,
      body: { ok: false, message: '策略还没有计算过任何交易日' }
    });
  });
});

describe('GET /api/strategies/:id/pools', () => {
  let app: ChivesApp;
  let baseUrl: string;
  let dataDir: string;
  const pools = vi.fn(async () => ({ status: 200, body: POOLS }));

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'chives-strategy-api-'));
    const strategies = { pools } as unknown as StrategyService;
    app = createApp({
      config: testConfig(dataDir),
      driver: new FakeDriver(),
      strategies
    });
    baseUrl = await listen(app.server);
  });

  afterEach(async () => {
    await closeServer(app.server);
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    pools.mockClear();
  });

  it('forwards for a bot that subscribes to the strategy', async () => {
    const response = await fetch(
      `${baseUrl}/api/strategies/zhushenglang/pools?botId=zhushenglang&date=2026-11-17`
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual(POOLS);
    expect(pools).toHaveBeenCalledWith('zhushenglang', '2026-11-17');
  });

  it('allows shared strategy reads but rejects missing and unknown identities', async () => {
    const forbidden = await fetch(
      `${baseUrl}/api/strategies/zhushenglang/pools?botId=expert`
    );
    expect(forbidden.status).toBe(200);
    expect(pools).toHaveBeenCalledTimes(1);pools.mockClear();

    const missing = await fetch(`${baseUrl}/api/strategies/zhushenglang/pools`);
    expect(missing.status).toBe(400);

    const unknown = await fetch(`${baseUrl}/api/strategies/zhushenglang/pools?botId=ghost`);
    expect(unknown.status).toBe(404);
    expect(pools).not.toHaveBeenCalled();
  });

  it('rejects non-GET requests', async () => {
    const response = await fetch(
      `${baseUrl}/api/strategies/zhushenglang/pools?botId=zhushenglang`,
      { method: 'POST' }
    );
    expect(response.status).toBe(405);
  });
});

it('shows only bounded coverage counts and omits unrelated or private scheduler errors',async()=>{
  let last_error='2026-12-18 日线不足：0/5213，缺少 5213 只证券该日可核对的简称及 ST 状态 /private/hidden';
  const service=new StrategyService({baseUrl:'http://127.0.0.1',fetchImpl:async()=>Response.json({scheduler:{last_error}})});
  const notice=await service.coverageNotice('2026-12-18');
  expect(notice).toContain('当日简称');
  last_error='2026-12-18 日线不足：0/5213，缺少 5213 只证券该日可核对的简称，其中 5100 只已有独立 ST 状态归档';
  expect(await service.coverageNotice('2026-12-18')).toContain('5100 只已有 ST 状态归档');
  expect(notice).toContain('0 / 5213');
  expect(notice).not.toContain('private');
  expect(await service.coverageNotice('2026-12-17')).toBe('');
  last_error='failed at /private/hidden';
  expect(await service.coverageNotice('2026-12-18')).toBe('');
});

it('explains missing warmup sessions and count-only history or replay failures',async()=>{
  let last_error='';
  const service=new StrategyService({baseUrl:'http://127.0.0.1',fetchImpl:async()=>Response.json({scheduler:{last_error}})});
  for(const [reason,notice] of [
    ['日线不足：至少需要此前 10 个交易日','首次计算需要先核对前 10 个交易日'],
    ['日线不足：推进前缺少 10 个交易日','继续计算需要先核对前 10 个交易日'],
    ['历史日线不足：5100/5213','5100 / 5213'],
    ['回放日线不足：0/5213','0 / 5213'],
    ['历史日线不足：4200/5213，缺少可核对的前序交易状态','前序交易状态'],
  ] as const){
    last_error='2026-12-16 '+reason;
    expect(await service.coverageNotice('2026-12-18')).toContain(notice);
    expect(await service.coverageNotice('2026-12-15')).toBe('');
  }
  for(const error of ['回放日线不足：3/1234567','日线不足：至少需要此前 0 个交易日','历史日线不足：1/2 /private/path']){
    last_error='2026-12-16 '+error;
    expect(await service.coverageNotice('2026-12-18')).toBe('');
  }
});

it('shows the running session during startup without exposing unknown data',async()=>{
  const scheduler={last_run:'2026-12-18',status:'running',last_error:null};
  const service=new StrategyService({baseUrl:'http://127.0.0.1',fetchImpl:async()=>Response.json({scheduler})});
  expect(await service.coverageNotice('2026-12-18')).toContain('正在处理 2026-12-18');
  expect(await service.coverageNotice('2026-12-17')).toBe('');
  scheduler.last_run='/private/path';
  expect(await service.coverageNotice('2026-12-18')).toBe('');
});

it.each(['2026-12-21',undefined])('separates pending pool requests across the Beijing close (%s)',async day=>{
  let now=Date.parse('2026-12-21T14:59:59+08:00');
  let resolve!:(reply:Response)=>void;
  const pending=new Promise<Response>(done=>{resolve=done;});
  const fetcher=vi.fn().mockReturnValueOnce(pending).mockResolvedValue(jsonResponse({state:'closed'}));
  const service=new StrategyService({baseUrl:'http://localhost',now:()=>now,fetchImpl:fetcher});
  const query=()=>service.pools('zhushenglang',day);
  const prior=query();
  now+=1000;
  const after=query(),other=query();
  resolve(jsonResponse({state:'intraday'}));
  expect((await prior).body).toEqual({state:'intraday'});
  for(const result of await Promise.all([after,other,query()]))expect(result.body).toEqual({state:'closed'});
  expect(fetcher).toHaveBeenCalledTimes(2);
});
