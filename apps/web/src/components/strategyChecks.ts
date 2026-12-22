import type { WaveStock } from '@chives/server/protocol';

type Check = NonNullable<WaveStock['entryChecks']>[number];
const comparisons = {gt:'>',gte:'≥',lt:'<',lte:'≤',eq:'='};
const conditionNumber = (number: number) => number.toLocaleString('zh-CN', {maximumFractionDigits:7});

export function formatStrategyComparison({operator, actual, threshold}: Pick<Check, 'actual' | 'threshold'> & {operator?: Check['operator']}) {
  return operator && actual !== null && threshold !== null
    ? `${conditionNumber(actual)} ${comparisons[operator]} ${conditionNumber(threshold)}`
    : '';
}
