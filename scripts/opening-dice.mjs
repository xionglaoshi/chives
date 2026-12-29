// Bridge the legacy single-signal study to the same archived book and dice
// as the fund ledger. No network or account access. A quote is selected once.
import {fileURLToPath} from 'node:url';
import {researchBooks} from '../apps/server/dist/strategies/research-books.js';
import {lot,matchOpening} from '../apps/server/dist/strategies/fund-execution.js';
import {paperPath} from '../apps/server/dist/strategies/liquidity-dice.js';
const load=researchBooks(fileURLToPath(new URL('../runtime/research-factors/hf-books/',import.meta.url)));
let payload='';
for await(const chunk of process.stdin)payload+=chunk;
const requests=JSON.parse(payload),results=[];
for(const [date,pairs] of Object.entries(requests)){
  const codes=new Set(pairs.map(([code])=>code)),first=new Map();
  for(const frame of load(date,codes)){
    for(const tick of frame.quotes)if(!first.has(tick.code))first.set(tick.code,{tick,source:frame.source});
  }
  for(const [code,side] of pairs){
    const raw=first.get(code),rules=lot(code);
    if(!rules||!raw)continue;
    const q=raw.tick,sell=side==='sell';
    const shares=Math.max(rules.min,Math.floor(100000/q.price/rules.step)*rules.step);
    const matched=matchOpening(q,rules,sell,shares,100000,shares,undefined,paperPath);
    const receipt='fill' in matched?matched.fill.draw:matched.draw;
    results.push({date,code,side,source:raw.source,receipt,price:'fill' in matched?matched.fill.averagePrice:null,
      reason:'failure' in matched?matched.failure:null,shares:'fill' in matched?matched.fill.shares:0});
  }
}
process.stdout.write(JSON.stringify(results));
