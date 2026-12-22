// Test next-session execution evidence for independently sized buy signals.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {openingSnapshots, readOpeningEvidence} from '../apps/server/dist/strategies/opening-evidence.js';
import {lot, matchOpening, originalOpeningSource, verifiedBook} from '../apps/server/dist/strategies/fund-execution.js';

const [comparisons, data, through] = process.argv.slice(2);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
if (!comparisons || !data || !/^\d{4}-\d{2}-\d{2}$/.test(through))
  throw Error('用法：信号对照 数据目录 核对截止日');
const dates = read(process.env.CHIVES_TRADING_CALENDAR||new URL('../config/trade_calendar.json', import.meta.url));
const report = read(comparisons);
const openings = new Map();
const budget = 100000;

function checkOpening(day) {
  if (!openings.has(day)) {
    const frames = (readOpeningEvidence(join(data, 'fund-opening-evidence'), day) ?? [])
      .filter(frame => frame.source === originalOpeningSource);
    const first = new Map(), quoted = new Set();
    for (const frame of openingSnapshots(day, frames)) {
      for (const quote of frame.quotes) {
        quoted.add(quote.code);
        if (!first.has(quote.code) && verifiedBook(quote))
          first.set(quote.code, {at: frame.at.toISOString(), quote});
      }
    }
    const hash = frames.length ? createHash('sha256').update(JSON.stringify(frames)).digest('hex') : null;
    openings.set(day, {first, quoted, hash});
  }
  return openings.get(day);
}

for (const fund of report.funds) {
  for (const row of fund.sessions) {
    if (!row.comparison || typeof row.comparison !== 'object') continue;
    const index = dates.indexOf(row.day);
    const preOpen = fund.strategy === 'earnings';
    if (preOpen && (row.ledgerOpeningCheck?.boardMatches !== true
      || row.indicatorDay !== dates[index - 1])) throw Error('盘前信号来源或参考日不符');
    const nextDay = preOpen ? row.day : index < 0 ? undefined : dates[index + 1];
    if (!nextDay || nextDay > through) {
      row.execution = {status: 'awaiting_next_session', nextDay};
      continue;
    }
    const {first, quoted, hash} = checkOpening(nextDay);
    const orders = [];
    for (const code of [...row.comparison.kept, ...row.comparison.removed]) {
      const book = first.get(code), rules = lot(code);
      orders.push({code, inCandidate: row.comparison.kept.includes(code),
        ...(book && rules ?
          {at: book.at, result: matchOpening(book.quote, rules, false, 0, budget)} :
          {result: {failure: quoted.has(code) ? '缺有效盘口或申报规则' : '无该股票开盘报价'}})});
    }
    row.execution = {status: hash ? 'checked' : 'missing_archive', nextDay, hash, orders};
  }
}
console.log(JSON.stringify({...report, executionThrough: through, independentOrderBudget: budget}, null, 2));
