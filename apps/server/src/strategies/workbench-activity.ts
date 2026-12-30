import type {FundDay} from './fund.js';
import type {SelectionHistory} from './selection-history.js';

// The valuation calendar is complete. Only the menus use this activity index.
// Older ledgers filled every day with the same replay note or zero-count summary.
function substantive(line:string){
  const text=line.trim();
  if(!text||/^创建前历史模拟(?: ·|$)/.test(text)||/^计划核对时点 .*开盘计划 0 项/.test(text))return false;
  if(['没有新的可用信号，保留现金。','年度翻转 · 常规持有','该日策略资料缺失，只复核持仓估值及已有计划。',
    '市场覆盖不足，只复核已有持仓及逐股退出条件。'].includes(text))return false;
  if(/^(观察 |买入计划 |计划买入 |新增首板 |启动 |支撑跌破 )/.test(text)&&/\d+ [只项]/.test(text))
    return /[1-9]\d* [只项]/.test(text);
  return true;
}
export function hasDailyReview(day:FundDay){
  const detail=day.closeReview;
  return day.review.some(substantive)||!!(detail?.focus?.observations.length||detail?.thinking?.length||
    detail?.proposals.length||detail?.checks.some(row=>row.state==='触发'&&row.detail.trim()));
}

// The minute engine also stores operational notices (e.g. partial session coverage)
// in omissions with an empty code. They are not assessments of a security.
export const stockAssessment=(row:FundDay['omissions'][number])=>!!row.code.trim();
type Signals=Pick<SelectionHistory,'hasSignals'|'read'>;
const evidence=(day:FundDay)=>day.evidence.filter(row=>row.first||row.main||row.events.length);
const notedSignals=(day:FundDay)=>day.review.find(line=>/^(观察 |新增首板 |启动 |支撑跌破 )/.test(line)&&substantive(line));
function selected(day:FundDay,history:Signals|undefined){
  return !!(history?.hasSignals(day.date)||day.minuteSelection?.size||day.trades.length||day.omissions.some(stockAssessment)||
    day.pending.length||day.selectionWatch?.length||day.closeReview?.focus?.observations.length||
    evidence(day).length||notedSignals(day));
}
export function workbenchDates(days:FundDay[],live:FundDay|undefined,history:Signals|undefined){
  const activityDates:string[]=[],selectionDates:string[]=[],reviewDates:string[]=[];
  function add(day:FundDay,settled:boolean){
    const selection=selected(day,history);
    const review=settled&&hasDailyReview(day);
    if(selection)selectionDates.push(day.date);
    if(review)reviewDates.push(day.date);
    if(selection||review||day.corporateActions?.length)activityDates.push(day.date);
  }
  for(const day of days)if(day.date!==live?.date)add(day,true);
  if(live)add(live,false);
  return {activityDates,selectionDates,reviewDates};
}

// Decode at most the requested frame, including days that only have observations.
export function dayActivity(day:FundDay,history:Signals|undefined){
  const lines:string[]=[];
  function summarize(label:string,rows:{code:string;name?:string}[],unit='只'){
    if(!rows.length)return;
    const names=new Map(rows.map(row=>[row.code,row.name||row.code]));
    const examples=[...names.values()].slice(0,3).join('、');
    lines.push(label+' '+rows.length+' '+unit+' · '+examples+(names.size>3?'等':''));
  }
  const archived=history?.hasSignals(day.date)?history.read(day.date)?.stocks:undefined;
  const observed=archived?.length?archived:day.selectionWatch?.length?day.selectionWatch:
    day.closeReview?.focus?.observations.length?day.closeReview.focus.observations:evidence(day);
  if(observed.length)summarize('当日选股',observed);
  else if(day.minuteSelection?.size)lines.push('当日选股 '+day.minuteSelection.size+' 只');
  else {
    const note=notedSignals(day);
    if(note)lines.push(note);
  }
  summarize('待执行委托',day.pending,'笔');
  summarize('评估未买入',day.omissions.filter(stockAssessment),'条');
  summarize('当日调仓',day.trades,'笔');
  return lines;
}
export function dayNotes(day:FundDay){
  const detail=day.closeReview;
  return [
    ...day.review.filter(substantive),
    ...detail?.checks.filter(row=>row.state==='触发').map(row=>row.label+' · '+row.detail)??[],
    ...detail?.thinking?.map(row=>row.title+' · '+row.detail)??[],
    ...detail?.proposals.map(row=>row.title+' · '+row.test)??[],
    ...day.corporateActions?.map(row=>row.action.code+' · 权益分派')??[],
  ];
}
