import {NotificationService} from '../src/notifications/service.js';
import {EventBus} from '../src/events/index.js';
import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WaveStock, WavePool } from '../src/api/protocol.js';
import { SurgeBoard, selectWaves } from '../src/strategies/surge.js';
import { StrategyService } from '../src/strategies/service.js';
import { Store } from '../src/store/index.js';
import type { Orchestrator } from '../src/orchestrator.js';

const day = '2026-12-04';
function stock(i: number): WaveStock {
  return {
    code: String(600000 + i) + '.SH',
    name: '样本' + i,
    round: 1,
    price: 10,
    change: 0.01,
    events: [],
    gap: 0.02,
    volumeRatio: 0.8,
    main: { rank: i, score: 80, drawdown: 0.02, ma10_obs_left: 0 } as WavePool,
  };
}
function setup(i: number): WaveStock {
  const item = stock(i);
  delete item.main;
  item.first = { rank: i, ma_score: 100, s1_status: 'normal', s2_status: 'normal', t_star: null } as WavePool;
  return item;
}
describe('主升浪精选', () => {
  it('区分二板入池与账户候选，保留确切日期并应用退出信号', async () => {
    const code = '600519.SH';
    const response = {code, date: day, verified: true, signals: ['二板', '入主升浪池']};
    const fetcher = vi.fn(async () => Response.json(response));
    const service = new StrategyService({baseUrl:'http://127.0.0.1:8869',fetchImpl:fetcher});
    const root = mkdtempSync(join(tmpdir(), 'wave-diagnosis-'));
    const store = Store.open(root);
    try {
      const board = new SurgeBoard(root, service, store, () => new Date(day));
      expect(await board.diagnose(code,day)).toMatchObject({orderSignal:null});
      expect(fetcher.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8869/v1/zhushenglang/diagnosis?code=600519.SH&date='+day);
      response.signals = ['启动'];
      expect(await board.diagnose(code,day)).toMatchObject({orderSignal:'买入候选'});
      response.signals = ['启动','主升浪移出'];
      expect(await board.diagnose(code,day)).toMatchObject({orderSignal:'持仓退出'});
      await expect(board.diagnose(code,'2026-12-03')).rejects.toThrow('主升浪诊断暂不可用');
    } finally {
      store.close();
      rmSync(root, {recursive:true,force:true});
    }
  });
  it('按池内顺序分配4/3/3，重叠标的只入选一次，排除缺行情和观察期', () => {
    const starts = [1, 2, 3, 4, 5].map((i) => ({ ...stock(i), first: setup(i).first!, events: ['启动'] }));
    const stocks = [...starts, ...[6, 7, 8, 9].map(setup), ...[10, 11, 12, 13].map(stock)];
    expect(selectWaves(stocks.reverse())).toEqual(
      [1, 2, 3, 4, 6, 7, 8, 10, 11, 12].map((i) => stock(i).code),
    );
    expect(
      selectWaves([
        { ...stock(1), price: null },
        { ...stock(2), events: ['MA10跌破'] },
        { ...stock(3), main: { ...stock(3).main!, ma10_obs_left: 1 } },
        stock(4),
      ]),
    ).toEqual([stock(4).code]);
    expect(selectWaves(Array.from({ length: 18 }, (_, i) => stock(i)))).toHaveLength(10);
  });
  it.each([false,true])('跳过未认证日期，按交易日冻结并复核实际首只，存在旧盘中快照=%s', async (hasLegacy) => {
    const root = mkdtempSync(join(tmpdir(), 'chives-wave-'));
    const store = Store.open(join(root, 'user-data'));
    const engine = join(root, 'runtime', 'surge');
    const market = join(root, 'public-data', 'mechanical-cache', 'marketdata');
    mkdirSync(engine, { recursive: true });
    mkdirSync(market, { recursive: true });
    const daily = new DatabaseSync(join(market, 'daily.sqlite'));
    const output = new DatabaseSync(join(engine, 'surge.sqlite'));
    const prevDaily = process.env.CN_DAILY_STORE_DB,
      prevEngine = process.env.SURGE_ENGINE_DB;
    delete process.env.CN_DAILY_STORE_DB;
    delete process.env.SURGE_ENGINE_DB;
    try {
      daily.exec(`CREATE TABLE bars(code,date,open,high,low,close,volume,adj_factor);
        CREATE TABLE calendar(date);CREATE TABLE securities(code,name);
        INSERT INTO calendar VALUES('2026-12-04'),('2026-12-07');
        INSERT INTO bars VALUES ('600001.SH','2026-12-04',10,10,10,10,500,1),('600001.SH','2026-12-07',11,11,11,11,600,1);`);
      output.exec(`CREATE TABLE meta(key,value); CREATE TABLE events(id,code,round_id,date,event);
        INSERT INTO meta VALUES('coverage:2026-12-04','{"status":"complete"}');
        INSERT INTO events VALUES(1,'600001.SH',1,'2026-12-04','二板');`);
      const service = new StrategyService({ baseUrl: 'http://localhost', ttlMs: 0 });
      const input = {
        date: day,
        latest_date: day,
        status: '日线不足',
        coverage: { status: 'partial', valid: 1, expected: 2 },
        pools: { first: [], main: [{ ...stock(1).main, code: '600001.SH', round_id: 1, name: '样本' }] },
      };
      vi.spyOn(service, 'pools').mockResolvedValue({ status: 200, body: input });
      const board = new SurgeBoard(root, service, store, () => new Date('2026-12-04T08:00:00Z'));
      const submitProactive = vi.fn();
      const cio = { submitProactive } as unknown as Orchestrator;
      await board.tick(day, cio, true);
      expect(board.dates()).toEqual([]);
      expect(submitProactive).not.toHaveBeenCalled();
      input.status = '已计算';
      input.coverage = { status: 'complete', valid: 2, expected: 2 };
      const intraday=new SurgeBoard(root,service,store,()=>new Date(day+'T14:59:59+08:00'));
      await intraday.tick(day,cio,true);
      expect(intraday.dates()).toEqual([]);
      expect(submitProactive).not.toHaveBeenCalled();
      const folder=join(root,'public-data','mechanical-cache','surge-picks');
      mkdirSync(folder,{recursive:true});
      const legacy=JSON.stringify({version:'v1',date:day,generated:day+'T14:59:59+08:00',
        coverage:input.coverage,picks:[],stocks:[]});
      if(hasLegacy)writeFileSync(join(folder,day+'.json'),legacy);
      expect(board.published(day)).toBeUndefined();
      expect(board.history(day,30)).toEqual([]);
      store.settings.set('proactive', { enabled: false });
      await board.tick(day, cio, true);
      expect(board.dates()).toEqual([day]);
      if(hasLegacy)expect(readFileSync(join(folder,day+'.json'),'utf8')).toBe(legacy);
      expect(board.published(day)?.picks).toEqual(['600001.SH']);
      const quiet='2026-12-03';
      writeFileSync(join(folder,quiet+'.json'),JSON.stringify({version:'v1',date:quiet,generated:quiet+'T16:00:00+08:00',
        coverage:input.coverage,picks:[],stocks:[]}));
      expect(board.dates()).toContain(quiet);
      expect(board.activityDates(day)).toEqual([day]);
      expect(board.activityDates(quiet)).toEqual([]);
      expect(submitProactive).not.toHaveBeenCalled();
      input.pools.main = [];
      store.settings.set('proactive', { enabled: true });
      await board.tick(day, cio, true);
      expect(submitProactive).toHaveBeenCalledWith(
        'cio',
        expect.objectContaining({ prompt: expect.stringContaining('600001.SH') }),
      );
      store.settings.set('surge.subscriptions',{daily:true,watchlist:true});
      const notifications=new NotificationService({store,bus:new EventBus(),now:()=>new Date(),botName:id=>id==='advisor'?'总顾问':id});
      for(let i=0;i<2;i++)await board.notify(day,notifications,()=>['600001.SH'],async()=>[]);
      const rows=notifications.list({limit:10}).map(r=>notifications.toDto(r));
      expect(rows).toHaveLength(2);
      expect(rows.every(r=>r.botId==='advisor'&&r.botName==='总顾问')).toBe(true);
      expect(board.history(day, 30)[0]?.returns[0]).toBeNull();
      expect(board.history('2026-12-07', 30)[0]?.returns[0]).toBeCloseTo(0.1);
    } finally {
      if (prevDaily !== undefined) process.env.CN_DAILY_STORE_DB = prevDaily;
      if (prevEngine !== undefined) process.env.SURGE_ENGINE_DB = prevEngine;
      daily.close();
      output.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
