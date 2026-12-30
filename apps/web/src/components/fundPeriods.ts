import type {fundPerformancePeriods} from '@chives/server/protocol';

export const periods = ['历史以来','近一年','近半年','近三月','近一月'] as const;
export function displayPeriod(value?:typeof fundPerformancePeriods[number]):Period {
  // 已保存的卡片仍使用协议中的数字区间。
  return value ? ({'近1年':'近一年','近3月':'近三月','近1月':'近一月','近半年':'近半年','历史以来':'历史以来','今年以来':'历史以来'} as const)[value] : '历史以来';
}
export type Period = typeof periods[number];
export function startOfPeriod(date:string, period:Period) {
  if(period==='历史以来')return '';
  const offset={'近一月':1,'近三月':3,'近半年':6,'近一年':12}[period];
  const end=new Date(date+'T00:00:00Z');
  const start=new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()-offset,1));
  const endOfMonth=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
  start.setUTCDate(Math.min(end.getUTCDate(),endOfMonth));
  return start.toISOString().slice(0,10);
}
