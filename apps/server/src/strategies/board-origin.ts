import type { StrategyDiagnosis, WaveDay } from '../api/protocol.js';

export function isResearchBoard(board:WaveDay|StrategyDiagnosis){
  return board.coverage?.researchOnly===true||board.stocks.some(stock=>stock.evidence?.membershipResearchOnly===true);
}
