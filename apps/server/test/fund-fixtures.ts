import type { OrderBook } from '../src/strategies/fund-execution.js';

export const fixtureBook=(price:number,shares=3_000_000):OrderBook=>({
  bids:[{price,shares}],asks:[{price,shares}]});
