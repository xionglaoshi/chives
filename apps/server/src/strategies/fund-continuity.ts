// A replay cut and the first observed session delimit an immutable seam.
// Missing sessions are metadata, never synthetic FundDays, orders, or returns.
export type ReplayGap={from:string;to:string;count:number;resume?:string};
export function replayGap(calendar:readonly string[],through:string|undefined,asOf:string,resume?:string):ReplayGap|undefined{
  if(!through||through>=asOf)return;
  const dates=calendar.filter(d=>through<d&&d<=asOf&&(!resume||d<resume));
  if(!dates.length)return;
  return {from:dates[0]!,to:dates.at(-1)!,count:dates.length,...(resume?{resume}:{})};
}

export function gapNotice(gap:ReplayGap|undefined){
  if(!gap)return '';
  const range=gap.from===gap.to?gap.from:gap.from+' 至 '+gap.to;
  return range+' 共 '+gap.count+' 个交易日未纳入回放。该段没有账户记录，不能据此判断没有机会。';
}

// A new fully verifiable window requires a fresh trial, never a patch to approved metrics.
export function requireCurrentWindow(verified:string,available:string,asOf:string){
  if(!verified||!available||available!==verified||available>asOf)
    throw Error('分钟资料覆盖发生变化，请用最新可核验区间重新模拟并选定策略。');
}
