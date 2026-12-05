import {BoardIcon} from './BoardIcon';
import { useEffect, useState } from 'react';
import type { WaveStock, WaveDay } from '@chives/server/protocol';
import { askAiPrompts, fillAskPrompt } from '../utils/askAiPrompts';
import { desk } from './deskApi';
import './market-board.css';
import './surge.css';

type Subscription = { daily: boolean; watchlist: boolean };
type Payload = {
  subscriptions?: Subscription;
  board: WaveDay | { date: string; status: string; coverage?: WaveDay['coverage'] };
  dates: string[];
  latest: string;
  comment: string | null;
  publicationNotice?: string;
};
type Open = (target: { botId: string; draft: string; askFile?: File }) => void;
type Candle = { date: string; open: number; close: number; high: number; low: number };
type Detail = {
  round: { F: string; G: number; L_F: number };
  events: { date: string; event: string }[];
  candles: Candle[];
};
type RecordRow = {
  date: string;
  code: string;
  name: string;
  category: string;
  price: number;
  nextOpen: number | null;
  excess: number | null;
  state: string;
  returns: (number | null)[];
  drawdown: number | null;
};
const tabs = ['今日关注', '蓄势待发', '突破启动', '主升浪中', '风险变化', '推荐回顾'];
const pct = (n?: number | null) => (n == null ? '—' : (n * 100).toFixed(2) + '%');
const price = (n?: number | null) => (n == null ? '—' : n.toFixed(2));
const risk = (s: WaveStock) => s.events.some((e) => /跌破|移出|破位|收复|修复/.test(e));
const start = (s: WaveStock) => s.events.some((e) => /^(启动|二板|优先级[一二]确定)$/.test(e));
const phase = (s: WaveStock) =>
  s.first?.t_star ? s.first.status : s.main ? '主升浪中' : s.first ? '首板整理' : '已移出';
function plan(s: WaveStock) {
  if (s.main?.ma10_obs_left)
    return '观察剩余 ' + s.main.ma10_obs_left + ' 个交易日能否收盘站回10日线，逾期移出。';
  if (s.main)
    return (
      (s.first?.status === '确认中' ? '观察突破后能否站稳标记价。' : '') +
      '跟踪10日线，前两次跌破后3个交易日未修复或第三次跌破即移出。'
    );
  if (s.first) return '观察收盘能否越过突破线。支撑最终破位或45个交易日未启动则移出。';
  return '本轮已结束，等待新的首板信号。';
}

function Candles({ detail, stock }: { detail: Detail; stock: WaveStock }) {
  const all = detail.candles;
  const [focus, setFocus] = useState<number>();
  const [zoom, setZoom] = useState(60);
  const rows = all.slice(-zoom);
  if (!rows.length) return <p>暂无日线</p>;
  const lines = [detail.round.G, detail.round.L_F, stock.first?.hb, stock.first?.p_star].filter(
    (x): x is number => x != null,
  );
  const min = Math.min(...rows.map((c) => c.low), ...lines),
    max = Math.max(...rows.map((c) => c.high), ...lines);
  const y = (n: number) => 145 - ((n - min) / Math.max(0.01, max - min)) * 122;
  const step = 600 / rows.length,
    x = (i: number) => (i + 0.5) * step;
  const active = rows[focus ?? -1] ?? rows.at(-1)!;
  return (
    <div className="wave-chart">
      <div className="mb-stat">
        <strong>前复权日线</strong>
        <div>
          {[30, 60, 120].map((n) => (
            <button
              key={n}
              aria-pressed={zoom === n}
              onClick={() => {
                setZoom(n);
                setFocus(undefined);
              }}
            >
              {n}日
            </button>
          ))}
        </div>
      </div>
      <svg
        viewBox="0 0 600 162"
        role="img"
        aria-label="前复权蜡烛图及均线"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setFocus(Math.floor(((e.clientX - box.left) * rows.length) / box.width));
        }}
      >
        {lines.map((p, i) => (
          <line
            key={i}
            x1="0"
            x2="600"
            y1={y(p)}
            y2={y(p)}
            stroke="currentColor"
            opacity=".27"
            strokeDasharray="4 3"
          />
        ))}
        {rows.map((b, i) => {
          const color = b.close >= b.open ? 'var(--mb-up)' : 'var(--mb-down)';
          const marked = detail.events.some((e) => e.date === b.date);
          return (
            <g key={b.date}>
              <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={color} />
              <rect
                x={x(i) - step * 0.33}
                width={step * 0.66}
                y={y(Math.max(b.open, b.close))}
                height={Math.max(1, Math.abs(y(b.close) - y(b.open)))}
                fill={color}
              />
              {marked && <circle cx={x(i)} cy={y(b.high) - 6} r="2.6" fill="currentColor" />}
            </g>
          );
        })}
        {[5, 10, 20].map((n, j) => (
          <polyline
            key={n}
            fill="none"
            stroke={['#c59537', '#538ad3', '#a175bf'][j]}
            strokeWidth="1.3"
            points={rows
              .map((_, i) => {
                const end = all.length - rows.length + i + 1;
                return end < n
                  ? ''
                  : x(i) + ',' + y(all.slice(end - n, end).reduce((sum, b) => sum + b.close, 0) / n);
              })
              .join(' ')}
          />
        ))}
      </svg>
      <small>金 MA5　蓝 MA10　紫 MA20　● 策略事件　虚线为关键价位</small>
      <p>
        {active.date}　开 {price(active.open)}　高 {price(active.high)}　低 {price(active.low)}　收{' '}
        {price(active.close)}　
        {detail.events
          .filter((e) => e.date === active.date)
          .map((e) => e.event)
          .join('、')}
      </p>
      <p>
        首板 {detail.round.F}　黄金坑 {price(detail.round.G)}　首板低点 {price(detail.round.L_F)}
      </p>
      {all.length>=10&&<p>10日线 {price(all.slice(-10).reduce((sum,b)=>sum+b.close,0)/10)}　收盘偏离 {pct(all.at(-1)!.close*10/all.slice(-10).reduce((sum,b)=>sum+b.close,0)-1)}</p>}
    <ol>
        {detail.events.map((e, i) => (
          <li key={i}>
            {e.date}　{e.event}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Review({ day, go }: { day: string; go: (d: string) => void }) {
  const [span, setSpan] = useState(30);
  const [rows, setRows] = useState<RecordRow[] | null>(null);
  const [error, setError] = useState(false);
  const [category, setCategory] = useState('');
  useEffect(() => {
    let live = true;
    setRows(null);
    setError(false);
    void desk<RecordRow[]>('surge?date=' + day + '&history=' + span)
      .then((r) => {
        if (live) setRows(r);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [day, span]);
  const chosen = rows?.filter((r) => !category || r.category === category) ?? [];
  const values = chosen
    .map((r) => r.returns[1])
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);
  const n = values.length;
  const excess = chosen.map((r) => r.excess).filter((v): v is number => v != null);
  return (
    <section className="mb-panel">
      <header>
        <h2>推荐回顾</h2>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="推荐类型">
          <option value="">全部类型</option>
          {['蓄势关注', '启动关注', '趋势关注'].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <div>
          {[30, 90, 180].map((d) => (
            <button key={d} aria-pressed={d === span} onClick={() => setSpan(d)}>
              近{d}期
            </button>
          ))}
        </div>
      </header>
      <p>
        共 {chosen.length} 条推荐，满5日且有行情 {n} 条。
        {n > 0 && (
          <>
            上涨占比 {pct(values.filter((x) => x > 0).length / n)}，平均{' '}
            {pct(values.reduce((a, b) => a + b, 0) / n)}，中位数{' '}
            {pct((values[Math.floor(n / 2)]! + values[Math.floor((n - 1) / 2)]!) / 2)}。
          </>
        )}
      </p>
      {excess.length > 0 && (
        <p>
          相对沪深300的5日平均超额 {pct(excess.reduce((a, b) => a + b, 0) / excess.length)}（{excess.length}
          条）。
        </p>
      )}
      <small>
        次日开盘仅作参考，停牌或一字上涨时留空。按推荐日收盘至第 N
        个交易日复权收盘计算。最大回撤取随后最多20日的收盘路径。未到期或缺行情显示 —。
      </small>
      {error ? (
        <p>回顾读取失败</p>
      ) : !rows ? (
        <p>正在读取存档…</p>
      ) : !chosen.length ? (
        <p>暂无符合条件的推荐存档</p>
      ) : (
        <div className="wave-table">
          <table>
            <thead>
              <tr>
                {[
                  '推荐日',
                  '股票',
                  '类型',
                  '收盘',
                  '次日开盘',
                  '次日',
                  '5日',
                  '10日',
                  '20日',
                  '最大回撤',
                  '5日超额',
                  '所选日状态',
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {chosen.map((r) => (
                <tr key={r.date + r.code}>
                  <td>
                    <button onClick={() => go(r.date)}>{r.date}</button>
                  </td>
                  <td>
                    {r.name}
                    <small>{r.code}</small>
                  </td>
                  <td>{r.category}</td>
                  <td>{price(r.price)}</td>
                  <td>{price(r.nextOpen)}</td>
                  {r.returns.map((v, i) => (
                    <td key={i}>{pct(v)}</td>
                  ))}
                  <td>{pct(r.drawdown)}</td>
                  <td>{pct(r.excess)}</td>
                  <td>{r.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Surge({ open }: { open: Open }) {
  const [data, setData] = useState<Payload>();
  const [date, setDate] = useState('');
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState(0);
  const [code, setCode] = useState('');
  const [detail, setDetail] = useState<Detail | null>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState('');
  const [followed, setFollowed] = useState<string[]>([]);
  const [held, setHeld] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    void desk<{ code: string }[]>('watchlist')
      .then((rows) => {
        if (alive) setFollowed(rows.map((r) => r.code));
      })
      .catch(() => {});
    void desk<{ positions: { code: string }[] }>('holdings')
      .then((r) => {
        if (alive) setHeld(r.positions.map((s) => s.code));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void desk<Payload>('surge' + (date ? '?date=' + date : ''))
        .then((r) => {
          if (live) {
            setData(r);
            setNotice('');
          }
        })
        .catch(() => {
          if (live) {
            setData(undefined);
            setNotice('暂时无法取得策略数据');
          }
        });
    refresh();
    const timer = window.setInterval(refresh, 60000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [date, revision]);
  const day = data?.board.date;
  useEffect(() => {
    let live = true;
    setDetail(undefined);
    if (code && day)
      void desk<Detail | null>('surge?date=' + day + '&code=' + encodeURIComponent(code))
        .then((r) => {
          if (live) setDetail(r);
        })
        .catch(() => {
          if (live) setDetail(null);
        });
    return () => {
      live = false;
    };
  }, [code, day]);
  function switchTab(i: number) {
    setTab(i);
    setCode('');
    setFilter('');
    setSearch('');
  }
  function go(d: string) {
    setData(undefined);
    setDate(d === data?.latest ? '' : d);
    switchTab(0);
    setRevision((v) => v + 1);
  }
  const board = data && 'stocks' in data.board ? data.board : undefined;
  const stocks = board?.stocks ?? [];
  const selected = stocks.find((s) => s.code === code);
  const picks = board?.picks.flatMap((c) => stocks.filter((s) => s.code === c)) ?? [];
  const mine = (s: WaveStock) => (held.includes(s.code) ? '持仓' : followed.includes(s.code) ? '自选' : '');
  const groups = [
    picks,
    stocks.filter((s) => s.first && !s.first.t_star),
    stocks.filter((s) => start(s) || s.first?.t_star).sort((a, b) => Number(start(b)) - Number(start(a))),
    stocks.filter((s) => s.main).sort((a, b) => a.main!.rank - b.main!.rank),
    stocks.filter(risk).sort((a, b) => Number(!!mine(b)) - Number(!!mine(a))),
  ];
  const filters: Record<string, (s: WaveStock) => boolean> = {
    持仓与自选: (s) => !!mine(s),
    '距突破≤3%': (s) => s.gap != null && s.gap <= 0.03,
    均线曾收拢: (s) => s.first?.ma_score === 100,
    今日缩量: (s) => s.volumeRatio != null && s.volumeRatio < 1,
    支撑正常: (s) => s.first?.s1_status === 'normal' && s.first.s2_status === 'normal',
    '整理20～30日': (s) => !!s.first && s.first.k >= 20 && s.first.k <= 30,
    今日新增: start,
  };
  const rows = (groups[tab] ?? []).filter(
    (s) => (!filter || filters[filter]?.(s)) && (s.name + s.code).includes(search.trim().toUpperCase()),
  );
  function ask(list: WaveStock[]) {
    const draft = fillAskPrompt(askAiPrompts['主升浪'], { 交易日: day!, 数量: list.length });
    open({
      botId: 'ceo',
      draft,
      askFile: new File(
        [JSON.stringify({ date: day, version: board?.version, stocks: list }, null, 2)],
        '主升浪-' + day + '.json',
        { type: 'application/json' },
      ),
    });
  }
  async function subscribe(key: keyof Subscription) {
    if (!data?.subscriptions) return;
    const next = { ...data.subscriptions, [key]: !data.subscriptions[key] };
    try {
      const subscriptions = await desk<Subscription>('surge-subscriptions', 'PUT', next);
      setData((current) => (current ? { ...current, subscriptions } : current));
      setNotice('提醒偏好已保存');
    } catch {
      setNotice('未能保存提醒偏好');
    }
  }
  async function add(s: WaveStock) {
    try {
      await desk('watchlist', 'POST', { action: 'add', code: s.code });
      setFollowed((items) => [...items, s.code]);
      setNotice(s.name + '已加入自选股');
    } catch (e) {
      setNotice(String(e));
    }
  }
  return (
    <article className="market-board wave">
      <header className="mb-title">
        <div>
          <h1 style={{display:'flex',alignItems:'center',gap:8,margin:0}}><BoardIcon board="surge" size={28} />主升浪</h1>
        </div>
        <div className="wave-actions">
          {data && (
            <select aria-label="交易日" value={date} onChange={(e) => go(e.target.value)}>
              <option value="">{data.latest} · 最新收盘</option>
              {data.dates
                .filter((d) => d !== data.latest)
                .map((d) => (
                  <option key={d}>{d}</option>
                ))}
            </select>
          )}
          <button onClick={() => setRevision((v) => v + 1)}>刷新</button>
          {!!picks.length && (
            <button className="wave-primary" onClick={() => ask(picks)}>
              问AI
            </button>
          )}
        </div>
      </header>
      {notice && <p role="status">{notice}</p>}
      {data?.publicationNotice && <p role="status">{data.publicationNotice}</p>}
      {!data && !notice && <p>正在读取主升浪…</p>}
      {data && (
        <div className="wave-meta">
          {day}　{board ? (date ? '历史精选' : '已计算') : 'status' in data.board ? data.board.status : ''}　
          {data.board.coverage && (
            <>
              {' '}
              · 日线覆盖 {data.board.coverage.valid.toLocaleString()} /{' '}
              {data.board.coverage.expected.toLocaleString()}
            </>
          )}
          {board && (
            <>
               {' · '}精选 {board.version} ·{' '}
              {new Date(board.generated).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} 生成
            </>
          )}
        </div>
      )}
      {data?.subscriptions && (
        <div className="wave-actions wave-options">
          <span>投研总监提醒</span>
          <label>
            <input
              type="checkbox"
              checked={data.subscriptions.daily}
              onChange={() => void subscribe('daily')}
            />{' '}
            每日精选提醒
          </label>
          <label>
            <input
              type="checkbox"
              checked={data.subscriptions.watchlist}
              onChange={() => void subscribe('watchlist')}
            />{' '}
            自选股变化提醒
          </label>
        </div>
      )}
      {data && !board && (
        <section className="mb-panel">
          <h2>本期精选尚未发布</h2>
          <p>日线覆盖达到95%并通过历史校验后生成。</p>
          {data.dates[0] && data.dates[0] !== day && (
            <button onClick={() => go(data.dates[0]!)}>查看 {data.dates[0]} 存档 →</button>
          )}
        </section>
      )}
      {board && (
        <>
          <div className="wave-summary">
            {[1, 2, 3, 4].map((i) => (
              <button key={i} onClick={() => switchTab(i)}>
                <small>{i === 2 ? '当日启动或确认' : tabs[i]}</small>
                <strong>{i === 2 ? stocks.filter(start).length : groups[i]!.length}</strong>
              </button>
            ))}
          </div>
          <nav aria-label="主升浪分类">
            {tabs.map((name, i) => (
              <button key={name} aria-pressed={i === tab} onClick={() => switchTab(i)}>
                {name}
              </button>
            ))}
          </nav>
          {tab === 5 ? (
            <Review day={board.date} go={go} />
          ) : (
            <>
              <div className="wave-tools">
                <input
                  aria-label="股票代码或名称"
                  placeholder="股票代码或名称"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select aria-label="筛选条件" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">全部股票</option>
                  {Object.keys(filters)
                    .filter(
                      (k) =>
                        k === '持仓与自选' ||
                        (tab === 1 && k !== '今日新增') ||
                        (tab === 2 && k === '今日新增'),
                    )
                    .map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                </select>
                <small>{tab===0?'精选 ':''}{rows.length} 只</small>
              </div>
              <section className="wave-list">
                <div className="wave-labels">
                  <span>股票</span>
                  <span>收盘 / 涨跌</span>
                  <span>阶段及依据</span>
                  <span>池内评分</span>
                  <span>操作</span>
                </div>
                {!rows.length && <p>{filter || search ? '没有匹配的股票' : '本交易日没有符合条件的股票'}</p>}
                {rows.map((s) => (
                  <div className="wave-row" key={s.code}>
                    <button className="wave-stock" onClick={() => setCode(s.code)}>
                      <span>
                        <b>{s.name || s.code}</b> <small>{mine(s)}</small>
                        <small>{s.code}</small>
                        {tab === 0 && s.streak && s.streak > 1 && <small>连续 {s.streak} 日</small>}
                      </span>
                      <span>
                        {price(s.price)}
                        <small
                          className={(s.change ?? 0) > 0 ? 'mb-up' : (s.change ?? 0) < 0 ? 'mb-down' : ''}
                        >
                          {pct(s.change)}
                        </small>
                      </span>
                      <span>
                        <b>
                          {tab === 0
                            ? s.category
                            : tab === 4
                              ? s.events.join('、')
                              : tab === 3
                                ? '主升浪中'
                                : phase(s)}
                        </b>
                        <small>
                          {tab === 0
                            ? s.reason
                            : tab === 1
                              ? '整理 ' + s.first?.k + ' 日 · 距突破 ' + pct(s.gap)
                              : tab === 3
                                ? '最高涨幅 ' + pct(s.main?.gain) + ' · 回撤 ' + pct(s.main?.drawdown)
                                : s.events.join('、') || plan(s)}
                        </small>
                      </span>
                      <span>
                        {(tab === 1 || tab === 2 ? (s.first ?? s.main) : (s.main ?? s.first))?.score ?? '—'}
                        <small>
                          {(tab === 1 || tab === 2) && s.first ? '观察分' : s.main ? '趋势分' : '观察分'}
                        </small>
                      </span>
                    </button>
                    <button onClick={() => (followed.includes(s.code) ? setCode(s.code) : void add(s))}>
                      {followed.includes(s.code) ? '已自选' : '＋自选'}
                    </button>
                  </div>
                ))}
              </section>
            </>
          )}
          {selected && (
            <dialog
              className="wave-detail"
              ref={(el) => {
                if (el && !el.open) el.showModal();
              }}
              onCancel={() => setCode('')}
            >
              <header>
                <div>
                  <small>
                    {board.date} · {selected.code}
                  </small>
                  <h2>
                    {selected.name}　{phase(selected)}
                  </h2>
                </div>
                <button onClick={() => setCode('')}>关闭</button>
              </header>
              <p>{selected.events.join(' · ') || selected.reason || phase(selected)}</p>
              {selected.main && selected.first && <p>首板观察池第 {selected.first.rank} 名 · 主升浪池第 {selected.main.rank} 名</p>}
              {selected.main?.basis && selected.main.close && <p>相对基准价 {pct(selected.main.close/selected.main.basis-1)}　入池后最高收盘 {price(selected.main.hmax)}</p>}
              <p>{plan(selected)}</p>
              {selected.since && (
                <p>
                  本轮连续入选始于 {selected.since}，已连续 {selected.streak} 个交易日。
                </p>
              )}
              {selected.first && !selected.first.t_star && (
                <p>
                  距突破 {pct(selected.gap)}　剩余 {45 - selected.first.k} 个交易日　当日成交量为前5日均量的{' '}
                  {price(selected.volumeRatio)} 倍
                </p>
              )}
              <div className="wave-actions">
                <button className="wave-primary" onClick={() => ask([selected])}>
                  问AI
                </button>
                <button disabled={followed.includes(selected.code)} onClick={() => void add(selected)}>
                  {followed.includes(selected.code) ? '已自选' : '加入自选'}
                </button>
                <button
                  onClick={() =>
                    open({
                      botId: 'cio',
                      draft: '请结合' + day + '的主升浪信号，分析' + selected.name + selected.code + '的投资机会、风险与失效条件。',
                    })
                  }
                >
                  分析机会
                </button>
                <button
                  onClick={() =>
                    open({
                      botId: 'analyst',
                      draft:
                        '请研究' +
                        selected.name +
                        selected.code +
                        '的盈利、估值和主要风险。' +
                        day +
                        '主升浪观察依据为' +
                        (selected.reason || phase(selected)) +
                        '。',
                    })
                  }
                >
                  深度研究
                </button>
              </div>
              {selected.first && (
                <p>
                  首板观察第 {selected.first.k} 日　突破线 {price(selected.first.hb)}　标记价{' '}
                  {price(selected.first.p_star)}　启动量比 {price(selected.first.vr)}
                  <br />
                  观察分 {selected.first.score} · 支撑 {selected.first.support_score} / 均线{' '}
                  {selected.first.ma_score} / 时效 {price(selected.first.time_score)} / 量能{' '}
                  {selected.first.volume_score}
                </p>
              )}
              {selected.main && (
                <p>
                  {selected.main.entry_date} 入池　基准价 {price(selected.main.basis)}　最高涨幅{' '}
                  {pct(selected.main.gain)}　回撤 {pct(selected.main.drawdown)}
                  <br />
                  趋势分 {selected.main.score} · 基础 {selected.main.base_score} 分，回撤扣{' '}
                  {selected.main.deduction} 分，已跌破10日线 {selected.main.ma10_count} 次
                </p>
              )}
              {detail === undefined ? (
                <p>读取日线中…</p>
              ) : detail ? (
                <Candles detail={detail} stock={selected} />
              ) : (
                <p>本地暂无对应轮次的日线记录</p>
              )}
            </dialog>
          )}
        </>
      )}
    </article>
  );
}
