import type {WaveFund,FundDay} from './fund.js';
import type {Projection} from './selection-signals.js';
import {accountEquity} from './company-actions.js';
import {isDeepStrictEqual as equal} from 'node:util';

type Overview=ReturnType<WaveFund['workbenchOverview']>;
type Report=ReturnType<WaveFund['workbenchSelection']>;
type Context=ReturnType<WaveFund['workbenchContext']>;
export type WorkbenchHealth={distributionRevision:string;live:string;events:string;daily:string;issue:string;dailyIssue:string};

// Check values that are actually exposed by the workbench against the committed account.
// Do not fill in a missing price, substitute a previous NAV or dispatch a trading task.
export function checkLive(day:FundDay,pulse:Overview,nav:number|null,selection:Projection){
  const view=pulse.last;
  if(!view||view.date!==day.date||view.cash!==day.cash||view.equity!==day.equity)return '资产与账本时点或金额不一致';
  if(day.equity==null||day.gaps?.length||!Number.isFinite(day.equity)||day.positions.some(p=>!(p.shares>0&&p.close>0)))
    return '持仓报价或资产估值待核';
  const equity=accountEquity(day);
  if(view.receivable!==(day.receivables??[]).reduce((sum,item)=>sum+item.amount,0))return '应收分红与账本不一致';
  if(!Number.isFinite(equity)||Math.abs(equity-day.equity)>.005||
     pulse.fundNetAssetValue!==nav||nav!==day.equity/pulse.initial)return '资产合计或基金净值不一致';
  const holdings=new Map(day.positions.map(p=>[p.code,p]));
  if(holdings.size!==day.positions.length||view.positions.length!==holdings.size||
    new Set(view.positions.map(p=>p.code)).size!==holdings.size||
    view.positions.some(p=>{const h=holdings.get(p.code);return !h||p.shares!==h.shares||p.close!==h.close||p.cost!==h.cost;}))
    return '持仓股数、价格或成本不一致';
  if(selection.plans.some(row=>{
    const checks=row.proof.checks.filter(c=>c.stage==='买入');
    return !checks.length||checks.length!==row.proof.total||row.proof.hits!==checks.length||checks.some(c=>c.passed!==true);
  }))return '计划买入缺少完整信号';
  const orders=new Set(view.pending.filter(o=>o.side==='卖出').map(o=>o.code));
  const selling=new Set(selection.sell.map(s=>s.code));
  if(selection.holding.length!==holdings.size||new Set(selection.holding.map(h=>h.code)).size!==holdings.size||
     selection.holding.some(h=>!holdings.has(h.code))||
     selection.sell.some(s=>!holdings.has(s.code)||(!orders.has(s.code)&&!s.proof.hits))||
     selection.holding.some(h=>h.proof.hits&&!selling.has(h.code))||[...orders].some(c=>!selling.has(c)))
    return '等待卖出与持仓、委托或信号不一致';
  return '';
}

export function eventKey(day:FundDay,pulse:Overview,report:Report){
  // Price changes alone must not walk the entire trade history again.
  return JSON.stringify([day.date,pulse.trades,report.trades.length,report.trades[0],
    day.positions.map(p=>[p.code,p.shares]),pulse.last?.next,pulse.last?.pending,
    report.last?.pending.map(({code,name,side,signal,budget,reason})=>[code,name,side,signal,budget,reason]),day.corporateActions]);
}

export function checkEvents(ctx:Context,pulse:Overview,report:Report,counts:{exits:number;trades:number}){
  const days=ctx.live?[...ctx.days,ctx.live]:ctx.days;
  const day=days.at(-1);
  if(!day||!pulse.last)return '账本日期缺失';
  const orders=(report.last?.pending??[]).map(({code,name,side,signal,budget,reason})=>({code,name,side,signal,budget,reason}));
  if(!equal(orders,pulse.last.pending))return '次日委托与工作台不一致';
  const trades=days.flatMap(d=>d.trades).reverse();
  if(trades.length!==pulse.trades||trades.length!==counts.trades||!equal(trades,report.trades))return '调仓记录与账本不一致';
  const held=new Set(day.positions.map(p=>p.code));
  const last=new Map<string,string>();
  for(const t of trades)if(t.price!=null&&t.shares>0&&!last.has(t.code))last.set(t.code,t.side);
  const exited=[...last].filter(([code,side])=>side==='卖出'&&!held.has(code));
  return exited.length===counts.exits?'':'已卖出与清仓记录不一致';
}

export function checkDaily(ctx:Context,through:string,distributions:ReturnType<WaveFund['workbenchDistributions']>,
  overview:Overview,ready:boolean){
  const close=ctx.days.at(-1);
  if(!close||close.date!==through)return '等待收盘结算';
  if(!ready)return '调研或历史选股资料待核';
  if(close.equity==null||close.gaps?.length)return '收盘估值不完整';
  if(!overview.series.some(row=>row[0]===through&&row[1]===close.equity))return '收盘业绩曲线待核';
  const journal=(ctx.live?[...ctx.days,ctx.live]:ctx.days).flatMap(d=>d.corporateActions??[]).reverse();
  if(!equal(journal,distributions)||close.companyActionIssues?.length)return '权益分派或公司行动待核';
  return '';
}
