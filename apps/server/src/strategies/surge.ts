import { parseCatalog, parseObject } from '../dashboard/feature-data.js';
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync,
  statSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  linkSync,
  unlinkSync,
} from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { StrategyService } from './service.js';
import type { NotificationService } from '../notifications/service.js';
import { normalizeSymbolCode } from '../symbols.js';
import type { Store } from '../store/index.js';
import { readProactiveSettings } from '../proactive-settings.js';
import type { Orchestrator } from '../orchestrator.js';
import { waveOrderSignal } from './fund.js';

import type { WavePool, WaveStock, WaveDay, WaveDiagnosis } from '../api/protocol.js';
interface Pools {
  date: string;
  latest_date: string | null;
  status: string;
  coverage: { valid: number; expected: number; status: string };
  pools: { first: WavePool[]; main: WavePool[] };
}
type Bar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  adj_factor: number;
};
const riskEvents = /跌破|移出|破位|收复|修复/;
const startEvents = /^(二板|启动|优先级[一二]确定)$/;
const pct = (x: number) => (x * 100).toFixed(1) + '%';

export function selectWaves(stocks: WaveStock[]) {
  const groups: WaveStock[][] = [[], [], []];
  for (const stock of stocks) {
    const { first: f, main: m, events, price, gap } = stock;
    if (!price || m?.ma10_obs_left || events.some((e) => /跌破|移出|破位/.test(e))) continue;
    const trigger = events.find((e) => startEvents.test(e));
    if (m && trigger) {
      stock.category = '启动关注';
      stock.reason =
        trigger +
        (f?.vr != null ? ' · 启动量比 ' + f.vr.toFixed(2) : trigger === '二板' ? ' · 直接入池' : '');
      groups[0]!.push(stock);
    } else if (
      f &&
      !f.t_star &&
      f.s1_status === 'normal' &&
      f.s2_status === 'normal' &&
      f.ma_score === 100 &&
      gap != null &&
      gap >= 0 &&
      gap <= 0.03
    ) {
      stock.category = '蓄势关注';
      stock.reason = '本轮均线曾收拢 · 距突破线 ' + pct(gap);
      groups[1]!.push(stock);
    } else if (m && m.score >= 80 && m.drawdown != null && m.drawdown < 0.06) {
      stock.category = '趋势关注';
      stock.reason = '主升浪 ' + m.score + ' 分 · 高点回撤 ' + pct(m.drawdown);
      groups[2]!.push(stock);
    }
  }
  const picks: WaveStock[] = [];
  for (const [i, group] of groups.entries()) {
    const rank = (s: WaveStock) => (i === 1 ? s.first!.rank : s.main!.rank);
    group.sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code));
    picks.push(...group.splice(0, i === 0 ? 4 : 3));
  }
  for (const group of groups) picks.push(...group.slice(0, 10 - picks.length));
  return picks.map((s) => s.code);
}

export function buildDay(data: Pools, engine: DatabaseSync, daily: DatabaseSync, now: Date): WaveDay {
  const day = data.date;
  const proof = engine.prepare('SELECT value FROM meta WHERE key=?').get('coverage:' + day);
  if (
    !proof ||
    JSON.parse(String(proof.value)).status !== 'complete' ||
    data.coverage.status !== 'complete' ||
    !(data.coverage.expected > 0 && data.coverage.valid / data.coverage.expected >= 0.95)
  )
    throw Error('主升浪回放未通过');
  const map = new Map<string, WaveStock>();
  function row(code: string, round: number, name: string) {
    let item = map.get(code);
    if (!item) {
      item = { code, name, round, events: [], price: null, change: null, gap: null, volumeRatio: null };
      map.set(code, item);
    }
    return item;
  }
  for (const pool of ['first', 'main'] as const) {
    for (const r of data.pools[pool]) row(r.code, r.round_id, r.name)[pool] = r;
  }
  const name = daily.prepare('SELECT name FROM securities WHERE code=?');
  for (const event of engine
    .prepare('SELECT code,round_id,event FROM events WHERE date=? ORDER BY id')
    .all(day)) {
    const code = String(event.code);
    if (!map.has(code) && !riskEvents.test(String(event.event))) continue;
    row(code, Number(event.round_id), String(name.get(code)?.name ?? code)).events.push(String(event.event));
  }
  const bars = daily.prepare(
    'SELECT * FROM bars WHERE code=? AND date<=? AND volume>0 AND adj_factor>0 ORDER BY date DESC LIMIT 6',
  );
  for (const s of map.values()) {
    const history = bars.all(s.code, day) as unknown as Bar[];
    const [last, prev] = history;
    if (!last || last.date !== day || Math.min(last.open, last.close, last.high, last.low) <= 0) continue;
    s.price = last.close;
    if (prev) s.change = (last.close * last.adj_factor) / (prev.close * prev.adj_factor) - 1;
    if (history.length === 6)
      s.volumeRatio = (last.volume * 5) / history.slice(1).reduce((n, b) => n + b.volume, 0);
    if (s.first?.hb && s.first.close) s.gap = s.first.hb / s.first.close - 1;
  }
  const stocks = [...map.values()];
  return {
    version: 'v1',
    date: day,
    generated: now.toISOString(),
    coverage: data.coverage,
    stocks,
    picks: selectWaves(stocks),
  };
}

export function wavePrompt(board: WaveDay) {
  const picks = board.picks.map((code) => {
    const s = board.stocks.find((x) => x.code === code)!;
    return [s.code, s.name, s.category, s.reason, s.price];
  });
  return (
    '请完成 ' +
    board.date +
    ' 主升浪精选盘后核对。必须实际调用 strategy_pools，strategy_id=zhushenglang，date=' +
    board.date +
    '，limit=5，核实交易日和双池数量。再调用 strategy_round 核对精选首只 ' +
    board.picks[0] +
    '，使用相同策略和日期。名单依次为代码、名称、类别、理由、收盘价（元）' +
    JSON.stringify(picks) +
    '。仅依据当日及更早信息，简述入选总数、首只股票的信号、下一观察点和失效条件。用纯文本，限200字。不要改名单、发通知或创建任务。'
  );
}

export class SurgeBoard {
  private local: string;
  private shared: string;
  readonly daily: string;
  private engine: string;
  private loading = new Map<string, Promise<WaveDay | Pools>>();
  constructor(
    root: string,
    private service: StrategyService,
    private store: Store,
    private now: () => Date,
  ) {
    const installation = basename(dirname(root)) === 'releases' ? dirname(dirname(root)) : root;
    this.local = join(installation, 'public-data', 'mechanical-cache', 'surge-picks');
    this.shared = join(root, 'featured-data', 'surge-picks');
    this.daily =
      process.env.CN_DAILY_STORE_DB ||
      join(installation, 'public-data', 'mechanical-cache', 'marketdata', 'daily.sqlite');
    this.engine = process.env.SURGE_ENGINE_DB || join(root, 'runtime', 'surge', 'surge.sqlite');
  }
  dates() {
    const files = [this.local, this.shared].flatMap((dir) => (existsSync(dir) ? readdirSync(dir) : []));
    return [...new Set(files.filter((f) => /^\d{4}-\d\d-\d\d(?:\.close)?\.json$/.test(f)).map((f) => f.slice(0, 10)))]
      .sort()
      .reverse();
  }
  private activityIndex=new Map<string,{key:string;visible:boolean}>();
  activityDates(through:string){
    const stamp=(path:string)=>{
      const file=statSync(path,{throwIfNoEntry:false});
      return file ? file.size+'-'+file.mtimeMs : '';
    };
    const catalog=stamp(join(this.shared,'..','catalog.json'));
    return this.dates().filter(day=>{
      if(day>through)return false;
      try{
        const key=[catalog,stamp(join(this.shared,day+'.json')),stamp(join(this.local,day+'.close.json')),
          stamp(join(this.local,day+'.json'))].join('/');
        const cached=this.activityIndex.get(day);
        if(cached?.key===key)return cached.visible;
        const board=this.read(day);
        const visible=!!(board?.picks.length||board?.stocks.some(stock=>stock.first||stock.main||
          stock.events.some(e=>/跌破|移出|破位|收复|修复|^(启动|二板|优先级[一二]确定)$/.test(e))));
        this.activityIndex.set(day,{key,visible});
        return visible;
      }catch{return false;} // Unreadable snapshots cannot be selected.
    });
  }
  subscriptions() {
    return (
      this.store.settings.get<{ daily: boolean; watchlist: boolean }>('surge.subscriptions') ?? {
        daily: false,
        watchlist: false,
      }
    );
  }
  async notify(
    day: string,
    notifications: NotificationService,
    followed: () => string[],
    held: () => Promise<string[]>,
  ) {
    const prefs = readProactiveSettings(this.store);
    if (!prefs.enabled || prefs.observeOnly || !prefs.autoAnalysis) return;
    const board = this.read(day);
    if (!board) return;
    const sub = this.subscriptions();
    if (sub.daily && board.picks.length) {
      const names = board.picks.map((code) => board.stocks.find((s) => s.code === code)?.name || code);
      notifications.notifySystem('surge.daily', day, '主升浪精选 · ' + day, names.join('、'), 'advisor');
    }
    if (this.store.settings.get('surge.signals') === day) return;
    const relevant = board.stocks.filter((s) =>
      s.events.some((e) =>
        /^(启动|二板|优先级[一二]确定|入主升浪池|主升浪移出|MA10跌破|MA10修复|支撑最终破位)$/.test(e),
      ),
    );
    if (!relevant.length) return;
    const positions = new Set((await held()).map(normalizeSymbolCode));
    const watching = new Set(sub.watchlist ? followed().map(normalizeSymbolCode) : []);
    const changes = relevant.filter((s) => positions.has(s.code) || watching.has(s.code));
    if (changes.length)
      notifications.notifySystem(
        'surge.signals',
        day,
        '主升浪持仓与自选变化 · ' + day,
        changes
          .map((s) => s.name + ' ' + s.events.join('、'))
          .join('。')
          .slice(0, 300),
        'advisor',
      );
    else this.store.settings.set('surge.signals', day);
  }
  private read(day: string) {
    for (const dir of [this.shared, this.local]) {
      const corrected = join(dir, day + '.close.json');
      const path = dir===this.local && existsSync(corrected) ? corrected : join(dir, day + '.json');
      if (!existsSync(path)) continue;
      const bytes = readFileSync(path);
      let board: WaveDay;
      if (dir === this.shared) {
        const catalog = parseCatalog(readFileSync(join(dir, '..', 'catalog.json')));
        const entry = catalog.files.find((f) => f.path === 'surge-picks/' + day + '.json');
        if (!entry) throw Error('精选未列入公共清单');
        board = parseObject(entry, bytes).o;
      } else board = JSON.parse(bytes.toString('utf8'));
      if (
        board.date !== day ||
        board.version !== 'v1' ||
        board.coverage.status !== 'complete' ||
        !(board.coverage.expected > 0 && board.coverage.valid / board.coverage.expected >= 0.95) ||
        board.picks.length > 10 ||
        new Set(board.picks).size !== board.picks.length ||
        board.picks.some((code) => !board.stocks.some((s) => s.code === code))
      )
        throw Error('精选快照校验失败');
      if (dir===this.local && !(Date.parse(board.generated)>=Date.parse(day+'T15:00:00+08:00'))) continue;
      return board;
    }
    return undefined;
  }
  async diagnose(code: string, day: string): Promise<WaveDiagnosis | null> {
    const response = await this.service.diagnosis(code, day);
    if (response.status === 404) return null;
    const report = response.body as Omit<WaveDiagnosis, 'orderSignal'>;
    if (response.status !== 200 || report.date !== day || report.code !== code || !Array.isArray(report.signals))
      throw Error('主升浪诊断暂不可用');
    return {...report, orderSignal: report.verified ? waveOrderSignal(report.signals) : null};
  }
  published(day: string) {
    return this.read(day);
  }
  load(day: string) {
    if (+this.now() < Date.parse(day+'T15:00:00+08:00')) {
      return Promise.resolve<Pools>({date:day,latest_date:null,status:'等待收盘',
        coverage:{valid:0,expected:0,status:'partial'},pools:{first:[],main:[]}});
    }
    const cached = this.read(day);
    if (cached) return Promise.resolve(cached);
    const running = this.loading.get(day);
    if (running) return running;
    const work = this.generate(day).finally(() => this.loading.delete(day));
    this.loading.set(day, work);
    return work;
  }
  private async generate(day: string) {
    const result = await this.service.pools('zhushenglang', day);
    if (result.status !== 200) throw Error('主升浪服务暂不可用');
    const data = result.body as Pools;
    if (data.date !== day) throw Error('策略交易日不符');
    if ((data.status !== '历史' && (data.status !== '已计算' || data.latest_date !== day)) || data.coverage.status !== 'complete')
      return data;
    const engine = new DatabaseSync(this.engine, { readOnly: true });
    let daily: DatabaseSync | undefined;
    try {
      daily = new DatabaseSync(this.daily, { readOnly: true });
      const board = buildDay(data, engine, daily, this.now());
      const priorDate = String(
        daily.prepare('SELECT max(date) d FROM calendar WHERE date<?').get(day)?.d ?? '',
      );
      const prior = priorDate ? this.read(priorDate) : undefined;
      for (const s of board.stocks.filter((s) => board.picks.includes(s.code))) {
        const previous = prior?.stocks.find(
          (x) => x.code === s.code && x.round === s.round && prior.picks.includes(x.code),
        );
        s.since = previous?.since ?? day;
        s.streak = (previous?.streak ?? 0) + 1;
      }
      mkdirSync(this.local, { recursive: true });
      const tmp = join(this.local, randomUUID() + '.tmp');
      writeFileSync(tmp, JSON.stringify(board));
      try {
        // Keep pre-close snapshots from older installations intact.
        const original=join(this.local,day+'.json');
        const destination=existsSync(original)?join(this.local,day+'.close.json'):original;
        if (!this.read(day)) linkSync(tmp,destination);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      } finally {
        unlinkSync(tmp);
      }
      const published=this.read(day);
      if (!published) throw Error('收盘精选尚未生成');
      return published;
    } finally {
      engine.close();
      daily?.close();
    }
  }
  private task(day: string) {
    return this.store.db
      .prepare(
        "SELECT id,status,started_at FROM tasks WHERE bot_id='cio' AND origin='routine' AND title=? ORDER BY started_at DESC LIMIT 3",
      )
      .all('主升浪精选 · ' + day);
  }
  comment(day: string) {
    const task = this.task(day)[0];
    if (!task || task.status !== 'done') return null;
    const tools = this.store.toolEvents.listByTask(String(task.id)).filter((t) => {
      if (
        t.status !== 'completed' ||
        !t.output ||
        /engine_unreachable|策略服务暂不可用|日线不足/.test(t.output)
      )
        return false;
      const input = t.rawInput as { date?: string; strategy_id?: string } | null;
      return (
        (!input?.date || input.date === day) && (!input?.strategy_id || input.strategy_id === 'zhushenglang')
      );
    });
    if (!['strategy_pools', 'strategy_round'].every((key) => tools.some((t) => t.title.includes(key))))
      return null;
    const messages=this.store.messages.listByTask(String(task.id));
    const nextUser=messages.findIndex(m=>m.role==='user');
    return messages.slice(0,nextUser<0?undefined:nextUser).findLast(m=>m.role==='bot'&&m.kind==='text'&&m.content.trim())?.content??null;
  }
  async tick(day: string, orchestrator: Orchestrator, hired: boolean) {
    const board = await this.load(day);
    if (!('picks' in board) || !board.picks.length || !hired) return;
    if (existsSync(join(this.shared, day + '.json'))) {
      const local = await this.service.pools('zhushenglang', day);
      if (local.status !== 200 || (local.body as Pools).status !== '已计算') return;
    }
    const prefs = readProactiveSettings(this.store);
    if (!prefs.enabled || !prefs.autoAnalysis || prefs.observeOnly || this.store.tasks.findRunning('cio'))
      return;
    const tasks = this.task(day);
    if (
      tasks.length >= 3 ||
      this.comment(day) ||
      tasks[0]?.status === 'running' ||
      tasks[0]?.status === 'cancelled' ||
      (tasks[0] && this.now().getTime() - Date.parse(String(tasks[0].started_at)) < 600000)
    )
      return;
    await orchestrator.submitProactive('cio', {
      origin: 'routine',
      title: '主升浪精选 · ' + day,
      label: '盘后复核',
      meta: { source: 'surge-review', day },
      prompt: wavePrompt(board),
    });
  }
  detail(day: string, code: string) {
    const stock = this.read(day)?.stocks.find((s) => s.code === code);
    if (!stock || !existsSync(this.engine) || !existsSync(this.daily)) return null;
    const engine = new DatabaseSync(this.engine, { readOnly: true });
    let daily: DatabaseSync | undefined;
    try {
      const round = engine
        .prepare('SELECT F,C_F,G,L_F FROM rounds WHERE code=? AND round_id=? AND F<=?')
        .get(code, stock.round, day);
      if (!round) return null;
      const events = engine
        .prepare('SELECT date,event FROM events WHERE code=? AND round_id=? AND date<=? ORDER BY date,id')
        .all(code, stock.round, day);
      daily = new DatabaseSync(this.daily, { readOnly: true });
      const bars = daily
        .prepare('SELECT * FROM bars WHERE code=? AND date<=? AND volume>0 AND adj_factor>0 ORDER BY date DESC LIMIT 120')
        .all(code, day)
        .reverse() as unknown as Bar[];
      const scale = Number(daily.prepare('SELECT adj_factor FROM bars WHERE code=? ORDER BY date DESC LIMIT 1').get(code)?.adj_factor) || 1;
      const candles = bars.map((b) => {
        const adj = (price: number) => b.adj_factor === scale ? price : Math.round(price * b.adj_factor / scale * 1000) / 1000;
        return { date: b.date, open: adj(b.open), close: adj(b.close), high: adj(b.high), low: adj(b.low) };
      });
      const snapshotClose = stock.first?.close ?? stock.main?.close;
      const chartClose = snapshotClose == null ? candles.find(c => c.date === round.F)?.close : candles.find(c => c.date === day)?.close;
      const engineClose = snapshotClose ?? round.C_F;
      const comparableLevels = chartClose != null && typeof engineClose === 'number' && Math.abs(chartClose - engineClose) < 0.0005;
      return { round, events, candles, comparableLevels };
    } finally {
      daily?.close();
      engine.close();
    }
  }
  history(day: string, limit: number, benchmark = new Map<string, number>()) {
    const days = this.dates()
      .filter((d) => d <= day)
      .slice(0, limit);
    const daily = existsSync(this.daily) ? new DatabaseSync(this.daily, { readOnly: true }) : undefined;
    try {
      const current = this.read(day);
      const query = daily?.prepare(
        'SELECT c.date,b.open,b.low,b.high,b.adj_factor,b.close*b.adj_factor AS price FROM calendar c LEFT JOIN bars b ON b.date=c.date AND b.code=? AND b.volume>0 WHERE c.date>=? AND c.date<=? ORDER BY c.date LIMIT 21',
      );
      return days.flatMap((date) => {
        const board = this.read(date);
        if (!board) return [];
        return board.picks.map((code) => {
          const s = board.stocks.find((x) => x.code === code)!;
          const observations = query?.all(code, date, day) ?? [];
          const prices = observations.map((r) => Number(r.price));
          const next = observations[1];
          const nextOpen =
            next?.open &&
            (next.low !== next.high || Number(next.open) * Number(next.adj_factor) <= Number(prices[0]))
              ? Number(next.open)
              : null;
          const fifth = observations[5];
          const indexStart = benchmark.get(date),
            indexEnd = benchmark.get(String(fifth?.date));
          const latest = current?.stocks.find((x) => x.code === code && x.round === s.round);
          const state = !current
            ? '待核实'
            : latest?.main
              ? '主升浪中'
              : latest?.first
                ? latest.first.status
                : '已离池或暂无快照';
          const returns = [1, 5, 10, 20].map((n) =>
            prices[n] && prices[0] ? prices[n] / prices[0] - 1 : null,
          );
          let peak = 0,
            drawdown: number | null = null;
          for (const p of prices)
            if (p) {
              peak = Math.max(peak, p);
              drawdown = Math.max(drawdown ?? 0, 1 - p / peak);
            }
          const excess =
            returns[1] != null && indexStart && indexEnd ? returns[1] - (indexEnd / indexStart - 1) : null;
          return {
            date,
            code,
            name: s.name,
            category: s.category,
            price: s.price,
            nextOpen,
            returns,
            excess,
            state,
            drawdown: prices.slice(1).some(Boolean) ? drawdown : null,
          };
        });
      });
    } finally {
      daily?.close();
    }
  }
}
