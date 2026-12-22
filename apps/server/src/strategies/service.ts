/** `GET /api/strategies/:id/pools`: server-side proxy to the loopback strategy-hub. */

export interface StrategyPoolsResult {
  status: number;
  body: unknown;
}

export interface StrategyServiceOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
}

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 10_000;

function failure(message: string): StrategyPoolsResult {
  return { status: 503, body: { error: { code: 'strategy_unavailable', message } } };
}

export class StrategyService {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly cache = new Map<string, { phase:number; expiresAt: number; result: StrategyPoolsResult }>();
  private readonly pending = new Map<string, Promise<StrategyPoolsResult>>();

  constructor(options: StrategyServiceOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async pools(strategyId: string, date?: string): Promise<StrategyPoolsResult> {
    const started = this.now();
    // 15:00 Beijing is 07:00 UTC. Undated lookups roll over at every close.
    const period = (at:number) => date
      ? Number(at >= Date.parse(date+'T15:00:00+08:00'))
      : Math.floor((at - 7*3600_000)/86400_000);
    const phase = period(started);
    const base = `${strategyId}|${date ?? ''}`;
    const key = `${base}|${phase}`;
    const cached = this.cache.get(base);
    if (cached?.phase === phase && started < cached.expiresAt) return cached.result;
    const inFlight = this.pending.get(key);
    if (inFlight !== undefined) return inFlight;
    const load = this.fetchPools(strategyId, date)
      .then((result) => {
        if (result.status === 200 && period(this.now()) === phase) {
          this.cache.set(base, { phase, expiresAt: this.now() + this.ttlMs, result });
        }
        return result;
      })
      .finally(() => {
        this.pending.delete(key);
      });
    this.pending.set(key, load);
    return load;
  }

  private async fetchPools(strategyId: string, date?: string): Promise<StrategyPoolsResult> {
    const query = date === undefined || date === '' ? '' : `?date=${encodeURIComponent(date)}`;
    return this.read(`/v1/${encodeURIComponent(strategyId)}/pools${query}`);
  }

  async coverageNotice(day:string){
    const response=await this.read('/health');
    if(response.status!==200)return '本机策略服务暂不可用，请查看设置中的本地服务。';
    const status=(response.body as {scheduler?:{last_error?:unknown;status?:unknown;last_run?:unknown}}|null)?.scheduler;
    if(status?.status==='running'&&typeof status.last_run==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(status.last_run)&&status.last_run<=day)
      return '本机正在处理 '+status.last_run+' 的策略数据。完成前无法确认选股结果。';
    const error=status?.last_error;
    if(typeof error!=='string')return '';
    const history=/^(\d{4}-\d\d-\d\d) 日线不足：(至少需要此前|推进前缺少) ([1-9]\d{0,3}) 个交易日$/.exec(error);
    if(history&&history[1]!<=day){
      const stage=history[2]==='至少需要此前'?'首次计算':'继续计算';
      return history[1]+' '+stage+'需要先核对前 '+history[3]+' 个交易日的数据。请等待本机补齐交易日历和日线。';
    }
    const match=/^(\d{4}-\d\d-\d\d) (?:历史|回放)?日线不足：(\d{1,6})\/(\d{1,6})(?:，|$)/.exec(error);
    if(!match||match[1]!>day)return '';
    const names=/，缺少 (\d{1,6}) 只证券该日可核对的简称(?:，其中 (\d{1,6}) 只已有独立 ST 状态归档)?/.exec(error);
    const reason=names?'缺少 '+names[1]+' 只证券的当日简称'+
      (names[2]?'，其中 '+names[2]+' 只已有 ST 状态归档，不能代替历史简称':''):error.endsWith('，缺少可核对的前序交易状态')?'前序交易状态资料不足':'日线或交易状态资料不足';
    return match[1]+' '+reason+'，通过校验 '+match[2]+' / '+match[3]+' 只。等待数据补齐后再计算。';
  }

  diagnosis(code: string, date: string): Promise<StrategyPoolsResult> {
    return this.read('/v1/zhushenglang/diagnosis?' + new URLSearchParams({code, date}));
  }

  private async read(path: string): Promise<StrategyPoolsResult> {
    const url = this.baseUrl + path;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return failure('策略服务返回了无法识别的内容');
      }
      if (!response.ok) {
        if (typeof body === 'object' && body !== null) {
          return { status: response.status, body };
        }
        return failure(`策略服务返回 HTTP ${response.status}`);
      }
      return { status: 200, body };
    } catch {
      return failure('策略服务没有启动，请确认 strategy-hub 正在运行（127.0.0.1:18979）');
    } finally {
      clearTimeout(timer);
    }
  }
}
