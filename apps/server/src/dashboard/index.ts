/** `GET /api/dashboard/*`: loopback-only market and portfolio panels for the expert sidebar. */

import type {
  MarketDashboardDto,
  PortfolioDashboardDto,
} from '../api/protocol.js';
import { CoalescedTtlCache } from './cache.js';
import { worldIndices, worldIndustries } from './world.js';
import { callGateway, type GatewayOptions } from './gateway.js';
import { loadMarket, marketCacheTtlMs, marketSession } from './market.js';
import { parseSnapshot, PortfolioError, type SnapshotRunner } from './portfolio.js';
import type { MarketCompass } from './compass.js';

export interface DashboardResult {
  status: number;
  body: unknown;
}

export interface DashboardOptions {
  gateway: GatewayOptions;
  snapshot: SnapshotRunner;
  now?: () => Date;
  compass?: () => ReturnType<MarketCompass['snapshot']>;
}

type RankedStock = { code: string; name: string; change_pct: number | null };
type RankingQuote = { code: string; price: number | null; limit_down: number | null; volume_shares: number | null };

const RANKING_SIZE = 20;
const PORTFOLIO_TTL_MS = 15_000;

/** 限制并发地映射，保留输入顺序；用于并行的 gateway 报价批次。 */
async function mapConcurrent<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({length: Math.min(concurrency, items.length)}, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function failure(code: string, message: string): DashboardResult {
  return { status: 503, body: { error: { code, message } } };
}

export class DashboardService {
  private readonly gateway: GatewayOptions;
  private readonly snapshot: SnapshotRunner;
  private readonly now: () => Date;
  private readonly compass: DashboardOptions['compass'];
  private readonly marketCache: CoalescedTtlCache<MarketDashboardDto>;
  private portfolioCache: CoalescedTtlCache<PortfolioDashboardDto>;

  constructor(options: DashboardOptions) {
    this.gateway = options.gateway;
    this.snapshot = options.snapshot;
    this.now = options.now ?? (() => new Date());
    this.compass = options.compass;
    this.marketCache = new CoalescedTtlCache<MarketDashboardDto>(() => this.now().getTime());
    this.portfolioCache = new CoalescedTtlCache<PortfolioDashboardDto>(() => this.now().getTime());
  }

  private readonly boardCaches = new Map<string, CoalescedTtlCache<unknown>>();

  async board(part: 'gainers' | 'active' | 'sectors' | 'world' | 'limit-up' | 'limit-down' | 'sectors-hk' | 'sectors-us'): Promise<DashboardResult> {
    const cache = this.boardCaches.get(part) ?? new CoalescedTtlCache<unknown>(() => this.now().getTime());
    this.boardCaches.set(part, cache);
    try {
      const body = await cache.get(30_000, async () => {
        if (part === 'world') return worldIndices();
        if (part === 'sectors-hk' || part === 'sectors-us') return worldIndustries(part === 'sectors-hk' ? 'hk' : 'us');
        if (part === 'limit-up') return this.limitUp();
        if (part === 'limit-down') return this.limitDown();
        const sector = part === 'sectors';
        const result = await callGateway<{rows: unknown[]}>(this.gateway,
          sector ? 'market_sectors' : 'market_movers',
          sector ? {kind:'industry',sort:'amount',limit:12} : {kind:part,limit:7});
        return {rows: result.data.rows, asOf: result.as_of, stale: result.stale === true};
      });
      return {status:200,body};
    } catch (error) {
      console.warn('[dashboard-board]',part,error instanceof Error?error.message:String(error));
      return failure('market_unavailable','暂时取不到行情，稍后自动重试');
    }
  }

  async sectorLeaders(name: string | null): Promise<DashboardResult> {
    if (!name || name.length > 32) return {status:400, body:{error:{code:'invalid_industry', message:'行业名称无效'}}};
    try {
      const result = await callGateway<{rows: unknown[]}>(this.gateway, 'market_sectors', {
        kind: 'industry', code: 'ths:' + name, limit: 5,
      });
      return {status:200, body:{rows:result.data.rows, asOf:result.as_of, stale:result.stale === true}};
    } catch {
      return failure('industry_unavailable', '暂时取不到该行业的领涨股');
    }
  }

  private async limitUp() {
    type PoolRow = { code: string; name: string; change_pct: number | null };
    type Quote = { code: string; volume_shares: number | null };
    const pool = await callGateway<{ rows: PoolRow[]; count: number; date: string }>(
      this.gateway, 'market_limit_pool', { kind: 'zt', limit: 500 }
    );
    const byCode = new Map(pool.data.rows.map(row => [row.code, row]));
    if (byCode.size < pool.data.count) throw new Error('Incomplete limit-up pool');

    const codes = [...byCode.keys()];
    const volumes = new Map<string, number>();
    let stale = pool.stale === true;
    const codeBatches = Array.from({length: Math.ceil(codes.length / 20)},
      (_, index) => codes.slice(index * 20, index * 20 + 20));
    const quoteBatches = await mapConcurrent(codeBatches, 6, batch =>
      callGateway<{ quotes: Quote[] }>(this.gateway, 'market_quote', { codes: batch }));
    for (const quotes of quoteBatches) {
      stale ||= quotes.stale === true;
      for (const quote of quotes.data.quotes) {
        if (quote.volume_shares != null) volumes.set(quote.code, quote.volume_shares);
      }
    }
    if (codes.length > 20 && volumes.size !== codes.length) throw new Error('Incomplete trading volumes');

    const rows = [...byCode.values()]
      .map(row => ({...row, volume_shares: volumes.get(row.code) ?? null}))
      .sort((a, b) => (b.volume_shares ?? -1) - (a.volume_shares ?? -1) || a.code.localeCompare(b.code))
      .slice(0, 20);
    return { rows, asOf: pool.as_of, stale, tradingDate: pool.data.date };
  }

  private async limitDown() {
    const overview = await this.market();
    if (overview.status !== 200) throw new Error('Market breadth unavailable');
    const market = overview.body as MarketDashboardDto;
    const count = market.limit.limitDown;
    const limitOnly = count !== null && count >= RANKING_SIZE;
    const losers = await callGateway<{ rows: RankedStock[] }>(this.gateway, 'market_movers', {
      kind: 'losers', limit: limitOnly ? 200 : RANKING_SIZE, include_bj: false,
    });
    const candidates = [...new Map(losers.data.rows.map(row => [row.code, row])).values()]
      .filter(row => row.change_pct !== null && row.change_pct < 0)
      .sort((a, b) => (a.change_pct ?? 0) - (b.change_pct ?? 0) || a.code.localeCompare(b.code));

    const rows: Array<RankedStock & { volume_shares: number | null }> = [];
    let stale = market.stale || losers.stale === true;
    const candidateBatches = Array.from({length: Math.ceil(candidates.length / RANKING_SIZE)},
      (_, index) => candidates.slice(index * RANKING_SIZE, index * RANKING_SIZE + RANKING_SIZE));
    const quoteBatches = await mapConcurrent(candidateBatches, 6, batch =>
      callGateway<{ quotes: RankingQuote[] }>(this.gateway, 'market_quote', {
        codes: batch.map(row => row.code),
      }));
    for (let index = 0; index < candidateBatches.length; index++) {
      const batch = candidateBatches[index]!;
      const quotes = quoteBatches[index]!;
      stale ||= quotes.stale === true;
      const byCode = new Map(quotes.data.quotes.map(quote => [quote.code, quote]));
      for (const row of batch) {
        const quote = byCode.get(row.code);
        if (limitOnly && (quote?.price == null || quote.limit_down == null || quote.price !== quote.limit_down)) continue;
        rows.push({...row, volume_shares: quote?.volume_shares ?? null});
      }
      if (!limitOnly || rows.length >= count) break;
    }
    if (limitOnly && rows.length < count) throw new Error('Incomplete limit-down coverage');
    const byVolume = count !== null && count > RANKING_SIZE;
    if (byVolume) {
      if (rows.some(row => row.volume_shares == null)) throw new Error('Incomplete trading volumes');
      rows.sort((a, b) => (b.volume_shares ?? 0) - (a.volume_shares ?? 0));
    }
    return { rows: rows.slice(0, RANKING_SIZE), asOf: losers.as_of, stale, order: byVolume ? 'volume' : 'change', ...(count === null ? { breadthUnavailable: true } : {}) };
  }

  invalidatePortfolio(): void {
    this.portfolioCache = new CoalescedTtlCache<PortfolioDashboardDto>(() => this.now().getTime());
  }

  async market(): Promise<DashboardResult> {
    const ttl = marketCacheTtlMs(marketSession(this.now()));
    try {
      const body = await this.marketCache.get(ttl, () => loadMarket(this.gateway, this.now()));
      const compass=this.compass?.();
      const lastSeen=Date.parse(compass?.status.checkedAt??'');
      const age=+this.now()-lastSeen;
      if((body.breadth.up===null||body.breadth.down===null)&&compass?.breadth
        &&age>=0&&age<=120_000&&compass.status.session===body.session){
        const {up,down,upRatio}=compass.breadth;
        return {status:200,body:{...body,breadth:{up,down,upRatioPct:upRatio===null?null:upRatio*100}}};
      }
      return { status: 200, body };
    } catch {
      return failure('market_unavailable', '行情网关连不上，请确认 cn-market-gateway 正在运行');
    }
  }

  async portfolio(): Promise<DashboardResult> {
    try {
      // 交易/竞价时段沿用 15 秒；盘前与闭市时跟随行情缓存 TTL，避免固定每 15 秒重启一次 Python 快照。
      const ttl = Math.max(PORTFOLIO_TTL_MS, marketCacheTtlMs(marketSession(this.now())));
      const body = await this.portfolioCache.get(ttl, async () =>
        parseSnapshot(await this.snapshot()),
      );
      return { status: 200, body };
    } catch (error) {
      return failure(
        'portfolio_unavailable',
        error instanceof PortfolioError ? error.message : '持仓暂时取不到，稍后再试',
      );
    }
  }
}
