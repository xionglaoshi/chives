import {StockQuoteLink} from './StockQuoteLink';
import { useEffect, useState } from 'react';
import type { WaveStock, WaveDay, WaveDiagnosis } from '@chives/server/protocol';
import { desk } from './deskApi';
import './market-board.css';
import './surge.css';

export type WaveBoardPayload = {
  board: WaveDay | { date: string; status: string; coverage?: WaveDay['coverage'] };
  dates: string[];
  latest: string;
  comment: string | null;
  publicationNotice?: string;
  orderSignals?: {buy: string[];exit: string[]};
};
type Candle = { date: string; open: number; close: number; high: number; low: number };
type Detail = {
  round: { F: string; G: number; L_F: number };
  events: { date: string; event: string }[];
  candles: Candle[];
  comparableLevels: boolean;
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
const pct = (n?: number | null) => (n == null ? '—' : (n * 100).toFixed(2) + '%');
const price = (n?: number | null) => (n == null ? '—' : n.toFixed(2));
const risk = (s: WaveStock) => s.events.some((e) => /跌破|移出|破位|收复|修复/.test(e));
const start = (s: WaveStock) => s.events.some((e) => /^(启动|二板|优先级[一二]确定)$/.test(e));
export const wavePhase = (s: WaveStock) =>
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

function DiagnosisChecks({ checks }: { checks: WaveDiagnosis['checks'] }) {
  return (
    <dl>
      {checks.map(({label, actual, rule, passed}) => (
        <div key={label}>
          <dt>{label}{passed !== null && <small>{passed ? '满足' : '未满足'}</small>}</dt>
          <dd>{actual ?? '—'}<small>{rule}</small></dd>
        </div>
      ))}
    </dl>
  );
}

export function WaveDiagnosisView({ report }: { report: WaveDiagnosis | null | undefined }) {
  if (report === undefined) return <p role="status">正在读取逐股诊断…</p>;
  if (report === null) return <p role="status">暂无可用的证券诊断，请核对代码和交易日。</p>;
  return (
    <section className="wave-diagnosis" aria-label="逐股条件诊断">
      <h3>逐股条件诊断</h3>
      <p>{report.stage}{report.orderSignal ? ' · ' + report.orderSignal : ''}</p>
      {!report.verified && <p>当日引擎快照待核实，日线条件仅供核对。</p>}
      {!!report.signals.length && <p>当日策略事件 · {report.signals.join('、')}</p>}
      {!!report.checks.length && <DiagnosisChecks checks={report.checks} />}
      <details open={!report.checks.length}>
        <summary>新首板条件</summary>
        <DiagnosisChecks checks={report.formation} />
      </details>
      {!!report.recentEvents.length && (
        <details>
          <summary>近期策略事件</summary>
          <ul>{report.recentEvents.map(({date, event}, i) => <li key={i}>{date} · {event}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

function Candles({ detail, stock }: { detail: Detail; stock: WaveStock }) {
  const all = detail.candles;
  const [focus, setFocus] = useState<number>();
  const [zoom, setZoom] = useState(60);
  const rows = all.slice(-zoom);
  if (!rows.length) return <p>暂无日线</p>;
  const lines = (detail.comparableLevels ? [detail.round.G, detail.round.L_F, stock.first?.hb, stock.first?.p_star] : []).filter(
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
      {!detail.comparableLevels && <p>当前日线与历史策略价位的复权基准无法核对，图中仅显示日线。</p>}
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
      <small>金 MA5&#x3000;蓝 MA10&#x3000;紫 MA20&#x3000;● 策略事件&#x3000;虚线为关键价位</small>
      <p>
        {active.date}&#x3000;开 {price(active.open)}&#x3000;高 {price(active.high)}&#x3000;低 {price(active.low)}&#x3000;收{' '}
        {price(active.close)}&#x3000;
        {detail.events
          .filter((e) => e.date === active.date)
          .map((e) => e.event)
          .join('、')}
      </p>
      <p>
        首板 {detail.round.F}&#x3000;黄金坑 {price(detail.round.G)}&#x3000;首板低点 {price(detail.round.L_F)}
      </p>
      {all.length>=10&&<p>10日线 {price(all.slice(-10).reduce((sum,b)=>sum+b.close,0)/10)}&#x3000;收盘偏离 {pct(all.at(-1)!.close*10/all.slice(-10).reduce((sum,b)=>sum+b.close,0)-1)}</p>}
    <ol>
        {detail.events.map((e, i) => (
          <li key={i}>
            {e.date}&#x3000;{e.event}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function WaveReview({ day, go }: { day: string; go: (d: string) => void }) {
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
          相对中证全指全收益的5日平均超额 {pct(excess.reduce((a, b) => a + b, 0) / excess.length)}（{excess.length}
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
                  <td><StockQuoteLink name={r.name} code={r.code}/></td>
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


export function waveStageRows(payload:WaveBoardPayload) {
  const board=payload.board;
  const stocks='stocks' in board?board.stocks:[];
  const byCode=new Map(stocks.map(stock=>[stock.code,stock]));
  const lookup=(codes:readonly string[]|undefined)=>codes?.flatMap(code=>byCode.get(code)??[])??[];
  return {
    watch:lookup('picks' in board?board.picks:[]),
    tracking:stocks.filter(stock=>stock.first&&!stock.first.t_star),
    qualified:stocks.filter(stock=>start(stock)||stock.first?.t_star).sort((a,b)=>Number(start(b))-Number(start(a))),
    holding:stocks.filter(stock=>stock.main).sort((a,b)=>a.main!.rank-b.main!.rank),
    risk:stocks.filter(risk),
    planned:lookup(payload.orderSignals?.buy),
    exited:lookup(payload.orderSignals?.exit),
  };
}

export const waveFilters:Record<string,(s:WaveStock)=>boolean>={
  '距突破≤3%':stock=>stock.gap!=null&&stock.gap<=.03,
  均线曾收拢:stock=>stock.first?.ma_score===100,
  今日缩量:stock=>stock.volumeRatio!=null&&stock.volumeRatio<1,
  支撑正常:stock=>stock.first?.s1_status==='normal'&&stock.first.s2_status==='normal',
  '整理20～30日':stock=>!!stock.first&&stock.first.k>=20&&stock.first.k<=30,
  今日新增:start,
};

export function WaveStockDetail({stock,day}:{stock:WaveStock;day:string}){
  const [detail,setDetail]=useState<Detail|null>();
  useEffect(()=>{
    let active=true;
    void desk<Detail|null>('surge?'+new URLSearchParams({date:day,code:stock.code})).then(value=>{
      if(active)setDetail(value);
    }).catch(()=>{if(active)setDetail(null);});
    return ()=>{active=false;};
  },[day,stock.code]);
  return <>
    <p>{plan(stock)}</p>
    {stock.first&&<p>首板观察第 {stock.first.k} 日 · 突破线 {price(stock.first.hb)} · 标记价 {price(stock.first.p_star)}</p>}
    {stock.main&&<p>{stock.main.entry_date} 入池 · 基准价 {price(stock.main.basis)} · 最高涨幅 {pct(stock.main.gain)} · 回撤 {pct(stock.main.drawdown)}</p>}
    {detail===undefined?<p role="status">正在读取日线…</p>:detail?<Candles detail={detail} stock={stock}/>:<p>本地暂无对应轮次的日线记录。</p>}
  </>;
}
