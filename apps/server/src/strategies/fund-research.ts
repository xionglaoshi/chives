import type {FundDay} from './fund.js';

// Rebuild from immutable settlements. Never let a live mark or a later outcome enter a decision.
export function researchJournal(days:readonly FundDay[],version:string){
  const valid=(day:FundDay)=>day.equity!==null&&!day.gaps.length&&day.closeReview?.version===version&&
    day.closeReview.checks.some(c=>c.label==='数据覆盖'&&c.state==='已核对');
  const entries=days.flatMap((day,i)=>{
    const review=day.closeReview;
    if(!review||review.version!==version)return [];
    const plans=day.pending.filter(o=>o.side==='买入').length;
    const signals=review.checks.find(c=>c.label==='买入信号')?.detail;
    const failed=day.trades.filter(t=>t.price===null).length;
    const hypothesis=!valid(day)?'数据待核，排除该日':failed?'复核未成交与盘口，不调整选股条件':
      plans?'跟踪买入计划后五个结算日组合能否跑赢中证全指全收益':
      day.omissions.length?'复核未买原因及后续组合表现':
      day.positions.length?'检查持仓延续期间的组合表现':'空仓观察，核对调仓周期与信号覆盖';
    const future=days[i+5];
    const window=days.slice(i,i+6);
    const ready=valid(day)&&future&&window.every(valid)&&day.equity!>0;
    const gain=ready?future.equity!/day.equity!-1:null;
    const excess=gain!==null&&day.benchmark&&future?.benchmark?gain-(future.benchmark/day.benchmark-1):null;
    return [{date:day.date,version,snapshot:day.snapshot,signals,plans,failed,omitted:day.omissions.length,
      hypothesis,questions:[...new Set([...(review.thinking??[]).map(r=>r.title),...review.proposals.map(p=>p.title)])],through:future?.date,gain,excess,
      status:!valid(day)?'排除':!future?'跟踪中':gain===null?'区间待核':excess===null?'基准待核':'已验证'}];
  });
  const completed=entries.filter(r=>r.excess!==null);
  const latest=entries.at(-1);
  const eligible=days.slice(-10).filter(valid);
  return {version,eligible:eligible.length,activity:eligible.some(d=>d.positions.length||d.omissions.length||d.trades.length),
    completed:completed.length,leading:completed.filter(r=>r.excess!>0).length,latest,entries};
}
