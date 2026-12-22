// Inspect archived inputs for each candidate without opening or changing any account.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {readStrategyEvidence, readEarningsOpeningEvidence} from '../apps/server/dist/strategies/strategy-evidence.js';
import {readOpeningEvidence} from '../apps/server/dist/strategies/opening-evidence.js';
import {originalOpeningSource} from '../apps/server/dist/strategies/fund-execution.js';

import {candidates} from '../apps/server/dist/strategies/fund.js';

const [round, data, daily, cutoff, through, earningsAccount] = process.argv.slice(2);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
const date = /^\d{4}-\d{2}-\d{2}$/;
if (!round || !data || !daily || !date.test(cutoff) || !date.test(through) || cutoff >= through) {
  throw Error('用法：研究目录 数据目录 日线数据库 训练截止日 检查截止日');
}
const dates = read(process.env.CHIVES_TRADING_CALENDAR||new URL('../config/trade_calendar.json', import.meta.url));
const catalog = read(new URL('../config/fund-strategies.json', import.meta.url));
const opening = new Map();
const archive = join(data, 'fund-strategy-evidence');
let earningsDays = new Map();
if (earningsAccount) {
  const {state, hash} = read(earningsAccount);
  if (sha(JSON.stringify(state)) !== hash || state.version !== 'earnings-v1/model-v2')
    throw Error('超预期账本摘要或版本不符');
  earningsDays = new Map([...state.days, ...(state.live ? [state.live] : [])].map(row => [row.date, row]));
}
function priorValuation(day, checkedAt, codes) {
  const source = ['ma', 'spring'].flatMap(key => {
    try {
      const e = readStrategyEvidence(archive, key, day, daily);
      return e && Date.parse(e.capturedAt) <= Date.parse(checkedAt) ? [e] : [];
    } catch {
      return [];
    }
  });
  if (!source.length || new Set(source.map(e => e.valuationHash)).size !== 1) return null;
  const [{valuation, valuationHash, capturedAt}] = source;
  const selected = new Set(codes);
  return {valuationHash, valuationCapturedAt: capturedAt,
    valuation: Object.fromEntries(valuation.filter(row => selected.has(row.code))
      .map(row => [row.code, [row.close, row.adj_factor]]))};
}
const funds = catalog.map(spec => {
  const bytes = readFileSync(join(round, spec.id + '.result'));
  const snapshot = read(join(round, spec.id + '.snapshot'));
  const {variant} = JSON.parse(bytes);
  const sessions = dates.filter(day => day > cutoff && day <= through).map(day => {
    const row = {day};
    try {
      if (!opening.has(day)) {
        const frames = (readOpeningEvidence(join(data, 'fund-opening-evidence'), day) ?? [])
          .filter(frame => frame.source === originalOpeningSource);
        opening.set(day, {frames: frames.length, symbols: new Set(frames.flatMap(frame => frame.quotes.map(q => q.code))).size,
          hash: frames.length ? sha(JSON.stringify(frames)) : null});
      }
      row.opening = opening.get(day);
    } catch (err) {
      row.openingError = err.message;
    }
    const readBoard = key => readStrategyEvidence(archive, key, day, daily);
    try {
      const board = readBoard(spec.id);
      if (board) {
        const {status, expected, valid} = board.board.coverage;
        const watch = spec.id === 'zhushenglang' ? candidates(board.board, []) :
          board.board.stocks.filter(stock => stock.events.includes('可买入'));
        const signalCodes = [...new Set(watch.map(stock => stock.code))];
        const selected = new Set(signalCodes);
        const valuation = Object.fromEntries(board.valuation
          .filter(item => selected.has(item.code))
          .map(item => [item.code, [item.close, item.adj_factor]]));
        row.close = {valuation, hash: board.hash, capturedAt: board.capturedAt, status, expected, valid,
          signalCodes};
        row.hasCloseCoverage = status === 'complete' && expected > 0 && valid <= expected && valid / expected >= 0.95;
      } else row.hasCloseCoverage = false;
    } catch (err) {
      row.closeError = err.message;
    }
    if (spec.id === 'earnings') {
      try {
        const reference = dates[dates.indexOf(day) - 1];
        const after = earningsDays.get(reference)?.openingEvidence?.consideredThrough;
        const evidence = readEarningsOpeningEvidence(archive, reference, day,
          new Date(day + 'T09:29:54.999+08:00'), after);
        const ledgerHash = earningsDays.get(day)?.openingEvidence?.boardHash;
        const ledgerCheckedAt = earningsDays.get(day)?.openingEvidence?.checkedAt;
        const historical = ledgerCheckedAt && readEarningsOpeningEvidence(archive, reference, day,
          new Date(ledgerCheckedAt), after);
        if (historical && historical.boardHash === ledgerHash) {
          const signalCodes = [...new Set(historical.board.stocks.filter(stock => stock.events.includes('可买入'))
            .map(stock => stock.code))];
          const priced = priorValuation(reference, ledgerCheckedAt, signalCodes);
          row.ledgerOpeningBoard = {reference, hash: historical.hash, capturedAt: historical.capturedAt,
            signalCodes, ...(priced ?? {valuationPending: true})};
        }
        row.openingAfter = after ?? null;
        row.ledgerOpeningCheck = ledgerCheckedAt ? {checkedAt: ledgerCheckedAt,
          archiveHash: historical?.hash ?? null, boardMatches: !!historical && historical.boardHash === ledgerHash} : null;
        row.openingStrategy = evidence ? {hash: evidence.hash, capturedAt: evidence.capturedAt,
          ledgerBoardMatches: ledgerHash ? ledgerHash === evidence.boardHash : null,
          signalCodes: evidence.board.stocks.filter(stock => stock.events.includes('可买入'))
            .map(stock => stock.code)} : null;
      } catch (err) {
        row.openingStrategyError = err.message;
      }
    }
    return row;
  });
  return {strategy: spec.id, version: snapshot.version, candidate: variant, researchHash: sha(bytes), sessions};
});
console.log(JSON.stringify({cutoff, through, funds}, null, 2));
