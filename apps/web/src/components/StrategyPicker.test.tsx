import { expect, it } from 'vitest';
import { matchesStrategy } from './StrategyPicker';

it('matches strategy names, noncontiguous Chinese characters, and keywords across fields', () => {
  const skill = {id:'follow-private-funds', title:'跟随私募策略', boardTitle:'私募增持榜', description:'从目标基金的共同持仓中寻找买入候选。'};
  for (const query of ['', '跟私策', '私募 持仓', 'ＦＵＮＤＳ', '增持榜']) expect(matchesStrategy(skill, query)).toBe(true);
  expect(matchesStrategy(skill, '全球 ETF')).toBe(false);
});
