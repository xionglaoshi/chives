import {allShare,comparison,MARKET_CODE} from './all-share.js';
import {replayGap} from './fund-continuity.js';
import {dayActivity,dayNotes,hasDailyReview,stockAssessment,workbenchDates} from './workbench-activity.js';
import {auditMinuteMatches} from './minute-ledger.js';
import {paperPath,type DrawPath,type DrawReceipt} from './liquidity-dice.js';
import {rotationClose,rotationDecision,type RotationState} from './rotation.js';
import {settleSurprise} from './surprise.js';
import { carrySecurity, sessionCode, signalBarCode } from './security-transition.js';
import {assertFixedLimits} from '../api/execution.js';
import {annualWatchStart,readSelectionHistory,type SelectionHistory} from './selection-history.js';
import {settleTurnaround,openingTrim,type Protection} from './turnaround.js';
import {withIndustries,controls,room,universeIssue,withinLimits,policyExit,type Controls} from './fund-limits.js';
import {researchJournal} from './fund-research.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { FundOrderBasis, FundPerformanceSummary, FundReview, WaveDay, WaveStock } from '../api/protocol.js';
import { AppError } from '../errors.js';
import type { SignalDraft, SignalKind } from '../events/signals.js';
import { accountEquity,applyCashActions,blockUnverifiedActions,companyActionGap,exclusionReference,isCompanyActionGap,observationOn,
  type ActionEvent,type CompanyAction,type CompanyActionIssue,type CompanyActionLookup,type LockedDistribution,type Receivable } from './company-actions.js';
import { holdingVote, exitReason, reviewFscorePosition, volumeDecayed } from './operating-rules.js';
import { usesFilingVote } from './composite-strategy.js';
import { fundPerformanceEvidence, type FundScope } from './fund-performance.js';
import { closeReview, review, type ReviewInputs } from './fund-review.js';
import { fundScanKey, type FundStrategy } from './catalog.js';
import { optimizationEvidence } from './fund-optimization.js';
import { isResearchBoard } from './board-origin.js';
import { ruleDigest } from './mechanical-strategy.js';
import { waveEntryQualification, waveEntrySignal as entry } from './wave-parameters.js';
import { allocateFund,type Allocation,type FundDecision,type Planner } from './fund-decisions.js';
import { matchWindow, type WindowBatch, type HistoricalBar, lot, matchOpening, OpeningQuoteObservations, openingExecutionPolicy, originalOpeningSource, verifiedBook, type SimulatedFill, type Tick } from './fund-execution.js';
import type { OpeningEvidence } from './opening-evidence.js';
export { lot } from './fund-execution.js';
export type { Tick } from './fund-execution.js';
export type { Planner } from './fund-decisions.js';
export type FundQuotes=(codes:string[],opening?:{orders:string[];milliseconds:number})=>Promise<Tick[]>;

const initial = 1_000_000;
const cent = (n:number) => Math.round((n+Number.EPSILON)*100)/100;
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const openingEnd='09:35';
const quoteWaitMs=10_000;
const exit = '主升浪移出';
export function waveOrderSignal(events: string[]) {
  if (events.includes(exit)) return '持仓退出';
  return events.some(event => entry.test(event)) ? '买入候选' : null;
}
export const localTime=(now:Date)=>new Date(+now+28800000).toISOString().slice(0,16);
const validOpeningPrice=(q:Tick)=>[q.price,q.volume_shares,q.limit_down,q.limit_up,q.prev_close]
  .every(n=>Number.isFinite(n)&&n>0)&&q.limit_down<q.limit_up&&q.price>=q.limit_down&&q.price<=q.limit_up;
export function readyOpeningQuote(quote:Tick,date:string,observed:Date){
  const time=Date.parse(quote.quote_time);
  return validOpeningPrice(quote)&&!!verifiedBook(quote)&&time<=+observed&&time>=+observed-60_000
    &&time>=Date.parse(date+'T09:30:00+08:00');
}
export type Position={protection?:Protection;peakReturn?:number;code:string;name:string;shares:number;cost:number;close:number;factor:number;bought:string;trend:string;entry?:WaveStock['evidence'];entryPrice?:number;fscoreReviewedAt?:string;lockedDistributions?:LockedDistribution[];ruleVersion?:string};
type Order={increase?:true;reduce?:number;restore?:true;fraction?:number;code:string;name:string;side:'买入'|'卖出';reason:string;signal:string;budget?:number;evidence?:WaveStock['evidence'];decisionId?:string;ruleVersion?:string;ruleSnapshot?:string};
type Execution=Order & {draw?:DrawReceipt;date:string;price:number|null;shares:number;cost:number;status:string;at:string;quote?:Tick;
  matching?:SimulatedFill;requestedShares?:number;remainder?:'买入余量撤销'|'剩余持仓待退出';realizedPnl?:number;
  soldCost?:number;openedOn?:string;evidenceGap?:true};
type MatchingAccount={date:string;cash:number;pending:Order[];positions:Position[];gaps:string[];trades:Execution[]};
type OpeningMatchInput={
  drawPath?:DrawPath;
  controls?:Controls;
  policy:typeof openingExecutionPolicy; at:string; prior:string; enabled:boolean;
  account:Omit<MatchingAccount,'trades'>; quotes:Tick[]; actions:readonly CompanyAction[];
  companyActionIssues?:CompanyActionIssue[];
};
type OpeningMatch={input:OpeningMatchInput; hash:string; outputHash:string};
export type FundDay={
  rotation?:RotationState;
  selectionWatch?:WaveStock[];
  minuteMatch?:import('./minute-ledger.js').MinuteMatch;
  minuteSelection?:import('./selection-history.js').SelectionFrame;
  defense?:number;replayAdjustments?:{code:string;before:number;after:number}[];
  date:string; generated:string; cash:number; equity:number|null; pending:Order[];
  positions:Position[]; trades:Execution[]; omissions:{code:string;name?:string;reason:string}[];
  benchmark?:number;gaps:string[]; snapshot:string; previous:string; evidence:WaveStock[]; review:string[];
  closeReview?:FundReview;
  corporateActions?:ActionEvent[];receivables?:Receivable[];companyActionIssues?:CompanyActionIssue[];
  decision?:FundDecision;earlierOpeningDecisions?:FundDecision[];
  openingEvidence?:{date:string;checkedAt:string;boardHash:string;consideredThrough?:string};
  openingMatch?:OpeningMatch;
  openingMatches?:OpeningMatch[];
  openingWaiting?:string[];
};
type OpeningPlan={date:string; reference:string; at:string; fingerprint:string; boardHash:string;
  revision:number; orders:Order[]; omissions:FundDay['omissions']; evidence:WaveStock[]; failure?:string;
  consideredThrough?:string;decision?:FundDecision;earlierDecisions?:FundDecision[];closeRetry?:true;cancelledBuys?:string[]};
type CloseRetry={target:string; reference:string; revision:number; remaining:WaveStock[]; attempt:number; retryAt:number};
function orderBasisReader(days: readonly FundDay[], opening?: OpeningPlan) {
  const settlements = new Map(days.map(day => [day.date, day]));
  const decisions = new Map<string, FundDecision>();
  for (const day of days) {
    for (const decision of day.earlierOpeningDecisions ?? []) decisions.set(decision.id, decision);
    if (day.decision) decisions.set(day.decision.id, day.decision);
  }
  for (const decision of opening?.earlierDecisions ?? []) decisions.set(decision.id, decision);
  if (opening?.decision) decisions.set(opening.decision.id, opening.decision);

  function orderBasis(order: Order): FundOrderBasis | undefined {
    if (order.side !== '买入') return;
    if (order.decisionId) {
      const decision = decisions.get(order.decisionId);
      if (decision?.signalDate !== order.signal) return;
      for (const batch of decision.batches) {
        const pick = batch.accepted.find(row => row.code === order.code && row.budget > 0 && row.budget === order.budget);
        const stock = pick && batch.input.candidates.find(candidate => candidate.code === order.code);
        if (pick && stock) return {
          source: 'decision', events: stock.events,
          checks: stock.entryChecks?.filter(check => check.stage === '买入') ?? [],
          snapshot: decision.snapshot, modelReason: pick.reason,
          ...(pick.reasonSource?{modelReasonSource:pick.reasonSource}:{}),
        };
      }
      return;
    }

    const day = settlements.get(order.signal);
    const sameEvidence = (evidence: WaveStock['evidence']) => digest(evidence ?? null) === digest(order.evidence ?? null);
    const original = day?.pending.find(row => row.code === order.code && row.side === order.side
      && row.signal === order.signal && row.budget === order.budget && row.reason === order.reason && sameEvidence(row.evidence));
    if (!day?.snapshot || !original) return;
    const stock = day.evidence.find(row => row.code === order.code && sameEvidence(row.evidence));
    if (!stock) return;
    return {
      source: 'settlement', events: stock.events,
      checks: stock.entryChecks?.filter(check => check.stage === '买入') ?? [],
      snapshot: day.snapshot,
    };
  }

  return <T extends Order>(order: T): T & {strategyBasis?: FundOrderBasis} => {
    const basis = orderBasis(order);
    return basis ? {...order, strategyBasis: basis} : order;
  };
}
type ClosePrice={code:string;close:number;factor:number;volume:number};
type ValuationCorrection={date:string;recordedAt:string;settlementHash:string;source:'cn-daily-store';prices:ClosePrice[];equity:number};
type RuleTransition={from:string;to:string;effectiveDay:string;at:string;receipt:string;previous:FundStrategy};
type RuleConfiguration=Pick<FundStrategy,'mechanical'|'composite'|'intraday'|'cadence'|'executor'|'nativeParameters'|'execution'|'assessment'|'turnaround'>;
type State={minutePending?:true;minuteAccepted?:{buy:string;sell:string;digest:string};
  minuteEnd?:import('./minute-engine.js').MinuteAccount;replayThrough?:string;trashedAt?:string;id:string;created:string;status:'running'|'paused'|'archived';version:string;
  changed:string;scope?:FundScope;days:FundDay[];live?:FundDay;opening?:OpeningPlan;note:string;revision:number;
  closeRetry?:CloseRetry;
  signalHistoryInitialized?:true;signalOutbox?:SignalDraft[];valuations?:Record<string,ValuationCorrection>;ruleTransitions?:RuleTransition[]};
export type OpeningBoard=(reference:string,session:string,after?:string)=>Promise<WaveDay|undefined>;
export type HistoricalOpeningBoard=(strategy:FundStrategy,...args:Parameters<OpeningBoard>)=>ReturnType<OpeningBoard>;
export function candidates(board:WaveDay,book:Position[]){
  return board.stocks.filter(s=>waveEntryQualification(s)&&!s.events.includes(exit)&&s.price&&s.price>0&&!book.some(p=>p.code===s.code))
    .sort((a,b)=>(a.main?.rank??a.first?.rank??Infinity)-(b.main?.rank??b.first?.rank??Infinity)||a.code.localeCompare(b.code))
    .map(stock=>{
      const checks: NonNullable<WaveStock['entryChecks']> = stock.events.filter(e=>entry.test(e)).map(label=>({
        stage:'买入',label,passed:true,actual:null,threshold:null,
      }));
      const {first}=stock;
      if(stock.events.includes('启动')&&first?.hb!=null&&first.p_star!=null){
        checks.push({stage:'买入',label:'启动收盘严格高于当轮突破线',operator:'gt',
          passed:first.p_star>first.hb,actual:first.p_star,threshold:first.hb});
      }
      checks.push(...(stock.entryChecks??[]));
      return {...stock,entryChecks:checks};
    });
}
export function execute(day:MatchingAccount, prior:string, ticks:Tick[], now:Date, enabled:boolean, actions:readonly CompanyAction[]=[],guard?:Controls,windowBatch?:WindowBatch,drawPath:DrawPath|null=paperPath){
  const stamp=localTime(now), date=stamp.slice(0,10), time=stamp.slice(11);
  const todo=day.pending.slice().sort((a,b)=>Number(b.side==='卖出')-Number(a.side==='卖出'));
  day.pending=[];
  for(const order of todo){
    const sell=order.side==='卖出', held=day.positions.find(p=>p.code===order.code);
    const q=ticks.find(t=>t.code===order.code), rules=lot(order.code);
    const result:Execution={...order,date:day.date,at:now.toISOString(),price:null,shares:0,cost:0,status:'未成交'};
    day.trades.push(result);
    const reject=(why:string,evidenceGap=false)=>{
      result.status=why;
      if(evidenceGap)result.evidenceGap=true;
      if(sell&&held)day.pending.push(order);
    };
    if(!enabled||date!==day.date||(windowBatch?+now!==Date.parse(date+'T09:35:00+08:00'):time<'09:30'||time>=openingEnd)||(!sell&&order.signal!==prior)||order.signal>=date){reject('错过交易窗口',true);continue;}
    if(day.gaps.includes(companyActionGap(order.code))){reject('公司行动公告待核',true);continue;}
    if(day.gaps.some(gap=>gap.startsWith(order.code+' 送转'))){reject('送转应收股份待核',true);continue;}
    if(!rules||!q||!validOpeningPrice(q)){reject('停牌或缺少有效行情与价格限制',true);continue;}
    const at=Date.parse(q.quote_time);
    if(!Number.isFinite(at)||at>+now||+now-at>60000||localTime(new Date(at))<date+'T09:30'){reject('行情过期',true);continue;}
    result.quote=q;
    if(windowBatch&&(!windowBatch.bars.includes(q as HistoricalBar)||at!==+now||ticks.filter(t=>t.code===order.code).length!==1)){
      reject('五分钟窗口缺失或冲突',true);continue;
    }
    if(!windowBatch&&!verifiedBook(q)){reject('开盘盘口缺失或待核',true);continue;}
    if(!drawPath&&(sell?q.price<=q.limit_down:q.price>=q.limit_up)){reject(sell?'跌停无法卖出':'涨停无法买入');continue;}
    if(sell&&(!held||held.bought>=date)){reject('无可卖持仓或当日买入');continue;}
    if(held&&sell&&Math.abs(exclusionReference(held.close,actions,order.code,date)-q.prev_close)>0.011){reject('除权或前收盘价待核',true);continue;}
    const restore=!!(order.restore&&!sell&&held?.protection&&held.protection.fraction<1&&guard);
    if(order.restore&&!restore){reject('恢复仓位依据失效');continue;}
    const increase=!!(order.increase&&!sell&&held&&held.bought<date&&guard?.rotation&&
      order.evidence?.sector&&order.evidence.sector===held.entry?.sector);
    if(order.increase&&!increase){reject('追加仓位条件不成立');continue;}
    if(!sell&&held&&!restore&&!increase){reject('已有持仓');continue;}
    const available=(held?.shares??0)-(held?.lockedDistributions?.reduce((sum,row)=>sum+row.shares,0)??0);
    if(sell&&available<=0){reject('送转股份尚未上市流通');continue;}
    let budget=Math.min(day.cash,order.budget??0);
    let accept:Parameters<typeof matchOpening>[6];
    let violation='';
    if(!sell&&guard){
      const p=guard.policy,sector=order.evidence?.sector;
      const issue=universeIssue(p,order.code,sector);
      if(issue){reject('交易限制 · '+issue);continue;}
      const marked=day.positions.map(pos=>{
        const tick=ticks.find(x=>x.code===pos.code);
        const stamp=tick?Date.parse(tick.quote_time):NaN;
        const fresh=tick&&validOpeningPrice(tick)&&Number.isFinite(stamp)&&stamp<=+now&&+now-stamp<=60000&&
          localTime(new Date(stamp))>=date+'T09:30'&&!day.gaps.includes(companyActionGap(pos.code));
        return {...pos,close:fresh?tick.price:0};
      });
      const today=marked.filter(pos=>pos.bought===date);
      const limit=restore?{budget:Math.min(day.cash,order.budget??0),reason:''}:room({...guard,buysToday:today.length,usedToday:today.reduce((sum,pos)=>sum+pos.cost,0)},
        day.cash,marked,[],order.code,sector,increase);
      if(!limit.budget){reject('交易限制 · '+limit.reason,limit.reason.includes('待核'));continue;}
      budget=Math.min(budget,limit.budget);
      accept=(shares,gross,cost)=>{
        if(!withinLimits(p,cent(day.cash-gross-cost),[...marked.filter(pos=>pos.code!==order.code),{code:order.code,name:order.name,shares:shares+(held?.shares??0),
          cost:cent(gross+cost),close:q.price,factor:0,bought:date,trend:'',entry:order.evidence}])){
          violation='交易限制 · 成交后仓位超限';return false;
        }
        return true;
      };
    }
    const quantity=sell?Math.min(held?.shares??0,order.reduce??Infinity):0;
    const match=windowBatch?matchWindow(q as HistoricalBar,windowBatch.policy,rules,sell,quantity,budget,available,accept,drawPath??undefined):matchOpening(q,rules,sell,quantity,budget,available,accept,drawPath??undefined);
    if('failure' in match){
      if(match.draw)result.draw=match.draw;
      if(match.requestedShares!==undefined)result.requestedShares=match.requestedShares;
      reject(violation||match.failure,match.evidenceGap);continue;
    }
    const {fill}=match;
    if(!sell&&guard){
      const p=guard.policy;
      if(fill.legs.some(({price})=>price<(p.minPrice??0)||price>(p.maxPrice??Infinity)||
        (p.maxOpenGapPct!=null&&(!(q.prev_close>0)||price>q.prev_close*(1+p.maxOpenGapPct/100)+1e-8)))){
        reject('交易限制 · 开盘成交价格越界');continue;
      }
    }
    const {shares,gross,fees:cost,averagePrice}=fill;
    if(sell&&cent(day.cash+gross-cost)<0){reject('账户现金不足支付卖出费用');continue;}
    if(sell&&held){
      day.cash=cent(day.cash+gross-cost);
      const remainingCost=cent(held.cost*(held.shares-shares)/held.shares);
      result.soldCost=cent(held.cost-remainingCost);
      result.openedOn=held.bought;
      result.realizedPnl=cent(gross-cost-result.soldCost);
      if(shares===held.shares)day.positions=day.positions.filter(p=>p!==held);
      else {
        if(held.protection&&order.fraction)held.protection.fraction=Math.max(order.fraction,held.protection.fraction*(held.shares-shares)/held.shares);
        held.cost=remainingCost;held.shares-=shares;
        if(!order.reduce)day.pending.push(order);
        else if(shares<quantity)day.pending.push({...order,reduce:quantity-shares});
      }
    }else if(increase&&held){
      day.cash=cent(day.cash-gross-cost);
      held.cost=cent(held.cost+gross+cost);held.shares+=shares;
      held.trend='行业确认加仓';
    }else if(restore&&held?.protection){
      day.cash=cent(day.cash-gross-cost);
      held.cost=cent(held.cost+gross+cost);held.shares+=shares;
      held.protection.fraction=order.fraction??1;
    }else{
      day.cash=cent(day.cash-gross-cost);
      day.positions.push({code:order.code,name:order.name,shares,cost:cent(gross+cost),close:q.price,factor:0,bought:date,trend:'新建仓',
        ...(order.evidence?{entry:order.evidence,entryPrice:averagePrice}:{}),...(order.ruleVersion?{ruleVersion:order.ruleVersion}:{})});
    }
    const partial=fill.unfilledShares>0;
    Object.assign(result,{status:partial?'部分成交':'已成交',shares,cost,price:averagePrice,
      requestedShares:fill.requestedShares,matching:fill});
    if(sell&&day.pending.some(o=>o.code===order.code&&o.side==='卖出'))result.remainder='剩余持仓待退出';
    else if(partial)result.remainder='买入余量撤销';
  }
}

function openingBalances({cash,pending,positions}:MatchingAccount){
  return digest({cash,pending,positions});
}

function ledgerStamp(file:string){
  const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(stat&&!stat.isFile())throw Error('模拟账本不是普通文件');
  return stat&&[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

function syncLedgerDirectory(directory:string){
  if(process.platform==='win32')return;
  const handle=openSync(directory,'r');
  try{fsyncSync(handle);}finally{closeSync(handle);}
}

function readAuditedLedger(file:string){
  const {state,hash}=JSON.parse(readFileSync(file,'utf8')) as {state:State;hash:string};
  if(hash!==digest(state))throw Error('模拟账本摘要不符');
  return state;
}

function openingReceipts(state:State,date?:string){
  const days=[...state.days,...(state.live?[state.live]:[])].filter(day=>!date||day.date===date);
  if(date&&!days.length)throw Error(date+' 无账本记录');
  const receipts=days.filter(day=>day.trades.length||day.openingMatch).map(day=>{
    const proof=day.openingMatch;
    const orders=day.trades.length;
    const fills=day.trades.filter(trade=>trade.price!==null).length;
    if(day.minuteMatch)return {date:day.date,orders,fills,evidenceHash:day.minuteMatch.hash,outputHash:day.minuteMatch.output,
      status:auditMinuteMatches(day)?'逐笔一致':'分钟成交回执不一致'};
    if(!proof)return {date:day.date,status:day.replayAdjustments?'创建前历史模拟 · 复权等价成交':'旧成交缺少撮合输入',orders,fills};
    const base={date:day.date,orders,fills,evidenceHash:proof.hash,outputHash:proof.outputHash};
    let offset=0;
    for(const match of [proof,...day.openingMatches??[]]){
      const {input}=match;
      if(match.hash!==digest(input)||input.account.date!==day.date)return {...base,status:'撮合输入摘要不符'};
      if(input.policy!==openingExecutionPolicy)return {...base,status:'撮合规则版本不可用'};
      const replay:MatchingAccount={...structuredClone(input.account),trades:[]};
      execute(replay,input.prior,input.quotes,new Date(input.at),input.enabled,input.actions,input.controls,undefined,input.drawPath??null);
      const end=offset+replay.trades.length;
      if(digest(replay.trades)!==digest(day.trades.slice(offset,end)))return {...base,status:'成交回执不一致'};
      if(openingBalances(replay)!==match.outputHash)return {...base,status:'现金、持仓或剩余委托不一致'};
      offset=end;
    }
    return {...base,status:offset===orders?'逐笔一致':'成交回执不一致'};
  });
  return {account:state.id,version:state.version,checkedDays:days.length,receipts,
    complete:receipts.every(receipt=>receipt.status==='逐笔一致')};
}

/** Replay the exact inputs the live account used, separate from a strategy backtest. */
export function auditFundOpenings(file:string,date?:string){
  return openingReceipts(readAuditedLedger(file),date);
}

export function openingQuoteReceipts(date:string,observations:readonly OpeningEvidence[]){
  const start=Date.parse(date+'T09:30:00+08:00');
  const stop=Date.parse(date+'T'+openingEnd+':00+08:00');
  const received=new Map<string,number>();
  const conflicted=new Map<string,number>();
  const timeline=new OpeningQuoteObservations();
  const exchangeKey=(quote:Tick)=>quote.code+'@'+Date.parse(quote.quote_time);
  const snapshots=observations.map(observation=>({observation,at:Date.parse(observation.at)}))
    .filter(({observation,at})=>observation.source===originalOpeningSource&&at>=start&&at<stop)
    .sort((a,b)=>a.at-b.at);
  for(const {observation,at} of snapshots){
    const quotes=observation.quotes.filter(quote=>{
      const time=Date.parse(quote.quote_time);
      return time>=start&&time<=at&&at-time<=60_000;
    });
    timeline.select(quotes);
    for(const quote of quotes){
      const key=exchangeKey(quote);
      if(!timeline.accepts(quote)&&!conflicted.has(key))conflicted.set(key,at);
      const hash=digest(quote);
      if(!received.has(hash))received.set(hash,at);
    }
  }
  return (quote:Tick,matchedAt:string)=>{
    const at=received.get(digest(quote)),match=Date.parse(matchedAt);
    return at!==undefined&&at<=match&&(conflicted.get(exchangeKey(quote))??Infinity)>match
      ?new Date(at).toISOString():null;
  };
}

export function auditOpeningBalances(day:FundDay,history:readonly FundDay[]){
  const prior=history.at(-1),priorCash=prior?.cash??initial;
  const replay=!!day.replayAdjustments;
  const positions=new Map((replay?prior?.positions??[]:carrySecurity(prior?.positions??[],prior?.date,day.date)).map(({code,shares,cost})=>[code,{shares,cost}]));
  const amountOf=(n:number)=>replay?n:cent(n);
  let adjustmentsMatch=true;
  for(const move of day.replayAdjustments??[]){
    const current=positions.get(move.code);
    if(!current||Math.abs(current.shares-move.before)>1e-6||!(move.after>0))adjustmentsMatch=false;
    else current.shares=move.after;
  }
  const apply=(code:string,shares:number,cost:number)=>{
    const previous=positions.get(code)??{shares:0,cost:0};
    positions.set(code,{shares:previous.shares+shares,cost:amountOf(previous.cost+cost)});
  };
  const credited=new Set(history.flatMap(row=>(row.corporateActions??[]).flatMap(event=>
    event.stage==='shares-pending'||event.stage==='shares-credited'?[event.action.id]:[])));
  let dividends=0,netTrades=0,missingTradeValues=0;
  for(const event of day.corporateActions??[]){
    if(event.stage==='paid')dividends=cent(dividends+event.amount);
    if((event.stage==='shares-pending'||event.stage==='shares-credited')&&!credited.has(event.action.id)){
      apply(event.action.code,event.shares,0);
      credited.add(event.action.id);
    }
  }
  for(const trade of day.trades){
    if(trade.price===null)continue;
    if((!replay&&!trade.matching)||(trade.side==='卖出'&&trade.soldCost===undefined)){
      missingTradeValues++;
      continue;
    }
    const sold=trade.side==='卖出',amount=amountOf((trade.matching?.gross??trade.shares*trade.price)+(sold?-trade.cost:trade.cost));
    netTrades=amountOf(netTrades+(sold?amount:-amount));
    apply(trade.code,sold?-trade.shares:trade.shares,sold?-trade.soldCost!:amount);
  }
  const expectedCash=cent(priorCash+dividends+netTrades);
  const observed=new Map(day.positions.map(({code,shares,cost})=>[code,{shares,cost}]));
  const discrepancies=[...new Set([...positions.keys(),...observed.keys()])].flatMap(code=>{
    const expected=positions.get(code)??{shares:0,cost:0},actual=observed.get(code)??{shares:0,cost:0};
    return (replay?Math.abs(expected.shares-actual.shares)<1e-6&&Math.abs(expected.cost-actual.cost)<.005:expected.shares===actual.shares&&expected.cost===actual.cost)?[]:[{code,expected,actual}];
  });
  const previousMatches=day.previous===(prior?digest(prior):'');
  const cashMatches=replay||prior?.replayAdjustments?Math.abs(expectedCash-day.cash)<.005:expectedCash===day.cash;
  const holdingsMatch=adjustmentsMatch&&!discrepancies.length&&observed.size===day.positions.length;
  return {complete:previousMatches&&cashMatches&&holdingsMatch&&!missingTradeValues,previousMatches,
    cash:{prior:priorCash,netTrades,dividends,expected:expectedCash,actual:day.cash,matched:cashMatches},
    holdings:{matched:holdingsMatch,discrepancies},missingTradeValues};
}

export function auditFundSession(file:string,date:string,received:ReturnType<typeof openingQuoteReceipts>){
  const state=readAuditedLedger(file);
  const day=state.live?.date===date?state.live:state.days.find(row=>row.date===date);
  const history=state.days.filter(row=>row.date<date),last=history.at(-1);
  const datedPlan=state.opening?.date===date&&state.opening.revision===state.revision?state.opening:undefined;
  const account={account:state.id,version:state.version,accountStatus:state.status,
    priorSettlement:last?.date??null,priorCash:last?.cash??initial};
  if(!day){
    const waiting=[...last?.pending??[],...datedPlan?.orders??[]];
    return {...account,phase:'尚无当日账本',complete:false,waiting:waiting.length,orders:0,confirmedFills:0,fills:[],nonfills:[]};
  }
  const waiting=day.openingWaiting?.length??0;
  const consistency=openingReceipts(state,date);
  const accounting=auditOpeningBalances(day,history);
  const fills=day.trades.flatMap(row=>row.price===null?[]:[auditSessionFill(row,received)]);
  const nonfills=day.trades.flatMap(row=>row.price===null?[{code:row.code,side:row.side,reason:row.status}]:[]);
  const confirmedFills=consistency.complete&&accounting.complete?fills.filter(fill=>!!fill.receivedAt).length:0;
  const complete=!day.replayAdjustments&&!waiting&&consistency.complete&&accounting.complete&&confirmedFills===fills.length;
  const phase=day.replayAdjustments?'创建前历史模拟 · 无原始盘口回执':waiting?'仍有委托待核对':!consistency.complete?'撮合证据待核':!accounting.complete?'账本余额或持仓待核':!complete?'缺少对应原始盘口':
    fills.length?'已核验模拟成交':nonfills.length?'委托均未成交':'当日没有模拟委托';
  return {...account,phase,complete,waiting,orders:day.trades.length,confirmedFills,fills,nonfills,
    cash:day.cash,positions:day.positions.map(({code,shares,cost})=>({code,shares,cost})),consistency:consistency.receipts,accounting};
}

function auditSessionFill(row:Execution,received:ReturnType<typeof openingQuoteReceipts>){
  return {code:row.code,name:row.name,side:row.side,shares:row.shares,price:row.price,
    gross:row.matching?.gross??null,fees:row.cost,at:row.at,signal:row.signal,decisionId:row.decisionId??null,
    receivedAt:row.quote?received(row.quote,row.at):null};
}
const closePriceGap=(code:string)=>code+' 行情或公司行动待核';

function openClosePrices(path:string){
  let db:DatabaseSync|undefined;
  try{
    db=new DatabaseSync(path,{readOnly:true});
    return {db,select:db.prepare('SELECT close,adj_factor,volume FROM bars WHERE code=? AND date=?')};
  }catch{db?.close();}
}

function readClose(statement:StatementSync,code:string,date:string):ClosePrice|undefined{
  const row=statement.get(code,date);
  if(!row)return;
  const close=Number(row.close),factor=Number(row.adj_factor),volume=Number(row.volume);
  if([close,factor,volume].every(value=>Number.isFinite(value)&&value>0))return {code,close,factor,volume};
}

function pricePositions(day:FundDay,prices:readonly ClosePrice[]){
  const byCode=new Map(prices.map(price=>[price.code,price]));
  return day.positions.map(position=>{
    const price=byCode.get(position.code);
    return price?{...position,close:price.close,factor:price.factor}:position;
  });
}

function withValuation(day:FundDay,valuations:State['valuations']):FundDay{
  const correction=valuations?.[day.date];
  if(!correction||correction.settlementHash!==digest(day))return day;
  const note='收盘估值补记 · '+correction.prices.length+' 只 · '+localTime(new Date(correction.recordedAt)).replace('T',' ');
  return {...day,positions:pricePositions(day,correction.prices),equity:correction.equity,gaps:[],review:[...day.review,note],
    ...(day.closeReview?{closeReview:{...day.closeReview,checks:day.closeReview.checks.map(item=>
      item.label==='估值与公司行动'?{...item,state:'已核对',detail:note}:item)}}:{})};
}

function summarizePerformance(
  current: FundDay | null | undefined,
  days: readonly FundDay[],
  valuations?: State['valuations'],
): FundPerformanceSummary {
  const equity = current ? current.equity : initial;
  const fundNetAssetValue = equity !== null && Number.isFinite(equity) ? equity / initial : null;
  const first = days[0] ?? current;
  const elapsed = first && current ? (Date.parse(current.date) - Date.parse(first.date)) / 86_400_000 : NaN;
  const canAnnualize = fundNetAssetValue !== null && fundNetAssetValue >= 0 && elapsed >= 0
    && days.every(day => withValuation(day, valuations).equity !== null);
  return {
    fundNetAssetValue,
    fundAnnualizedReturn: canAnnualize ? fundNetAssetValue ** (365.25 / Math.max(1, elapsed)) - 1 : null,
  };
}

function blank(date:string,last?:FundDay,valuations?:State['valuations']):FundDay{
  const basis=last&&withValuation(last,valuations);
  return {date,generated:'',cash:basis?.cash??initial,equity:basis?basis.equity:initial,
    positions:structuredClone(carrySecurity(basis?.positions??[],last?.date,date)),
    pending:structuredClone(carrySecurity(basis?.pending??[],last?.date,date)),
    ...(basis?.receivables?.length?{receivables:structuredClone(basis.receivables)}:{}),
    trades:[],omissions:[],gaps:[],snapshot:'',previous:last?digest(last):'',evidence:[],review:[]};
}
function applyOpening(day:FundDay,plan:OpeningPlan){
  const cancelled=new Set(plan.cancelledBuys);
  if(cancelled.size)day.pending=day.pending.filter(order=>order.side!=='买入'||!cancelled.has(order.code));
  for(const order of plan.orders){
    if(!day.pending.some(p=>p.code===order.code))day.pending.push(order);
  }
  if(plan.closeRetry&&day.date===plan.reference){
    const updated=new Set(plan.evidence.map(stock=>stock.code));
    day.omissions=day.omissions.filter(row=>!updated.has(row.code));
  }else{
    day.evidence.push(...plan.evidence);
  }
  day.omissions.push(...plan.omissions);
  if(plan.decision)day.decision=plan.decision;
  if(plan.earlierDecisions?.length)day.earlierOpeningDecisions=plan.earlierDecisions;
  day.openingEvidence={date:plan.date,checkedAt:plan.at,boardHash:plan.boardHash,
                       ...(plan.consideredThrough?{consideredThrough:plan.consideredThrough}:{})};
  day.review.push(`计划核对时点 ${localTime(new Date(plan.at)).replace('T',' ')} · 开盘计划 ${plan.orders.length} 项`);
}
async function beforeOpening<T>(task:Promise<T>,remaining:number):Promise<T|undefined>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([task,new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),Math.max(0,remaining));})]);
  }finally{clearTimeout(timer);}
}
function namedOmissions(day:FundDay,names:Readonly<Record<string,string>>) {
  const known=new Map([...day.evidence,...day.positions,...day.trades,...day.pending].map(stock=>[stock.code,stock.name]));
  const resolve=(code:string)=>[known.get(code),names[code]].find(name=>name&&name!==code&&name!==code.slice(0,6));
  return day.omissions.map(row=>{
    const name=row.name&&row.name!==row.code?row.name:resolve(row.code);
    const symbols:Record<string,string>={};
    for(const match of row.reason.matchAll(/(?<!\w)\d{6}\.(?:SH|SZ|BJ)(?!\w)/gi)){
      const label=resolve(match[0].toUpperCase());
      if(label)symbols[match[0]]=label;
    }
    return {...row,...(name?{name}:{}),...(Object.keys(symbols).length?{symbols}:{})};
  });
}

export function fundRuleVersions(strategyId:string,config?:RuleConfiguration){
  const executor=config?.executor??strategyId;
  const rule=config?.composite??config?.mechanical??config?.intraday;
  const boardVersion=rule?strategyId+'-'+rule.version:config?.nativeParameters
    ? (executor==='zhushenglang'?strategyId:fundScanKey({...config,id:strategyId}))+'-v1':
    config?.executor?(executor==='zhushenglang'?'v1':executor+'-v1'):undefined;
  const coreVersion=rule&&config
    ? boardVersion+'/rules-'+ruleDigest(rule,config.cadence)+'/model-v2'
    : strategyId+(config?.executor?'/executor-'+executor:'')+'-v1'+
      (config?.nativeParameters?'/rules-'+ruleDigest(config.nativeParameters,config.cadence):'')+'/model-v2';
  const basis=config?.turnaround?coreVersion+'/turnaround-'+ruleDigest(config.turnaround,config.cadence):coreVersion;
  const version=config?.execution?basis+'/limits-'+ruleDigest(config.execution,config.cadence):basis;
  return {executor,boardVersion,version:config?.assessment?version+'/assessment-'+ruleDigest(config.assessment,config.cadence):version};
}

export function appliedFundRule(directory:string,accountId:string,receipt:string){
  const file=join(directory,'account.json');
  const stamp=ledgerStamp(file);
  if(!stamp)throw Error('缺少规则修订对应的模拟账本');
  const state=readAuditedLedger(file);
  if(stamp!==ledgerStamp(file)||state.id!==accountId||(state.scope??{kind:'personal'}).kind!=='personal')
    throw Error('规则修订对应的模拟账本身份不一致');
  const latest=state.ruleTransitions?.at(-1);
  if(latest?.receipt!==receipt)return;
  if(latest.to!==state.version)throw Error('模拟账本的规则切换记录与当前版本不一致');
  return latest;
}

export class WaveFund {
  onCommitted? : ()=>void;
  onWorkbenchChanged?:(events:readonly SignalDraft[])=>void;
  onResearch?:()=>void;
  private researching?:{phase:'opening'|'close';stocks:{code:string;name:string}[]};
  get currentResearch(){return this.researching;}
  readonly directory:string;
  private file:string;
  private state:State|undefined;
  private busy=false;
  private invalid=false;
  private memoryLedger=false;
  private diskStamp?:string;
  private version:string;
  private boardVersion:string|undefined;
  private readonly executor:string;
  private lastCheck?:{date:string;phase:string;reason?:string};
  private openingAllocation?:{fingerprint:string;session:string;task:ReturnType<typeof allocateFund>};
  constructor(private readonly root:string,dataDir:string,private botId='wave_fund',private strategyId='zhushenglang',
    private readonly publishSignals=false,private config?:RuleConfiguration,
    expectedAccountId?:string, accountDirectory?:string, private readonly scope:FundScope={kind:'personal'}){
    const {executor,boardVersion,version}=fundRuleVersions(strategyId,config);
    this.executor=executor;
    this.boardVersion=boardVersion;
    this.version=version;
    this.directory=accountDirectory??join(dataDir,'funds',botId);
    this.file=join(this.directory,'account.json');
    try{
      const stamp=ledgerStamp(this.file);
      if(stamp){
        const {state,hash}=JSON.parse(readFileSync(this.file,'utf8'));
        if(hash!==digest(state)||state.version!==this.version||stamp!==ledgerStamp(this.file)
          ||digest(state.scope??{kind:'personal'})!==digest(this.scope)
          ||expectedAccountId&&state.id!==expectedAccountId)
          throw Error('模拟账本版本、内容或文件校验异常');
        this.state=state;
        this.diskStamp=stamp;
      }else if(expectedAccountId||existsSync(this.directory)){
        // Only account creation makes this directory. Missing data is not an empty account.
        this.invalid=true;
      }
    }catch{this.invalid=true;}
  }
  /** 隔离回放不需要逐 tick 把整本增长中的账本写到临时盘；调用方负责在结束后丢弃该实例。 */
  private scenario:DrawPath=paperPath;
  enableMemoryLedger(scenario:DrawPath=paperPath){
    if(this.publishSignals||this.state)throw Error('仅全新隔离回放可以设置模拟路径');
    this.memoryLedger=true;this.scenario={...scenario};
  }
  private checkLedger(){
    if(!this.invalid){
      try{this.invalid=ledgerStamp(this.file)!==this.diskStamp;}
      catch{this.invalid=true;}
    }
    if(this.invalid)throw new AppError(409,'fund_invalid','基金经理账本无法读取或校验失败，已保留原文件并停止交易，请检查本地备份。');
  }
  activateRules(previous:FundStrategy,next:FundStrategy,effectiveDay:string,calendar:readonly string[],receipt:string,now:Date){
    this.checkLedger();
    const current=this.state;
    const from=fundRuleVersions(this.strategyId,previous),to=fundRuleVersions(this.strategyId,next);
    if(current?.ruleTransitions?.at(-1)?.receipt===receipt&&current.version===to.version)return;
    const stamp=localTime(now);
    const previousSession=calendar[calendar.indexOf(effectiveDay)-1];
    if(!current||this.busy||current.live||current.closeRetry||!calendar.includes(effectiveDay)
      ||stamp.slice(0,10)!==effectiveDay||stamp>=effectiveDay+'T09:00'
      ||previousSession&&current.days.at(-1)?.date!==previousSession)
      throw new AppError(409,'fund_rule_boundary','必须等上一交易日结算完成，并在生效日开盘准备前切换交易规则。');
    if(!/^[a-f0-9]{64}$/.test(receipt)||from.version!==this.version||to.version===from.version
      ||previous.id!==this.strategyId||next.id!==this.strategyId||previous.botId!==this.botId||next.botId!==this.botId
      ||from.executor!==to.executor||previous.cadence!==next.cadence)
      throw new AppError(409,'fund_rule_revision','交易规则切换的版本、基金归属或执行方式不匹配。');
    assertFixedLimits(this.config?.execution,next.execution);
    const transition:RuleTransition={from:from.version,to:to.version,effectiveDay,at:now.toISOString(),receipt,previous};
    // The ledger is written first. applyScheduledFundRules publishes once the
    // revision pointer commits, including recovery after a process restart.
    this.save({...current,version:to.version,ruleTransitions:[...current.ruleTransitions??[],transition]},[],'defer');
    this.config=next;
    this.version=to.version;
    this.boardVersion=to.boardVersion;
    delete this.openingAllocation;
  }
  private buyRuleVersion(state:State){
    return state.ruleTransitions?.length?{ruleVersion:this.version}:{};
  }
  historicalRules(){
    this.checkLedger();
    return this.state?.ruleTransitions?.map(row=>structuredClone(row.previous))??[];
  }
  revisedRules(){
    this.checkLedger();
    return this.state?.ruleTransitions?.length?this.version:undefined;
  }
  private save(s:State,events:SignalDraft[]=[],notify:'now'|'defer'='now'){
    this.checkLedger();
    if(this.publishSignals&&events.length)s.signalOutbox=[...s.signalOutbox??[],...events];
    if(this.memoryLedger){
      this.state=s;
      delete this.researching;
      if(notify==='now')this.onCommitted?.();
      return;
    }
    if(!this.diskStamp){
      mkdirSync(dirname(this.directory),{recursive:true,mode:0o700});
      mkdirSync(this.directory,{mode:0o700});
      syncLedgerDirectory(dirname(this.directory));
    }
    const tmp=this.file+'.'+randomUUID()+'.tmp';
    try{
      writeFileSync(tmp,JSON.stringify({state:s,hash:digest(s)}),{flag:'wx',mode:0o600,flush:true});
      this.checkLedger();
      renameSync(tmp,this.file);
      syncLedgerDirectory(this.directory);
      const stamp=ledgerStamp(this.file);
      if(!stamp)throw Error('写入后无法读取模拟账本');
      this.diskStamp=stamp;
    }finally{rmSync(tmp,{force:true});}
    this.state=s;
    delete this.researching;
    this.onWorkbenchChanged?.(events);
    // Snapshot this committed ledger before another synchronous write replaces it.
    if(notify==='now')this.onCommitted?.();
  }
  private match(day:FundDay,prior:string,quotes:Tick[],at:Date,enabled:boolean,actions:readonly CompanyAction[]=[],guard?:Controls,windowBatch?:WindowBatch){
    if(guard&&this.executor==='rotation')guard={...guard,rotation:true};
    let input:OpeningMatchInput|undefined;
    if(this.publishSignals&&day.pending.length){
      const {date,cash,pending,positions,gaps}=day;
      input=structuredClone({
        policy:openingExecutionPolicy,drawPath:this.scenario,at:at.toISOString(),prior,enabled,
        account:{date,cash,pending,positions,gaps},quotes,actions,...(guard?{controls:guard}:{}),
        ...(day.companyActionIssues?.length?{companyActionIssues:day.companyActionIssues}:{}),
      });
    }
    execute(day,prior,quotes,at,enabled,actions,guard,windowBatch,this.scenario);
    if(input){
      const proof={input,hash:digest(input),outputHash:openingBalances(day)};
      if(day.openingMatch)(day.openingMatches??=[]).push(proof);
      else day.openingMatch=proof;
    }
  }
  private matchOrders(day:FundDay,orders:readonly Order[],prior:string,quotes:Tick[],at:Date,enabled:boolean,
    actions:readonly CompanyAction[]=[],guard?:Controls,windowBatch?:WindowBatch){
    if(!orders.length)return;
    const selected=new Set(orders.map(order=>order.code));
    const remaining=day.pending.filter(order=>!selected.has(order.code));
    day.pending=day.pending.filter(order=>selected.has(order.code));
    this.match(day,prior,quotes,at,enabled,actions,guard,windowBatch);
    day.pending.push(...remaining);
  }
  private signal(s:State,kind:SignalKind,key:string,occurredAt:string,payload:Record<string,unknown>,expiresAt?:string):SignalDraft {
    return {kind,subject:this.botId,source:'fund-ledger',key:s.id+'@'+key,occurredAt,
      payload:{...payload,accountId:s.id,strategy:this.strategyId},...(expiresAt?{expiresAt}:{})};
  }
  private executionSignals(s:State,day:FundDay,from=0){
    if(!day.trades.length)return [];
    const emit=(rows:Execution[],proof?:OpeningMatch)=>{
      const trades=rows.map(({code,name,side,signal,price,shares,cost,status,at,quote,decisionId,matching,remainder})=>
        ({code,name,side,signal,price,shares,cost,status,at,...(quote?{quoteAt:quote.quote_time}:{}),...(decisionId?{decisionId}:{}),
          ...(matching?{matching}:{}),...(remainder?{remainder}:{})}));
      const occurrence=trades.at(-1)!.at;
      return this.signal(s,'trade.execution',day.date+'@'+digest(trades),occurrence,
        {date:day.date,trades,...(proof?{openingMatchHash:proof.hash}:{})},
        new Date(Math.max(Date.parse(occurrence),Date.parse(day.date+'T23:59:59+08:00'))).toISOString());
    };
    if(!day.openingMatch)return from<day.trades.length?[emit(day.trades.slice(from))]:[];
    const events:SignalDraft[]=[];
    let offset=0;
    for(const match of [day.openingMatch,...day.openingMatches??[]]){
      const end=offset+match.input.account.pending.length;
      const trades=day.trades.slice(offset,end);
      if(offset>=from&&trades.length)events.push(emit(trades,match));
      offset=end;
    }
    return events;
  }
  private settlementSignals(s:State,day:FundDay){
    const plans=day.pending.map(({code,name,side,signal,budget,reason})=>({code,name,side,signal,budget,reason}));
    const events=[this.signal(s,'fund.settlement',day.date+'@close',day.generated,{
      date:day.date,cash:day.cash,equity:day.equity,positions:day.positions.length,plans:plans.length,
      gaps:day.gaps,snapshot:day.snapshot,
    }),this.signal(s,'trade.plan',day.date+'@close',day.generated,{phase:'close',date:day.date,orders:plans,
      ...(day.decision?.phase==='close'&&day.decision.signalDate===day.date?{decisionId:day.decision.id}:{})})];
    for(const payout of day.corporateActions??[]){
      events.push(this.signal(s,'fund.distribution',payout.action.id+'@'+payout.stage,day.generated,{
        date:payout.date,code:payout.action.code,stage:payout.stage,shares:payout.shares,amount:payout.amount,source:payout.action.source,
      }));
    }
    return events;
  }
  private openingSignals(s:State,opening:OpeningPlan){
    const orders=opening.orders.map(({code,name,side,signal,budget,reason})=>({code,name,side,signal,budget,reason}));
    return [this.signal(s,'trade.plan',opening.date+'@'+opening.fingerprint+'@'+opening.at,opening.at,{
      date:opening.reference,plannedFor:opening.date,phase:opening.closeRetry?'close-retry':'opening',orders,snapshot:opening.boardHash,
      ...(opening.decision?{decisionId:opening.decision.id}:{}),
      ...(opening.failure?{failure:opening.failure}:{}),
    })];
  }
  private valuationSignals(s:State,valuations:ValuationCorrection[]){
    return valuations.map(row=>this.signal(s,'fund.valuation',row.date+'@'+row.settlementHash,row.recordedAt,{...row}));
  }
  private recoverValuations(s:State,daily:string,at:Date,pending:FundDay[]){
    if(!pending.length)return;
    const book=openClosePrices(daily);
    if(!book)return;
    const corrections:ValuationCorrection[]=[];
    try{
      for(const day of pending){
        const positions=day.positions.filter(position=>day.gaps.includes(closePriceGap(position.code)));
        if(!day.gaps.every(gap=>positions.some(position=>gap===closePriceGap(position.code))))continue;
        const prices=positions.flatMap(position=>{
          const row=readClose(book.select,position.code,day.date);
          return row&&(!position.factor||row.factor===position.factor)?[row]:[];
        });
        if(prices.length!==positions.length)continue;
        corrections.push({date:day.date,recordedAt:at.toISOString(),settlementHash:digest(day),source:'cn-daily-store',prices,
          equity:accountEquity({...day,positions:pricePositions(day,prices)})});
      }
    }catch{return;}
    finally{book.db.close();}
    if(!corrections.length)return;
    const last=corrections.at(-1)!;
    s.valuations={...s.valuations,...Object.fromEntries(corrections.map(row=>[row.date,row]))};
    if(s.status==='running'&&s.note==='估值待核'&&s.days.at(-1)?.date===last.date)
      s.note='已补记 '+last.date+' 收盘估值';
    this.lastCheck={date:last.date,phase:'已补记收盘估值'};
    this.save(structuredClone(s),this.publishSignals?this.valuationSignals(s,corrections):[]);
  }
  flushSignals(publish:(events:readonly SignalDraft[])=>unknown){
    const s=this.state;
    if(!this.publishSignals||!s||this.busy||this.invalid)return;
    this.checkLedger();
    const retained=s.signalHistoryInitialized?[]:[
      this.signal(s,'fund.lifecycle','1',s.created,{action:'clone',status:'running'}),
      ...s.days.flatMap(day=>[...this.executionSignals(s,day),...this.settlementSignals(s,day)]),
      ...this.valuationSignals(s,Object.values(s.valuations??{})),
      ...(s.live?this.executionSignals(s,s.live):[]),
      ...(s.opening?this.openingSignals(s,s.opening):[]),
    ];
    if(retained.length||s.signalOutbox?.length){
      publish([...retained,...s.signalOutbox??[]]);
      const next={...s,signalHistoryInitialized:true as const};
      delete next.signalOutbox;
      this.save(next);
    }
  }
  usageIdentity(){return {id:this.state?.id,version:this.version};}
  marketReview(){
    const d=this.state?.days.at(-1),review=d?.closeReview;
    if(!d||!review||review.date!==d.date)return;
    const complete=['数据覆盖','策略快照'].every(label=>review.checks.some(c=>c.label===label&&c.state==='已核对'));
    return {date:d.date,complete:complete&&!d.gaps.length};
  }
  closeDataIssue(){
    const state=this.state;
    if(!state||state.status!=='running')return;
    if(this.lastCheck?.phase==='等待数据')return this.lastCheck.reason;
    const review=state.days.at(-1)?.closeReview;
    if(review?.checks.some(item=>item.label==='数据覆盖'&&item.state==='待核'))
      return review.date+' 选股数据不足，未完成全市场考察';
  }
  /** Read-only proof of the last committed live check, not the scheduler's wake-up. */
  private minuteProof?:{date:string;at:number;partial:boolean};
  tradingEvidence(date:string,prior:string|undefined) {
    this.checkLedger();
    const s=this.state;
    if(!s||s.status!=='running'||this.trashed)return;
    const close=s.days.at(-1),live=s.live?.date===date?s.live:undefined;
    const minute=this.config?.intraday,check=this.lastCheck;
    const proof=minute&&this.minuteProof?.date===date?this.minuteProof:undefined;
    const observed=proof?.at??(live?Date.parse(live.generated)/1000:0);
    const settled=close?.date===date;
    const blocked=this.minutePending?'分钟账户待核':
      !settled&&(!prior||!close||close.date!==prior)?'上一交易日尚未核对':
      minute&&(!close?.minuteMatch||!this.config?.execution)?'缺少分钟期末依据或执行规则':
      s.closeRetry?.target===date?'开盘决策未完成':
      check?.phase==='等待模型'&&check.date===prior?'等待模型决策':'';
    return {observed,settled,blocked,minute:!!minute,lastEntry:minute?.last??0,
      opening:!minute&&this.hasOpeningOrders(prior,date),
      risk:!!(live??close)?.positions.length||!!live?.pending.length,
      problem:proof?.partial?'分钟初筛或个股行情覆盖不足':
        !minute&&check?.date===date&&check.phase==='盘中行情待核'?'持仓报价未通过核对':
        !minute&&check?.date===date&&check.phase==='等待开盘行情'?'等待有效开盘盘口':''};
  }
  get minutePending(){return !!this.state?.minutePending;}
  async minuteClock(calendar:readonly string[],enabled:()=>boolean,gateway:import('../dashboard/gateway.js').GatewayOptions){
    const s=this.state,r=this.config?.intraday,limits=this.config?.execution;
    const active=()=>this.state===s&&this.running&&enabled();
    if(!s||r?.version!=='morning-v1'||!limits||!active())return;
    this.checkLedger();
    const last=s.days.at(-1);
    if(!last?.minuteMatch)throw Error('无已核验的分钟期末记录');
    const {observeMinute}=await import('./minute-operation.js');
    const result=await observeMinute({repo:this.root,directory:this.directory,accountId:s.id,calendar,
      rule:r,limits,last,gateway,enabled:active,...(s.minuteEnd?{opening:s.minuteEnd}:{}),
      ...(s.live?{liveDate:s.live.date}:{}),
      onShadow:(date,at)=>{if(active())this.minuteProof={date,at,partial:false};}});
    if(!result||!active())return;
    this.checkLedger();
    const {day,end,frame,live,note}=result;
    if(day.date<=last.date||!auditMinuteMatches(day)||!auditOpeningBalances(day,s.days).complete||
       s.live&&s.live.trades.some((trade,i)=>!day.trades[i]||digest(trade)!==digest(day.trades[i])))
      throw Error('实时分钟成交、交易日期或资金核对失败');
    const next={...s,revision:s.revision+1,changed:new Date().toISOString(),note};
    const signals=this.publishSignals?this.executionSignals(next,day,s.live?.trades.length??0):[];
    if(live){
      next.live=day;
      if('readings' in result&&result.readings)this.observedMinute={day,readings:result.readings};
    }
    else{
      delete next.live;
      day.minuteSelection=frame;
      next.days=[...s.days,day];next.minuteEnd=end;
      this.selectionArchive=undefined;
      if(this.publishSignals)signals.push(...this.settlementSignals(next,day));
    }
    this.save(next,signals);
    this.minuteProof={date:day.date,at:Date.parse(day.generated)/1000,partial:'partial' in result&&!!result.partial};
    return true;
  }
  get running(){return this.active&&!this.minutePending&&this.state?.status==='running'&&!this.trashed;}
  get trashed(){return !!this.state?.trashedAt;}
  get active(){return !this.invalid&&!!this.state&&this.state.status!=='archived';}
  radarScope(closedDay:string|undefined,sessionDay:string){
    const s=this.state;
    if(!s||!this.active)return {positions:[],candidates:[],orders:[]};
    const closed=s.days.at(-1), live=s.live?.date===sessionDay?s.live:undefined;
    const opening=s.opening?.date===sessionDay&&s.opening.revision===s.revision?s.opening:undefined;
    const orders=s.status==='running'?[...(live?.pending??closed?.pending??[]),...opening?.orders??[]]:[];
    const candidates=closed&&s.status==='running'&&closed.date===closedDay?closed.evidence.filter(row=>
      (this.executor==='zhushenglang'?waveEntryQualification(row):row.events.includes('可买入'))).map(row=>sessionCode(row.code,sessionDay)):[];
    return {positions:(live??closed)?.positions.map(row=>sessionCode(row.code,sessionDay))??[],candidates,
      orders:orders.filter(row=>row.side==='卖出'||row.signal===closedDay).map(row=>sessionCode(row.code,sessionDay))};
  }
  hasOpeningOrders(closedDay:string|undefined,sessionDay:string){
    const state=this.state;
    if(!state||state.status!=='running'||!this.active)return false;
    if(state.live?.date===sessionDay)return !!state.live.openingWaiting?.length;
    return this.radarScope(closedDay,sessionDay).orders.length>0;
  }
  companyActionSymbols(at:Date){
    const cutoff=localTime(new Date(+at-65*86_400_000)).slice(0,10);
    const state=this.state;
    if(!state||!this.active)return [];
    const latest=state.live??state.days.at(-1);
    return [...new Set([
      ...state.days.filter(record=>record.date>=cutoff).flatMap(record=>record.positions.map(position=>position.code)),
      ...(latest?.positions.map(position=>position.code)??[]),
      ...(latest?.receivables?.map(row=>row.action.code)??[]),
      ...(latest?.pending.map(order=>order.code)??[]),
      ...(state.opening?.orders.map(order=>order.code)??[]),
    ])];
  }
  settledCopy(){
    this.checkLedger();
    return structuredClone(this.state?.days.at(-1));
  }
  change(action:unknown,now:Date,history?:FundDay[]){
    this.checkLedger();
    const s=this.state;
    if(!s&&action==='clone'){
      const entry:State={id:randomUUID(),created:now.toISOString(),changed:now.toISOString(),status:'running',
        version:this.version,...(this.scope.kind==='season'?{scope:this.scope}:{}),days:[],revision:1,note:'等待克隆后的新信号',...(this.publishSignals?{signalHistoryInitialized:true}:{})};
      if(history){
        let previous:FundDay|undefined;
        for(const row of history){
          if(row.previous!==(previous?digest(previous):'')||row.date<=(previous?.date??'')||row.equity===null)
            throw Error('历史账本不连续');
          previous=row;
        }
        const openingBalance=history.at(-1);
        if(!openingBalance)throw Error('历史账本为空');
        const {date,equity,cash,positions}=openingBalance;
        if(date>localTime(now).slice(0,10)||equity===null||!Number.isFinite(equity)||cash<0||
          !Number.isFinite(cash)||positions.some(p=>p.shares<=0||p.bought>date))
          throw Error('历史期末资产无效');
        entry.days=structuredClone(history);
        entry.replayThrough=date;
        entry.note='历史模拟期末结转，等待下一交易日';
      }
      if(this.config?.intraday){
        if(this.config.intraday.version!=='morning-v1'||!this.config.execution||!history?.length||history.some(d=>!d.minuteMatch||!auditMinuteMatches(d)))throw Error('分钟账户缺少定稿成交依据');
        entry.note='分钟模拟已启用，按交易时段接收新信号';
      }
      this.save(entry,this.publishSignals?[this.signal(entry,'fund.lifecycle','1',entry.created,{action,status:entry.status})]:[]);
      return;
    }
    if(!s||!(action==='pause'&&s.status==='running'||action==='resume'&&s.status==='paused'||
      action==='archive'&&s.status!=='archived'||action==='restore'&&s.status==='archived'&&!s.trashedAt||
      action==='trash'&&!s.trashedAt||action==='untrash'&&s.status==='archived'&&!!s.trashedAt))
      throw new AppError(409,'fund_state','账户状态已变化，请刷新后重试');
    const next=structuredClone(s);
    next.status=action==='pause'?'paused':['archive','trash','untrash'].includes(String(action))?'archived':'running';
    // Only an explicit resume/restore can activate an old archive. Never change a
    // manual pause (or an archived/trashed account) during a read or restart.
    if(next.minutePending&&next.status==='running'){
      if(this.config?.intraday?.version!=='morning-v1'||!this.config.execution||!next.days.length||
         next.days.some(d=>!d.minuteMatch||!auditMinuteMatches(d)))
        throw new AppError(409,'fund_state','分钟账户缺少定稿成交依据');
      delete next.minutePending;
    }
    if(action==='trash')next.trashedAt=now.toISOString();
    if(action==='untrash')delete next.trashedAt;
    next.revision++;next.changed=now.toISOString();
    next.note=next.trashedAt?'已停止，位于本机回收站':next.status==='running'?'已恢复，等待新信号':next.status==='paused'?'已暂停交易':'已归档';
    this.save(next,this.publishSignals?[this.signal(next,'fund.lifecycle',String(next.revision),next.changed,{action,status:next.status})]:[]);
  }
  private comparable(days:readonly FundDay[]){
    const prices=allShare(this.root);
    return days.map(d=>comparison(prices,withValuation(d,this.state?.valuations)));
  }
  performanceEvidence(){
    this.checkLedger();
    if(!this.state)return null;
    return fundPerformanceEvidence({accountId:this.state.id,initial,scope:this.scope,
      days:this.comparable(this.state.days)});
  }
  research(){
    this.checkLedger();
    return researchJournal(this.comparable(this.state?.days??[]),this.version);
  }
  dispatchGuard(allowed:()=>boolean=()=>true){
    const revision=this.state?.revision;
    return ()=>{
      if(!this.active||this.state?.status!=='running'||this.state.revision!==revision||!allowed())
        throw new AppError(409,'fund_dispatch_cancelled','账户已暂停或运行状态已变化，取消旧任务');
    };
  }
  optimizationEvidence(){
    this.checkLedger();
    const state=this.state;
    if(state?.scope?.kind==='season'||state?.status!=='running')return;
    return optimizationEvidence(state.days,this.version);
  }
  performanceSummary(): FundPerformanceSummary {
    const unavailable = {fundNetAssetValue: null, fundAnnualizedReturn: null};
    try { this.checkLedger(); } catch { return unavailable; }
    const state = this.state;
    if (!state) return unavailable;
    const close = state.days.at(-1);
    const current = state.live ?? (close && withValuation(close,state.valuations));
    return summarizePerformance(current, state.days, state.valuations);
  }
  quickAnswer(question:string,now:Date){
    const q=question.replace(/\s|[?？。！!]/g,'');
    const nav=/^(?:请问)?(?:你|你们|基金|模拟账户)?(?:的)?(?:现在|当前|最新|今天)?(?:的)?(?:基金)?净值(?:是)?(?:多少)?$/.test(q);
    const trades=/^(?:请问)?(?:你|基金|模拟账户)?(昨天|今天|\d{4}-\d{2}-\d{2})(?:你)?(买入|卖出|买|卖|成交)(?:了)?(?:哪些|什么|明细|记录)(?:股票|证券|股)?$/.exec(q);
    if(!nav&&!trades)return null;
    this.checkLedger();
    const s=this.state,close=s?.days.at(-1);
    if(nav){
      const last=s?.live??(close&&withValuation(close,s?.valuations));
      if(!last||last.equity===null)return '模拟账本暂无可核实的净值。';
      return '模拟账本截至 '+last.date+(s?.live?'（盘中估值）':'（结算）')+'，单位净值 '+(last.equity/initial).toFixed(6)+'，净资产 '+last.equity.toFixed(2)+' 元。';
    }
    const date=trades![1]==='昨天'?localTime(new Date(+now-86400000)).slice(0,10):trades![1]==='今天'?localTime(now).slice(0,10):trades![1]!;
    const day=s?.live?.date===date?s.live:s?.days.find(d=>d.date===date);
    if(!day)return date+' 没有该日的模拟账本记录，无法确认成交。';
    const action=trades![2]!;
    const rows=day.trades.filter(t=>action==='成交'||t.side.startsWith(action));
    const fills=rows.filter(t=>t.shares>0&&t.price!==null&&['已成交','部分成交'].includes(t.status));
    return date+' 模拟账本（'+action+'）'+(s?.live===day?'，截至 '+day.generated:'')+'\n'+
      (fills.map(t=>t.side+' '+t.name+'（'+t.code+'）'+t.shares+' 股，成交价 '+t.price+' 元，'+t.status).join('\n')||'没有匹配的成交。')+
      (rows.length>fills.length?'\n另有 '+(rows.length-fills.length)+' 条未计入成交的记录。':'');
  }
  private selectionArchive:SelectionHistory|undefined;
  strategySelectionHistory(){
    this.checkLedger();
    const s=this.state;
    if(!s?.replayThrough)return;
    return this.selectionArchive??(this.selectionArchive=readSelectionHistory(this.directory,s.id,s.days,s.replayThrough));
  }
  private menuHistory(){
    try{return this.strategySelectionHistory();}
    catch{return undefined;} // A missing selection archive must not hide ledger entries.
  }
  workbenchDates(history=this.menuHistory()){
    this.checkLedger();
    return workbenchDates(this.state?.days??[],this.state?.live,history);
  }
  workbenchActivity(date:string,history=this.menuHistory()){
    this.checkLedger();
    const day=this.state?.live?.date===date?this.state.live:this.state?.days.find(d=>d.date===date);
    return day?dayActivity(day,history):[];
  }
  strategyBoardAccount(date:string,latest:boolean){
    this.checkLedger();
    const state=this.state;
    const day=latest?(state?.live??state?.days.at(-1)):
      (state?.live?.date===date?state.live:state?.days.findLast(row=>row.date<=date));
    if(!day||!state)return undefined;
    const opening=state.opening;
    const exact=latest||day.date===date;
    const pending=latest&&opening&&opening.revision===state.revision&&!state.live?
      opening.orders:exact?day.pending:[];
    const exits=new Map<string,Execution>();
    const annual=new Map<string,{date:string;stock:WaveStock}>();
    const start=annualWatchStart(date);
    const since=state.ruleTransitions?.findLast(r=>r.effectiveDay<=date)?.effectiveDay;
    for(const row of state.days){
      if(row.date>day.date)break;
      for(const trade of row.trades){
        if(!(trade.shares>0&&trade.price!==null))continue;
        if(trade.side==='买入'||row.positions.some(p=>p.code===trade.code&&p.shares>0))exits.delete(trade.code);
        else if(trade.side==='卖出')exits.set(trade.code,trade);
      }
      if(this.config?.turnaround&&row.date>=start&&row.date<date&&(!since||row.date>=since)){
        for(const stock of row.selectionWatch??[])annual.set(stock.code,{date:row.date,stock});
      }
    }
    return {date:day.date,pending,positions:day.positions,trades:exact?day.trades:[],
      ...(exits.size?{exits:[...exits.values()]}:{}),...(annual.size?{annual:[...annual.values()]}:{}),
      ...(since?{since}:{}),...(state.replayThrough?{replayThrough:state.replayThrough}:{})};
  }
  // Only the isolated replay loop needs this view. Build the full report once at the end.
  replaySnapshot(){
    if(!this.memoryLedger)throw Error('仅限隔离回放');
    this.checkLedger();
    const state=this.state,closed=state?.days.at(-1);
    let last=state?.live??(closed?withValuation(closed,state?.valuations):undefined);
    const opening=state?.opening?.revision===state?.revision?state?.opening:undefined;
    if(opening&&!state?.live){
      last=last?structuredClone(last):blank(opening.reference);
      applyOpening(last,opening);
    }
    return {initial,last,note:state?.note,closed:closed?.date,plannedOpening:opening};
  }
  // Match the opening preview without traversing historical valuations or order evidence.
  runtimeSummary(){
    this.checkLedger();
    const s=this.state,last=s?.live??s?.days.at(-1);
    const opening=s?.opening&&s.opening.revision===s.revision&&!s.live?s.opening:undefined;
    let pending=last?.pending.length??0;
    if(opening){
      const preview=last?{...last,pending:[...last.pending],omissions:[...last.omissions],evidence:[...last.evidence],review:[...last.review]}:blank(opening.reference);
      applyOpening(preview,opening);
      pending=preview.pending.length;
    }
    return {status:s?.status??'new',note:s?.note,date:last?.date??opening?.reference??null,pending};
  }
  report(names:Readonly<Record<string,string>>={}){
    this.checkLedger();
    const s=this.state,days=(s?.days??[]).map(day=>withValuation(day,s?.valuations));
    let last=s?.live??days.at(-1)??null;
    if(s?.opening&&s.opening.revision===s.revision&&!s.live){
      const preview=last?structuredClone(last):blank(s.opening.reference);
      applyOpening(preview,s.opening);last=preview;
    }
    let high=initial,drawdown=0;
    const ledgerDays = s?.live ? [...days, s.live] : days;
    for(const d of ledgerDays)if(d.equity!==null){high=Math.max(high,d.equity);drawdown=Math.max(drawdown,1-d.equity/high);}
    const withBasis = orderBasisReader(ledgerDays, s?.opening);
    const visible=last?{...last, omissions:namedOmissions(last,names), pending:last.pending.map(withBasis), trades:last.trades.map(withBasis)}:null;
    if(visible){
      delete visible.rotation;delete visible.selectionWatch;delete visible.decision;delete visible.earlierOpeningDecisions;delete visible.openingMatch;
      delete visible.minuteSelection;delete visible.minuteMatch;delete visible.openingMatches;delete visible.openingWaiting;
    }
    const decision=this.decisionEvidence();
    return {initial,...(s?.minutePending?{minutePending:true}:{}),...(s?.replayThrough?{replayThrough:s.replayThrough}:{}),last:visible,...summarizePerformance(last,days),
      ...(s?.live?{liveAsOf:s.live.generated}:{}),
      days:days.length,drawdown:ledgerDays.length&&ledgerDays.every(d=>d.equity!==null)?drawdown:null,
      reservedBuyBudget:cent(visible?.pending.reduce((sum,order)=>sum+(order.side==='买入'?order.budget??0:0),0)??0),
      status:s?.status??'new',...(s?.trashedAt?{trashedAt:s.trashedAt}:{}),note:s?.note,check:this.lastCheck,version:s?.version,created:s?.created,id:s?.id,
      ruleTransitions:s?.ruleTransitions?.map(({from,to,effectiveDay,at,receipt})=>({from,to,effectiveDay,at,receipt}))??[],
      ...(decision?{lastDecision:{id:decision.id,phase:decision.phase,signalDate:decision.signalDate,
        outcome:decision.outcome,batches:decision.batches.length,candidateCount:decision.candidateCodes.length}}:{}),
      ...(s?.opening&&s.opening.revision===s.revision
        ?{plannedOpening:{date:s.opening.date,checkedAt:s.opening.at,snapshot:s.opening.boardHash}}:{}),
      trades:ledgerDays.flatMap(d=>d.trades.map(withBasis)).reverse(),
      reviewDates:days.filter(hasDailyReview).map(d=>d.date),
      reviews:days.slice(-30).reverse().map(d=>({date:d.date,lines:d.review,...(d.closeReview?{details:d.closeReview}:{})})),
      corporateActions:[...days,...(s?.live?[s.live]:[])].flatMap(d=>d.corporateActions??[]).reverse(),
      curve:days.map(d=>({date:d.date,equity:d.equity})),
      valuationCorrections:Object.values(s?.valuations??{}).reverse()};
  }
  // Only the active snapshot travels on a poll. Detail views never mutate state.
  workbenchOverview(full=false,calendar:readonly string[]=[]){
    this.checkLedger();
    const s=this.state;
    const days=this.comparable(s?.days??[]);
    if(s?.live&&s.live.date>(days.at(-1)?.date??''))days.push(comparison(allShare(this.root),s.live));
    const last=days.at(-1);
    const opening=s?.opening?.revision===s?.revision&&!s?.live?s?.opening:undefined;
    const through=s?.replayThrough;
    const first=through?days.find(d=>d.date>through):undefined;
    const joined=first?.date??(s?localTime(new Date(s.created)).slice(0,10):'');
    // The creation date is still open until its first settlement. Never invent a return for the seam.
    const gap=through?replayGap(first?calendar:calendar.filter(date=>date<joined),through,joined,first?.date):undefined;
    const partial=first?.omissions.some(o=>!o.code&&o.reason.includes('部分交易时段'))?first.date:undefined;
    let peak=initial,dd=0,previousHolding=-1,activeCount=0,peakWeight=-1,peakDate='',many='';
    const compact=days.map((d,i)=>{
      const value=d.equity;
      if(value!==null){peak=Math.max(peak,value);dd=Math.max(dd,1-value/peak);}
      const weight=value&&d.positions.every(r=>Number.isFinite(r.close))?
        Math.round(d.positions.reduce((v,r)=>v+r.shares*r.close,0)/value*1000)/10:null;
      if(d.positions.length){
        previousHolding=i;
        if(d.positions.length>1)many=d.date;
        if(weight!==null&&weight>peakWeight&&d.date.slice(0,4)===last?.date.slice(0,4)){
          peakWeight=weight;peakDate=d.date;
        }
      }
      activeCount+=d.trades.length;
      const points=d.benchmark??null;
      return [d.date,value,points,weight,d.positions.length,i+(gap&&d.date>gap.to?gap.count:0)] as const;
    });
    const indices=new Set<number>();
    if(!full&&days.length>240){
      for(let i=0;i<days.length;i+=12){
        let lo=i,hi=i,ref=i;
        for(let j=i;j<Math.min(days.length,i+12);j++){
          const d=days[j]!,prior=days[j-1];
          if(d.date===gap?.resume||d.equity===null||d.benchmark==null||!!prior?.positions.length!==!!d.positions.length){
            if(prior)indices.add(j-1);indices.add(j);
          }
          if((d.equity??Infinity)<(days[lo]!.equity??Infinity))lo=j;
          if((d.equity??0)>(days[hi]!.equity??0))hi=j;
          const base=compact[i]![2]??0;
          if(Math.abs((compact[j]![2]??base)-base)>Math.abs((compact[ref]![2]??base)-base))ref=j;
        }
        indices.add(lo);indices.add(hi);indices.add(ref);
      }
      indices.add(0);indices.add(days.length-1);
    }
    const ratio=(base:number|null|undefined)=>last?.equity==null||!base?null:Math.abs(last.equity-base)<.005?0:last.equity/base-1;
    const now=new Date((last?.date??'1970-01-01')+'T00:00:00Z');
    const prevMonth=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),0));
    prevMonth.setUTCDate(Math.min(prevMonth.getUTCDate(),now.getUTCDate()));
    const cutoff=prevMonth.toISOString().slice(0,10);
    const pending=opening?.orders??last?.pending??[];
    const previous=days.at(-2),monthBase=days.findLast(d=>d.date<=cutoff),yearBase=days.findLast(d=>d.date.slice(0,4)<(last?.date.slice(0,4)??''));
    const spansGap=(base:FundDay|undefined)=>!!gap?.resume&&(!base||base.date<gap.resume);
    return {initial,benchmarkCode:MARKET_CODE,...(gap?{gap}:{}),...(partial?{partial}:{}),...(s?.minutePending?{minutePending:true}:{}),status:s?.status??'new',version:s?.version,days:days.length,through:s?.replayThrough,
      ...summarizePerformance(last,days),note:s?.note,drawdown:days.length&&days.every(d=>d.equity!=null)?dd:null,
      daily:spansGap(previous)?null:ratio(previous?previous.equity:initial),month:spansGap(monthBase)?null:ratio(monthBase?monthBase.equity:initial),ytd:spansGap(yearBase)?null:ratio(yearBase?yearBase.equity:initial),
      trades:activeCount,lastHeld:days[previousHolding]?.date,many,peakDate,since:previousHolding>=0?days[previousHolding+1]?.date:undefined,
      absent:last?days.length-previousHolding-1:0,liveAsOf:s?.live?.generated,
      series:indices.size?compact.filter((_,i)=>indices.has(i)):compact,
      changes:s?.ruleTransitions?.map(t=>t.effectiveDay)??[],
      last:last?{date:last.date,equity:last.equity,cash:last.cash,gaps:last.gaps,
        receivable:last.receivables?.reduce((sum,a)=>sum+a.amount,0)??0,
        positions:last.positions.map(({code,name,shares,cost,close,trend,bought,lockedDistributions})=>
          ({code,name,shares,cost,close,trend,bought,lockedDistributions})),
        pending:pending.map(({code,name,side,signal,budget,reason})=>({code,name,side,signal,budget,reason})),
        next:opening?.date,review:last.review.slice(0,3)}:null};
  }
  // Use the settled frame as the signal source until the next settlement. Inventory
  // and orders still follow the latest intraday account. No deep journal or model review.
  annualObservation(){
    if(!this.config?.turnaround)return;
    const since=this.state?.ruleTransitions?.at(-1)?.effectiveDay??'';
    const frame=this.state?.days.findLast(d=>d.date>=since&&d.selectionWatch!==undefined);
    if(frame?.selectionWatch)return {date:frame.date,stocks:frame.selectionWatch};
    // New clones can start between two month ends. Reuse their own verified replay.
    const through=this.state?.replayThrough;
    if(!through||through<since)return;
    const archive=this.menuHistory();
    const date=archive?.dates.find(d=>d<=through&&d>=since&&Date.parse(through)-Date.parse(d)<=45*86400000&&archive.hasSignals(d)&&
      archive.read(d)?.stocks.some(x=>x.evidence?.mechanicalMetrics?.turn===1));
    if(date&&archive){
      const board=archive.read(date);
      if(board?.coverage.status==='complete'&&!isResearchBoard(board))return {date,stocks:board.stocks};
    }
  }
  workbenchRevision(){
    this.checkLedger();
    const s=this.state;
    return [s?.id,s?.revision,s?.changed,s?.days.at(-1)?.date,s?.live?.generated,s?.opening?.date,
      s?.opening?.at,s?.version,s?.status,this.diskStamp].join('/');
  }
  workbenchContext(){
    this.checkLedger();
    const s=this.state;
    const days=s?.days??[];
    return {days:s?.valuations?days.map(d=>withValuation(d,s.valuations)):days,live:s?.live,prior:s?.minuteEnd,transitions:s?.ruleTransitions,minute:s?.live&&this.observedMinute?.day===s.live?this.observedMinute.readings:undefined};
  }
  private observedMinute?:{day:FundDay;readings:import('./morning.js').MorningReadings};
  workbenchSelection(mode:'summary'|'selection'|'trades'='selection'){
    this.checkLedger();
    const s=this.state,closed=s?.days.at(-1),active=s?.live??(closed&&withValuation(closed,s?.valuations));
    const pending=s?.opening&&s.opening.revision===s.revision&&!s.live?s.opening.orders:active?.pending??[];
    const days=s?.days??[];
    const ledger=mode==='summary'?[]:s?.live?[...days,s.live]:days;
    const trades=ledger.flatMap(d=>d.trades).reverse();
    return {id:s?.id,version:s?.version,...(s?.replayThrough?{replayThrough:s.replayThrough}:{}),
      last:active?{date:(closed??active).date,snapshot:closed?.snapshot,
        ...(closed?.rotation&&closed.selectionWatch?{rotationScreen:{stocks:closed.selectionWatch,picks:closed.decision?.candidateCodes??[]}}:{}),
        evidence:closed?.evidence??[],positions:active.positions,pending}:null,
      trades:mode==='trades'?trades.map(orderBasisReader(ledger,s?.opening)):trades};
  }
  workbenchDistributions(){
    this.checkLedger();
    const s=this.state;
    return [...(s?.days??[]).flatMap(day=>day.corporateActions??[]),...s?.live?.corporateActions??[]].reverse();
  }
  workbenchDay(date:string){
    this.checkLedger();
    const s=this.state;
    const raw=s?.live?.date===date?s.live:s?.days.find(d=>d.date===date);
    if(!raw)return null;
    const valued=withValuation(raw,s?.valuations);
    const {equity,cash,positions,trades,gaps,review}=valued;
    const activity=[...new Set([...dayActivity(raw,this.menuHistory()),...dayNotes(valued)])];
    return {date,equity,cash,gaps,review,activity,positions:positions.map(({code,name,cost,shares,close,trend,bought,lockedDistributions})=>
      ({code,name,cost,shares,close,trend,bought,lockedDistributions})),trades};
  }
  omissionHistory(date?:string,names:Readonly<Record<string,string>>={}){
    this.checkLedger();
    const days=this.state?.days??[];
    const day=date?days.find(row=>row.date===date):undefined;
    return {dates:days.filter(day=>day.omissions.some(stockAssessment)).map(day=>day.date).reverse(),
      records:day?namedOmissions(day,names).filter(stockAssessment):[]};
  }
  reviewForDate(date:string){
    this.checkLedger();
    const day=this.state?.days.find(item=>item.date===date);
    if(!day)return null;
    const reviewed=withValuation(day,this.state?.valuations);
    return {date,lines:reviewed.review,...(reviewed.closeReview?{details:reviewed.closeReview}:{})};
  }
  decisionEvidence(date?:string,id?:string){
    this.checkLedger();
    const s=this.state;
    const matches=(decision:FundDecision|undefined)=>!!decision&&(!id||decision.id===id)
      &&(!date||decision.signalDate===date||decision.targetDay===date);
    const current=[s?.opening?.decision,...(s?.opening?.earlierDecisions??[]).slice().reverse(),
      s?.live?.decision,...(s?.live?.earlierOpeningDecisions??[]).slice().reverse()].find(matches);
    if(current)return current;
    for(let index=(s?.days.length??0)-1;index>=0;index--){
      const day=s!.days[index]!;
      if(matches(day.decision))return day.decision;
      const previous=day.earlierOpeningDecisions?.findLast(matches);
      if(previous)return previous;
    }
    return undefined;
  }
  context(question:string){
    try{this.checkLedger();}
    catch{return '本机模拟账本待核，无法引用持仓、计划或成交记录。';}
    const codes=[...question.matchAll(/\d{6}/g)].map(m=>m[0]),date=question.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    const relevant=(r:{code:string})=>codes.some(code=>r.code.startsWith(code));
    const state=this.state,days=(state?.days??[]).map(day=>withValuation(day,state?.valuations));
    const withBasis = orderBasisReader(state?.live ? [...days, state.live] : days, state?.opening);
    const trim=({decision,...d}:FundDay)=>{
      // Keep the archived order books and compressed selections out of conversational context.
      delete d.earlierOpeningDecisions;delete d.minuteMatch;delete d.minuteSelection;
      return {...d,...(decision?{decisionId:decision.id}:{}),
        evidence:d.evidence.filter(relevant).slice(0,8),omissions:d.omissions.filter(relevant),
        pending:d.pending.map(withBasis),
        trades:d.trades.filter(t=>!codes.length||relevant(t)).map(withBasis)};
    };
    let last=state?.live??days.at(-1);
    if(last&&!state?.live&&state?.opening?.closeRetry&&state.opening.revision===state.revision){
      last=structuredClone(last);
      applyOpening(last,state.opening);
    }
    const records=days.filter(d=>date?d.date===date:[...d.trades,...d.pending,...d.omissions].some(relevant)).slice(-6);
    return '本机模拟账本。按信号日和实际成交分别解释。策略条件以 strategyBasis.checks 为准。reason 是原始委托理由，可能含模型解读，不能当作策略条件。缺少原始条件时明确说明，勿推测。'+JSON.stringify({
      research:this.research().entries.slice(-10),version:this.state?.version,latest:last&&(!date||last.date<=date)?trim(last):null,records:records.map(trim)});
  }
  private async prepareOpening(s:State,calendar:readonly string[],now:()=>Date,reference:string,session:string,load:OpeningBoard|undefined,
    plan:Planner,valid:()=>boolean,historical?:HistoricalOpeningBoard){
    if(s.status!=='running'||s.live)return;
    const transition=s.ruleTransitions?.at(-1);
    if(s.opening?.date===session&&transition?.effectiveDay===session&&s.opening.at<transition.at)return;
    const prior=s.days.at(-1);
    if(prior&&withValuation(prior,s.valuations).gaps.length)return;
    // A close-allocation retry owns its pending orders until it has finished.
    if(!load&&s.closeRetry)return;
    const previous=s.opening?.date===session&&s.opening.revision===s.revision?s.opening:undefined;
    const previousRetry=!load&&previous?.closeRetry?previous:undefined;
    const untilOpen=()=>Date.parse(session+'T09:29:55+08:00')-+now();
    if(untilOpen()<=0)return;
    const checkpoint=prior?.date===reference?prior.openingEvidence?.consideredThrough:undefined;
    const carryFrom=checkpoint&&localTime(new Date(checkpoint))>=reference+'T09:00'?checkpoint:undefined;
    const stillOpen=()=>valid()&&localTime(now())<session+'T09:30';
    const day=blank(session,prior,s.valuations);
    const composite=usesFilingVote(this.config??{});
    const versionOf=(row:{ruleVersion?:string})=>row.ruleVersion??s.ruleTransitions?.[0]?.from;
    const heldVersions=new Set(day.positions.map(versionOf));
    const earlier=new Map<string,FundStrategy>();
    for(const change of s.ruleTransitions??[]){
      if(change.from!==this.version&&heldVersions.has(change.from)&&usesFilingVote(change.previous))
        earlier.set(change.from,change.previous);
    }
    if(!load&&!earlier.size)return;
    const ready=(board:WaveDay|undefined,version:string|undefined):board is WaveDay=>!!board&&board.date===reference
      &&board.version===version&&board.coverage.status==='complete'&&board.coverage.expected>0
      &&board.coverage.valid>=.95*board.coverage.expected&&board.coverage.valid<=board.coverage.expected
      &&Date.parse(board.generated)>=Date.parse(reference+'T15:00:00+08:00')&&Date.parse(board.generated)<=+now();
    const [rawSnapshot,oldEntries]=await beforeOpening(Promise.all([
      load?.(reference,session,carryFrom).catch(()=>undefined),
      Promise.all([...earlier].map(async ([version,rules])=>{
        const board=await historical?.(rules,reference,session,carryFrom).catch(()=>undefined);
        return [version,ready(board,fundRuleVersions(this.strategyId,rules).boardVersion)?board:undefined] as const;
      })),
    ]),Math.min(25_000,untilOpen()))??[];
    const snapshot=rawSnapshot&&withIndustries(this.root,rawSnapshot,this.config?.execution,now());
    if(!stillOpen()||(load&&!ready(snapshot,this.boardVersion??'earnings-v1')))return;
    const historicalBoards=new Map(oldEntries?.filter((row):row is readonly [string,WaveDay]=>!!row[1]));
    const primary=snapshot??historicalBoards.values().next().value;
    if(!primary)return;
    const published=Date.parse(primary.generated);
    const missingComponents=snapshot?.coverage.componentIssues?.join('、');
    const acceptedOpeningBuys=missingComponents?previous?.orders.filter(order=>order.side==='买入')??[]:[];
    const sales:Order[]=[];
    const saleEvidence:WaveStock[]=[];
    const stockByCode=new Map(snapshot?.stocks.map(stock=>[stock.code,stock]));
    const cancelledBuys=new Set(missingComponents?previous?.cancelledBuys:undefined);
    const cancelledNotes=missingComponents?previous?.omissions.filter(row=>cancelledBuys.has(row.code))??[]:[];
    if(composite)for(const order of [...day.pending,...acceptedOpeningBuys]){
      const version=versionOf(order);
      if(order.side!=='买入'||cancelledBuys.has(order.code)||version&&version!==this.version)continue;
      const reason=exitReason(this.executor,stockByCode.get(order.code),{code:order.code,bought:reference,
        shares:0,cost:0,entry:order.evidence},0);
      if(!reason)continue;
      cancelledBuys.add(order.code);
      cancelledNotes.push({code:order.code,name:order.name,reason:'盘前撤销买入 · '+reason});
    }
    for(const p of day.positions){
      if(day.pending.some(o=>o.code===p.code))continue;
      const version=versionOf(p);
      const oldBoard=version?historicalBoards.get(version):undefined;
      const stock=version&&version!==this.version&&this.executor!=='earnings'
        ?oldBoard?.stocks.find(row=>row.code===p.code):stockByCode.get(p.code);
      const config=version&&version!==this.version?earlier.get(version):this.config;
      const age=calendar.indexOf(reference)-calendar.indexOf(p.bought)+1;
      const reason=exitReason(this.executor,stock,p,0)??holdingVote(config?.composite,stock,{...p},age,reference);
      if(reason&&stock){
        saleEvidence.push(stock);
        sales.push({code:p.code,name:p.name,signal:reference,side:'卖出',reason,
          ...(oldBoard&&version?{ruleVersion:version,ruleSnapshot:digest(oldBoard)}:{}),
          ...(stock.evidence?{evidence:stock.evidence}:{})});
      }else if(missingComponents||version&&earlier.has(version)&&!oldBoard){
        const accepted=previous?.orders.find(order=>order.code===p.code&&order.side==='卖出');
        const evidence=accepted&&previous?.evidence.find(stock=>stock.code===p.code);
        if(accepted&&evidence){sales.push(accepted);saleEvidence.push(evidence);}
      }
    }
    const changed=Date.parse(s.changed);
    const reserved=composite?day.pending.flatMap(({code,budget,reason,side,evidence})=>
      side==='买入'&&budget!==undefined&&!cancelledBuys.has(code)?[{code,budget,reason,...(this.config?.execution&&evidence?.sector?{sector:evidence.sector}:{})}]:[]):[];
    const cash=cent(day.cash-reserved.reduce((sum,row)=>sum+row.budget,0));
    const excluded=new Set([...day.pending.map(o=>o.code),...day.positions.map(p=>p.code)]);
    const retry=s.closeRetry?.target===session&&s.closeRetry.revision===s.revision?s.closeRetry:undefined;
    const retryCodes=new Set(composite?retry?.remaining.map(stock=>stock.code):[]);
    const signals=(missingComponents?[]:snapshot?.stocks??[]).filter(stock=>stock.events.includes('可买入')
      &&!excluded.has(stock.code)
      &&(retryCodes.has(stock.code)||stock.evidence?.announcementId
        &&(!composite||stock.evidence.mechanicalMetrics?.composite_filing_buy===1)
        &&Date.parse(stock.evidence.publishedAt??'')>=changed&&Date.parse(stock.evidence.firstKnownAt??'')<=published));
    const fingerprint=digest({
      revision:s.revision,cash:day.cash,positions:day.positions.map(p=>[p.code,p.shares]),
      signals:signals.map(stock=>[stock.code,stock.evidence?.announcementId,stock.evidence?.sue,stock.evidence?.announcementRank,
        ...(composite?[stock.evidence?.mechanicalMetrics]:[])]),
      sales:sales.map(order=>[order.code,order.reason,...(order.ruleSnapshot?[order.ruleSnapshot]:[])]),
      ...(missingComponents?{missingComponents,accepted:acceptedOpeningBuys.map(order=>order.code)}:{}),
      ...(composite?{reserved,cancelled:[...cancelledBuys]}:{}),
    });
    if(previous?.fingerprint===fingerprint
       &&(!previous.failure||+now()-Date.parse(previous.at)<120_000)){
      if(!previous.failure&&!missingComponents&&published>Date.parse(previous.consideredThrough??previous.at)){
        previous.consideredThrough=primary.generated;
        this.save(s);
      }
      return;
    }
    const boardHash=digest(primary);
    let picks:Allocation=[],failure='',decision:FundDecision|undefined;
    if(signals.length){
      if(this.openingAllocation?.fingerprint!==fingerprint||this.openingAllocation.session!==session){
        const task=allocateFund(plan,{assess:!!this.config?.assessment,date:reference,targetDay:session,phase:'opening',cash,
          controls:controls(this.config?.execution,calendar,session,s.days),
          positions:day.positions,pool:signals,version:this.version,snapshot:boardHash,milliseconds:Math.min(25_000,untilOpen()),now,reserved});
        this.openingAllocation={fingerprint,session,task};
        void task.then(result=>{
          if(result.failure&&this.openingAllocation?.task===task)delete this.openingAllocation;
        });
      }
      ({picks,failure,decision}=await this.openingAllocation.task);
    }
    if(!stillOpen())return;
    const carriedBuys=acceptedOpeningBuys.filter(order=>!cancelledBuys.has(order.code));
    const orders=[...previousRetry?.orders.filter(order=>order.side==='买入')??[],...carriedBuys,...sales];
    const omissions=[...previousRetry?.omissions??[],...cancelledNotes];
    for(const stock of signals){
      const pick=picks.find(p=>p.code===stock.code);
      if(pick&&pick.budget>0)orders.push({code:stock.code,name:stock.name,signal:reference,side:'买入',
        budget:pick.budget,reason:(composite?'盘前复合规则确认':'新财报符合盈利惊喜买入条件')+' · '+pick.reason,
        ...(stock.evidence?{evidence:stock.evidence}:{}),decisionId:decision!.id,
        ...this.buyRuleVersion(s)});
      else omissions.push({code:stock.code,name:stock.name,reason:pick?.reason||failure||'策略排序后未送模型'});
    }
    const previousSales=new Set(previousRetry?.orders.filter(order=>order.side==='卖出').map(order=>order.code));
    const carriedCodes=new Set(carriedBuys.map(order=>order.code));
    const cancellationEvidence=[...cancelledBuys].flatMap(code=>{
      const stock=previous?.cancelledBuys?.includes(code)&&missingComponents
        ?previous.evidence.find(row=>row.code===code):stockByCode.get(code);
      return stock?[stock]:[];
    });
    const evidence=[...previousRetry?.evidence.filter(stock=>!previousSales.has(stock.code))??[],
      ...previous?.evidence.filter(stock=>carriedCodes.has(stock.code))??[],...signals,...saleEvidence,...cancellationEvidence];
    const acceptedDecision=decision??previousRetry?.decision??(carriedBuys.length?previous?.decision:undefined);
    const earlierDecisions=previous?[...previous.earlierDecisions??[],
      ...(previous.decision&&previous.decision.id!==acceptedDecision?.id?[previous.decision]:[])]:[];
    const consideredThrough=failure||missingComponents?previous?.consideredThrough:primary.generated;
    s.opening={date:session,reference,at:now().toISOString(),fingerprint,boardHash,orders,omissions,
       ...(acceptedDecision?{decision:acceptedDecision}:{}),...(previousRetry?{closeRetry:true}:{}),
       ...(earlierDecisions.length?{earlierDecisions}:{}),
       ...(cancelledBuys.size?{cancelledBuys:[...cancelledBuys]}:{}),
       evidence,revision:s.revision,...(failure?{failure}:{}),...(consideredThrough?{consideredThrough}:{})};
    const reason=failure||missingComponents;
    s.note=reason||`${session} 开盘计划 · ${orders.length} 项`;
    this.lastCheck={date:reference,phase:failure?'等待模型':missingComponents?'子规则资料待核':'已核对开盘计划',
      ...(reason?{reason}:{})};
    this.save(s,this.publishSignals?this.openingSignals(s,s.opening):[]);
  }
  private async retryClosingAllocation(s:State,calendar:readonly string[],plan:Planner,now:()=>Date,valid:()=>boolean,modelReady:()=>boolean){
    const retry=s.closeRetry;
    const settled=s.days.at(-1);
    if(!retry||!settled||s.status!=='running'||retry.revision!==s.revision||retry.reference!==settled.date)return;
    const untilOpen=()=>Date.parse(retry.target+'T09:29:55+08:00')-+now();
    if(+now()<retry.retryAt||untilOpen()<=0)return;
    // A disconnected host has not attempted a decision. Preserve the original
    // deadline and reservation so the first eligible tick can resume it.
    if(!modelReady()){
      const reason='宿主未连接，等待补算 '+retry.remaining.length+' 只候选，截止 '+retry.target+' 09:29:55（北京时间）';
      this.lastCheck={date:retry.reference,phase:'等待模型',reason};
      if(s.note!==reason){s.note=reason;this.save(s);}
      return;
    }
    const previous=s.opening?.closeRetry&&s.opening.date===retry.target?s.opening:undefined;
    const reserved=[...settled.pending,...previous?.orders??[]].flatMap(({code,budget,reason,side,evidence})=>
      side==='买入'&&budget!==undefined?[{code,budget,reason,...(this.config?.execution&&evidence?.sector?{sector:evidence.sector}:{})}]:[]);
    const cash=cent(settled.cash-reserved.reduce((sum,pick)=>sum+pick.budget,0));
    // A polling host may need one minute to collect the task before answering.
    // Restore the short pre-open budget as soon as morning preparation starts.
    const untilPrep=Date.parse(retry.target+'T08:30:00+08:00')-+now();
    const retryWindow=untilPrep>25_000?Math.min(120_000,untilPrep):25_000;
    const {picks,decision,failure}=await allocateFund(plan,{assess:!!this.config?.assessment,date:retry.reference,targetDay:retry.target,
      controls:controls(this.config?.execution,calendar,retry.target,s.days),
      phase:'close',cash,positions:settled.positions,pool:retry.remaining,version:this.version,
      snapshot:settled.snapshot,milliseconds:Math.min(retryWindow,untilOpen()),now,reserved});
    if(!valid()||localTime(now())>=retry.target+'T09:30')return;
    const picked=new Map(picks.map(pick=>[pick.code,pick]));
    const orders=[...previous?.orders??[]],omissions=[...previous?.omissions??[]],evidence=[...previous?.evidence??[]];
    for(const stock of retry.remaining){
      const pick=picked.get(stock.code);
      if(!pick)continue;
      evidence.push(stock);
      if(pick.budget>0)orders.push({code:stock.code,name:stock.name,signal:retry.reference,side:'买入',budget:pick.budget,
        decisionId:decision.id,reason:stock.events.filter(e=>this.executor==='zhushenglang'?entry.test(e):e==='可买入').join('、')+' · '+pick.reason,
        ...(stock.evidence?{evidence:stock.evidence}:{}),...this.buyRuleVersion(s)});
      else omissions.push({code:stock.code,name:stock.name,reason:pick.reason});
    }
    const remaining=retry.remaining.filter(stock=>!picked.has(stock.code));
    const at=now();
    s.opening={date:retry.target,reference:retry.reference,at:at.toISOString(),fingerprint:decision.id,
      boardHash:settled.snapshot,revision:s.revision,orders,omissions,evidence,decision,closeRetry:true,
      earlierDecisions:[...previous?.earlierDecisions??[],...previous?.decision?[previous.decision]:[]],
      ...(failure?{failure}:{})};
    if(remaining.length)s.closeRetry={...retry,remaining,attempt:retry.attempt+1,
      retryAt:+at+Math.min(30*60_000,120_000*2**(retry.attempt+1))};
    else delete s.closeRetry;
    s.note=failure||`${retry.target} 开盘计划已补齐`;
    this.lastCheck={date:retry.reference,phase:failure?'等待模型':'已补齐买入决策',...(failure?{reason:failure}:{})};
    this.save(s,this.publishSignals?this.openingSignals(s,s.opening):[]);
  }
  async tick(now:()=>Date,calendar:readonly string[],load:(date:string)=>Promise<WaveDay|undefined>,
    daily:string,quotes:FundQuotes,plan:Planner,allowed:()=>boolean=()=>true,analysis?:(day:FundDay)=>Promise<ReviewInputs>,
    corporateActions?:CompanyActionLookup,openingBoard?:OpeningBoard,
    reviewFocus?:FundStrategy['reviewFocus'],historicalBoard?:(strategy:FundStrategy,date:string)=>Promise<WaveDay|undefined>,
    historicalOpeningBoard?:HistoricalOpeningBoard,mode:'live'|'replay'|'isolated-replay'='live',modelReady:()=>boolean=()=>true,windowBatch?:WindowBatch){
    if(this.config?.intraday)throw Error('盘中经营必须使用分钟时钟和独立盘口检查，不可调用开盘账户');
    if(windowBatch&&(mode==='live'||this.publishSignals))throw Error('历史均价仅用于隔离回放');
    if(!this.active||this.busy)return;
    this.checkLedger();
    const at=now(),stamp=localTime(at),date=stamp.slice(0,10),time=stamp.slice(11);
    const current=this.state!;
    if(this.executor==='rotation'||this.config?.execution?.fixedAllocationPct&&!this.config.assessment)modelReady=()=>true;
    const openingOnly=!!openingBoard&&this.executor==='earnings';
    const pendingValuations=current.days.filter(day=>day.equity===null&&day.gaps.length&&!current.valuations?.[day.date]
      &&day.date+'T15:00'<=stamp&&Date.parse(day.generated)<=+at);
    if(current.days.at(-1)?.date===date&&!openingBoard&&!pendingValuations.length&&!current.closeRetry)return;
    this.busy=true;
    // 隔离回放里既往 FundDay 不再被修改（tick 只会 push 新日），只需浅拷 days 数组，
    // 其余顶层字段（live/opening/valuations 等）照旧深拷贝。省掉随天数平方增长的整本复制。
    let s:State;
    if(this.memoryLedger){
      const {days,...head}=current;
      s=structuredClone(head) as State;
      s.days=days.slice();
    }else s=structuredClone(current);
    const valid=()=>this.state?.revision===s.revision&&allowed();
    if(mode==='live'){
      // Research snapshots may include evidence obtained after the trading cutoff.
      const liveOnly=<A extends unknown[]>(read:(...args:A)=>Promise<WaveDay|undefined>)=>async(...args:A)=>{
        const result=await read(...args);
        return result&&!isResearchBoard(result)?result:undefined;
      };
      load=liveOnly(load);
      if(openingBoard)openingBoard=liveOnly(openingBoard);
      if(historicalBoard)historicalBoard=liveOnly(historicalBoard);
      if(historicalOpeningBoard)historicalOpeningBoard=liveOnly(historicalOpeningBoard);
    }
    if(mode==='live'){
      const run=plan,beforeDispatch=this.dispatchGuard(valid);
      plan=(input,runtime)=>{
        if(!modelReady())throw new AppError(409,'fund_host_missing','宿主未连接');
        if(this.onResearch&&valid()&&!runtime.signal.aborted){
          this.researching={phase:runtime.phase,stocks:input.candidates.map(({code,name})=>({code,name:name||code}))};
          this.onResearch?.();
        }
        return run(input,{...runtime,beforeDispatch});
      };
    }
    try{
      const started=localTime(new Date(s.created)),last=s.days.at(-1);
      if(!valid())return;
      this.recoverValuations(s,daily,at,pendingValuations);
      const retry=s.closeRetry;
      if(retry&&(retry.revision!==s.revision||stamp>=retry.target+'T09:30'
        ||calendar.find(day=>day>retry.reference)!==retry.target)){
        delete s.closeRetry;
        this.save(structuredClone(s));
      }
      if(last?.date===date&&!openingBoard){
        await this.retryClosingAllocation(s,calendar,plan,now,valid,modelReady);
        return;
      }
      const today=calendar.includes(date);
      const prior=calendar.filter(d=>d<date).at(-1);
      // A newly installed manager may calculate today's as-yet unexecuted plan after the close.
      // The original wave contract keeps its established activation cutoff.
      const cutoff=this.executor==='zhushenglang'?'T15:00':'T23:59';
      const closed=calendar.filter(d=>started<d+cutoff&&d>(last?.date??'')&&(d<date||d===date&&time>='15:00'));
      const running=s.status==='running';
      const actionsFor=(day:FundDay,at=now())=>{
        const evidence=corporateActions?.(day.date,observationOn(day.date,at),[...new Set([
          ...s.days.flatMap(row=>row.positions.map(p=>p.code)),...day.positions.map(p=>p.code),
          ...day.pending.map(order=>order.code),...(day.receivables??[]).map(row=>row.action.code),
        ])]);
        return blockUnverifiedActions(day,s.days,evidence&&'issues' in evidence?evidence:{actions:evidence??[],issues:[]});
      };
      for(const d of closed){
        const targetDay=calendar[calendar.indexOf(d)+1];
        const prev=s.days.at(-1),day=s.live?.date===d?s.live:blank(d,prev,s.valuations);
        let board=await load(d).catch(()=>undefined);
        let missingStrategyData=false;
        if(!valid())return;
        if(board&&this.boardVersion&&board.version!==this.boardVersion)
          throw new AppError(409,'strategy_version','策略快照版本与模拟账户不同');
        if(!board||board.date!==d||board.coverage.status!=='complete'||board.coverage.expected<=0
          ||board.coverage.valid>board.coverage.expected||!(board.coverage.valid/board.coverage.expected>=0.95)){
          // A daily observation is required even when buys are monthly or opening-only.
          const beforeTargetOpen=targetDay&&localTime(now())<targetDay+'T09:30';
          // Offline replay has a fixed source set. Keep its priced-only reviews ineligible for returns.
          const pricedReplay=mode!=='live'&&(openingOnly||this.executor==='value'&&
            (!targetDay||targetDay.slice(0,7)===d.slice(0,7)));
          // An incomplete entry screen must not block protecting existing holdings.
          const exitOnly=this.config?.turnaround&&day.positions.length>0&&mode==='live';
          if(!pricedReplay&&!exitOnly&&(d===date||beforeTargetOpen)){
            const note='等待 '+d+' 完整策略数据';
            this.lastCheck={date:d,phase:'等待数据',reason:note};
            if(s.note!==note){s.note=note;this.save(s);}
            return;
          }
          missingStrategyData=true;
          if(this.executor!=='value'||!board||board.date!==d)
            board={date:d,version:this.version,generated:'',coverage:{valid:0,expected:1,status:'missing'},stocks:[],picks:[]};
        }
        if(this.executor!=='rotation')board=withIndustries(this.root,board,this.config?.execution,now());
        if(day!==s.live){
          if(s.opening?.date===d){
            if(s.opening.revision===s.revision)applyOpening(day,s.opening);
            else day.earlierOpeningDecisions=[...s.opening.earlierDecisions??[],...(s.opening.decision?[s.opening.decision]:[])];
            if(day.openingEvidence)delete day.openingEvidence.consideredThrough;
            delete s.opening;
          }
          this.match(day,'',[],now(),false);
        }else if(day.openingWaiting?.length){
          this.matchOrders(day,day.pending.filter(order=>day.openingWaiting?.includes(order.code)),
            '',[],now(),false);
          delete day.openingWaiting;
        }
        delete s.live;
        const actions=actionsFor(day);
        applyCashActions(day,s.days,actions,true);
        const book=day.positions.length?openClosePrices(daily):undefined;
        const archivedVolumes=new Map<string,number>();
        try{
          for(const pos of day.positions){
            const row=book&&readClose(book.select,pos.code,d);
            if(!row&&mode==='isolated-replay'&&pos.close>0&&!actions.some(a=>a.code===pos.code&&a.exDate===d)){
              day.review.push(pos.code+' 缺收盘行情，保留持仓并沿用上次估值，暂停交易');
              continue;
            }
            if(!row||pos.factor&&pos.factor!==row.factor&&!actions.some(a=>a.code===pos.code&&a.exDate===d)){
              day.gaps.push(closePriceGap(pos.code));continue;
            }
            pos.close=row.close;pos.factor=row.factor;
            if(this.executor==='volume'&&pos.entry?.signalHigh!=null&&pos.entry.signalVolume==null){
              const purchase=s.days.find(record=>record.date===pos.bought)?.trades.find(trade=>
                sessionCode(trade.code,d)===pos.code&&trade.side==='买入'&&trade.price!==null);
              if(purchase&&book){
                const bar=readClose(book.select,signalBarCode(pos.code,purchase.signal),purchase.signal);
                if(bar&&bar.factor===pos.entry.factor)archivedVolumes.set(pos.code,bar.volume);
              }
            }
          }
        }finally{book?.db.close();}
        const positionReviews:string[]=[];
        const earlierBoards=new Map<string,WaveDay|undefined>();
        for(const pos of day.positions){
          const ruleVersion=pos.ruleVersion??s.ruleTransitions?.[0]?.from;
          const earlier=ruleVersion&&ruleVersion!==this.version?s.ruleTransitions?.find(row=>row.from===ruleVersion):undefined;
          if(ruleVersion&&ruleVersion!==this.version&&!earlier)
            throw new AppError(409,'fund_rule_history','持仓的原交易规则版本无法读取，已暂停退出判断。');
          let positionBoard:WaveDay|undefined=board;
          let positionConfig=this.config;
          if(earlier){
            if(!earlierBoards.has(earlier.from)){
              const oldBoard=await historicalBoard?.(earlier.previous,d).catch(()=>undefined);
              const expected=fundRuleVersions(this.strategyId,earlier.previous).boardVersion;
              if(!valid())return;
              earlierBoards.set(earlier.from,oldBoard?.date===d&&(!expected||oldBoard.version===expected)
                &&oldBoard.coverage.status==='complete'&&oldBoard.coverage.expected>0
                &&oldBoard.coverage.valid/oldBoard.coverage.expected>=.95?oldBoard:undefined);
            }
            positionBoard=earlierBoards.get(earlier.from);
            positionConfig=earlier.previous;
            if(!positionBoard)positionReviews.push(pos.name+' · 等待原入场版本的策略数据');
          }
          const stock=positionBoard?.stocks.find(x=>x.code===pos.code);
          const annualReview=this.executor==='fscore'&&!positionConfig?.turnaround?reviewFscorePosition(d,stock,pos):undefined;
          if(annualReview){
            pos.fscoreReviewedAt=d;
            positionReviews.push(`${pos.name} 持仓一年复核 · ${annualReview}`);
          }
          const age=calendar.indexOf(d)-calendar.indexOf(pos.bought)+1;
          const componentExit=holdingVote(positionConfig?.composite,stock,pos,age,d);
          const reason=policyExit(positionConfig?.execution,pos,age,!day.gaps.includes(closePriceGap(pos.code)))??
            (this.executor==='zhushenglang'?(stock?.events.includes(exit)?exit:undefined):
            exitReason(this.executor,stock,pos,age,positionConfig?.composite?.maxHoldingSessions??positionConfig?.mechanical?.maxHoldingSessions)
              ??componentExit??(annualReview==='退出'?'持仓一年复核未达入选条件':undefined));
          if(reason&&!day.pending.some(o=>o.code===pos.code))
            day.pending.push({code:pos.code,name:pos.name,signal:d,reason,side:'卖出',
              ...(earlier?{ruleVersion:earlier.from,...(positionBoard?{ruleSnapshot:digest(positionBoard)}:{}),
                ...(stock?.evidence?{evidence:stock.evidence}:{})}:{})});
          const decay=this.executor==='volume'&&volumeDecayed(stock,pos,age,archivedVolumes.get(pos.code));
          if(decay)positionReviews.push(pos.name+' · 连续三个交易日成交量低于信号量三分之一，且未高于信号日高点');
          pos.trend=day.pending.some(o=>o.code===pos.code)?'待退出':decay?'量能衰减观察':
            stock?.main?.ma10_obs_left?'MA10修复观察':stock?.main?.status??'等待核对';
        }
        const isWave=this.executor==='zhushenglang';
        const canRotate=running&&d===date&&!missingStrategyData&&!day.gaps.length&&localTime(new Date(s.changed))<d+cutoff;
        const rotation=this.executor==='rotation'&&board.rotation&&this.config?.execution?
          rotationClose(prev?.rotation,day,board,this.config.execution,canRotate):undefined;
        if(rotation){
          day.rotation=rotation.state;
          board.stocks=rotation.stocks;
          board.picks=rotation.buys.map(b=>b.code);
          day.selectionWatch=rotation.stocks;
          positionReviews.push(...rotation.notes);
          for(const sale of rotation.sells){
            day.pending.push({...sale,side:'卖出',signal:d});
            const held=day.positions.find(h=>h.code===sale.code);
            if(held)held.trend='待退出';
          }
        }else if(this.executor==='rotation'&&prev?.rotation){
          day.rotation=structuredClone(prev.rotation);
          for(const episode of Object.values(day.rotation.episodes))episode.streak=0;
        }
        const signals = isWave?board.stocks.filter(stock=>stock.events.some(event=>entry.test(event))):
          board.stocks.filter(stock=>stock.events.includes('可买入')&&!stock.evidence?.mechanicalMetrics?.reviewOnly);
        const allCandidates=rotation?signals:isWave?candidates(board,day.positions):
          signals.filter(stock=>!day.positions.some(pos=>pos.code===stock.code));
        const snapshot=digest(board);
        const missingComponents=board.coverage.componentIssues?.join('、');
        const eligible=!openingOnly&&!missingStrategyData&&!missingComponents&&running&&d===date
          &&localTime(new Date(s.changed))<d+cutoff&&!day.gaps.length;
        const allocation=eligible&&allCandidates.length?rotation?{
          decision:rotationDecision(rotation,day,snapshot,this.version,now().toISOString(),this.config!.execution!,targetDay),
          picks:rotation.buys,failure:''
        }:await allocateFund(plan,{assess:!!this.config?.assessment,date:d,phase:'close',cash:day.cash,
          controls:controls(this.config?.execution,calendar,targetDay,[...s.days,day]),
          ...(targetDay?{targetDay}:{}),positions:day.positions,pool:allCandidates,version:this.version,snapshot,milliseconds:120_000,now}):undefined;
        const {picks=[],failure=''}=allocation??{};
        if(!valid())return;
        if(allocation){
          if(day.decision)(day.earlierOpeningDecisions??=[]).push(day.decision);
          day.decision=allocation.decision;
        }
        if(failure&&allocation&&targetDay&&localTime(now())<targetDay+'T09:30'){
          const completed=new Set(picks.map(pick=>pick.code));
          s.closeRetry={target:targetDay,reference:d,revision:s.revision,
            remaining:allCandidates.filter(stock=>!completed.has(stock.code)),attempt:0,retryAt:+now()+120_000};
        }
        for(const stock of openingOnly?[]:signals){
          const pick=picks.find(p=>p.code===stock.code);
          if(pick&&pick.budget>0)day.pending.push({code:stock.code,name:stock.name,signal:d,side:'买入',budget:pick.budget,
            decisionId:allocation!.decision.id,
            ...(rotation&&day.positions.some(pos=>pos.code===stock.code)?{increase:true as const}:{}),
            reason:stock.events.filter(e=>isWave?entry.test(e):e==='可买入').join('、')+' · '+pick.reason,
            ...(stock.evidence?{evidence:stock.evidence}:{}),...this.buyRuleVersion(s)});
          else day.omissions.push({code:stock.code,name:stock.name,reason:stock.events.includes(exit)?exit:day.positions.some(p=>p.code===stock.code)?'已持有':
            !stock.price?'缺少有效价格':stock.waveEntryAllowed===false?'实例买入条件未满足或输入待核':
              missingComponents||(!eligible?'暂停、错过信号或估值待核':pick?.reason||failure||'观望')});
        }
        day.generated=now().toISOString();day.snapshot=snapshot;
        if(this.config?.turnaround&&mode==='live'&&!missingStrategyData&&board.coverage.status==='complete'){
          const observed=board.stocks.filter(x=>x.events.includes('观察')||x.events.includes('可买入'));
          if(observed.length||targetDay&&targetDay.slice(0,7)!==day.date.slice(0,7))day.selectionWatch=observed;
        }
        const annotated=new Set(day.evidence.map(stock=>stock.code));
        day.evidence.push(...board.stocks.filter(x=>!annotated.has(x.code)&&(isWave?
          x.events.length||day.positions.some(p=>p.code===x.code):x.events.includes('可买入')||day.positions.some(p=>p.code===x.code))));
        day.equity=day.gaps.length?null:accountEquity(day);
        const valuedHistory=s.days.map(record=>withValuation(record,s.valuations));
        const dataNote=this.executor==='value'?'市场覆盖不足，只复核已有持仓及逐股退出条件。':'该日策略资料缺失，只复核持仓估值及已有计划。';
        day.review=isWave?[...review(day,board,valuedHistory),...positionReviews]:[
          ...day.review,
          ...(missingStrategyData?[]:['观察 '+board.stocks.filter(stock=>stock.events.includes('观察')).length+' 只，可买 '+signals.length+' 只。']),
          '买入计划 '+day.pending.filter(order=>order.side==='买入').length+' 项，待退出 '+day.pending.filter(order=>order.side==='卖出').length+' 项。',
          ...positionReviews,
          ...day.trades.filter(trade=>trade.price===null).map(trade=>trade.name+' · '+trade.status),
        ];
        if(missingStrategyData)day.review.unshift(dataNote);
        day.review.push(...(day.corporateActions??[]).map(event=>event.action.code+' '+(event.stage==='shares-pending'
          ?`送转 ${event.shares} 股待上市`:event.stage==='shares-credited'
          ?`送转 ${event.shares} 股可交易`:(event.stage==='paid'?'到账':'确认应收')+'税前红利 '+event.amount.toFixed(2)+' 元')));
        day.review.push(...(day.companyActionIssues??[]).map(issue=>`${issue.code} · ${issue.reason} · 公告日 ${issue.filingDate}`));
        this.lastCheck={date:d,phase:failure?'等待模型':missingStrategyData?'数据覆盖不足':'收盘已计算',
          ...(failure?{reason:failure}:{})};
        const reviewInputs=analysis?await analysis(day).catch(()=>({} as ReviewInputs)):{};
        if(!valid())return;
        if(reviewInputs.benchmark&&reviewInputs.benchmark>0)day.benchmark=reviewInputs.benchmark;
        if(this.config?.turnaround){
          settleTurnaround(day,valuedHistory,calendar,daily,this.config.turnaround,eligible);
          const count=day.review.findIndex(v=>v.startsWith('买入计划 '));
          if(count>=0)day.review[count]='买入计划 '+day.pending.filter(o=>o.side==='买入').length+' 项，待卖出 '+day.pending.filter(o=>o.side==='卖出').length+' 项。';
        }
        if(this.config?.mechanical?.version==='v17'&&this.config.mechanical.metrics.w17_gate)
          settleSurprise(day,valuedHistory,calendar,board,eligible);
        // Trading keeps the strategy’s original series. Only research and attribution use the public benchmark.
        const prices=allShare(this.root);
        day.closeReview=closeReview(comparison(prices,day),board,valuedHistory.map(d=>comparison(prices,d)),this.executor,this.version,reviewFocus,{...reviewInputs,execution:this.config?.execution,thinkingEnabled:running});
        s.note=failure||(!running?'已暂停交易':day.gaps.length?'估值待核':
          missingStrategyData?'市场覆盖不足 · 已复核持仓':missingComponents||'已完成 '+d+' 结算');
        // Sealed days are immutable in the isolated ledger. Copying every previous decision
        // on each close would turn a multi-year replay into quadratic allocation work.
        s.days.push(day);this.save(this.memoryLedger?{...s,days:s.days.slice()}:structuredClone(s),this.publishSignals
          ?[...this.executionSignals(s,day),...this.settlementSignals(s,day)]:[]);
      }
      const next=calendar.find(d=>d>date);
      const opening=today&&time<'09:30'?date:!today||time>='15:00'?next:undefined;
      const reference=opening===date?prior:today?date:prior;
      if(!openingBoard&&s.closeRetry&&valid())await this.retryClosingAllocation(s,calendar,plan,now,valid,modelReady);
      if((openingBoard||historicalOpeningBoard)&&opening&&reference&&valid()){
        await this.prepareOpening(s,calendar,now,reference,opening,openingBoard,plan,valid,historicalOpeningBoard);
      }
      if(!today||time>='15:00'||!valid())return;
      const lastClose=s.days.at(-1),base=lastClose&&withValuation(lastClose,s.valuations);
      if(time<'09:30'){
        if(s.closeRetry)return;
        const extra=s.opening?.date===date&&s.opening.revision===s.revision?s.opening.orders.length:0;
        const note=time<'08:50'?'等待盘前准备':time<'09:20'?'盘前核对 · 持仓 '+(base?.positions.length??0)+' 只':'等待开盘 · 委托 '+((base?.pending.length??0)+extra)+' 项';
        if(note!==s.note){s.note=note;this.save(s);}return;
      }
      const morningEnd=Date.parse(date+'T11:30:00+08:00');
      const duringBreak=time>'11:30'&&time<'13:00';
      if(duringBreak&&s.live&&!s.live.openingWaiting?.length)return;
      const day=s.live??blank(date,lastClose,s.valuations);
      // A newly approved carry has not been paused. Retain only the immediately
      // preceding session's orders, and only if created before this opening.
      const freshCarry=base&&s.replayThrough===base.date&&prior===base.date&&s.revision===1
        &&s.changed===s.created&&started<date+'T09:30';
      if(!s.live&&base&&!freshCarry&&new Date(s.changed)>new Date(base.generated)){
        for(const o of day.pending.filter(o=>o.side==='买入'))day.omissions.push({code:o.code,name:o.name,reason:'暂停或归档，原买入计划已失效'});
        day.pending=day.pending.filter(o=>o.side==='卖出');
      }
      const openingPlan=!s.live&&s.opening?.date===date&&s.opening.revision===s.revision?s.opening:undefined;
      if(openingPlan)applyOpening(day,openingPlan);
      const startedOpening=!s.live;
      const waiting=startedOpening?day.pending:day.pending.filter(order=>day.openingWaiting?.includes(order.code));
      const openingActive=startedOpening||waiting.length>0;
      const closeExpiredOrders=time>=openingEnd&&waiting.length>0;
      const openingOrders=time<openingEnd&&running?waiting.map(order=>order.code):[];
      const codes=closeExpiredOrders||duringBreak?[]:
        [...new Set([...day.positions.map(position=>position.code),...openingOrders])];
      const openingRemaining=Date.parse(date+'T'+openingEnd+':00+08:00')-+now();
      const wait=waiting.length?Math.min(quoteWaitMs,openingRemaining):quoteWaitMs;
      const request=openingOrders.length?{orders:openingOrders,milliseconds:Math.max(0,wait-50)}:undefined;
      const ticks=windowBatch?windowBatch.bars:codes.length&&wait>0?await beforeOpening(
        Promise.resolve().then(()=>request?quotes(codes,request):quotes(codes)).catch(()=>[]),wait)??[]:[];
      const observed=now(),observedStamp=localTime(observed);
      if(!valid()||observedStamp.slice(0,10)!==date||observedStamp.slice(11)>='15:00')return;
      if(startedOpening&&running&&this.config?.turnaround&&prior&&observedStamp.slice(11)<openingEnd)
        openingTrim(day,prior,ticks);
      const priorTradeCount=day.trades.length;
      if(openingActive){
        const enabled=running&&localTime(new Date(s.changed))<date+'T09:30'
          &&!base?.gaps.some(gap=>!isCompanyActionGap(gap));
        const actions=actionsFor(day,observed);
        const ready=enabled&&observedStamp.slice(11)<openingEnd?waiting.filter(order=>
          day.gaps.includes(companyActionGap(order.code))||ticks.some(t=>t.code===order.code&&readyOpeningQuote(t,date,observed))):waiting;
        if(startedOpening&&waiting.length&&!ready.length){
          this.lastCheck={date,phase:'等待开盘行情',reason:'委托尚未取得有效盘口'};
          return;
        }
        applyCashActions(day,s.days,actions,false);
        this.matchOrders(day,ready,prior??'',ticks,observed,enabled,actions,controls(this.config?.execution,calendar,date,s.days),windowBatch);
        const attempted=new Set(ready.map(order=>order.code));
        const deferred=waiting.filter(order=>!attempted.has(order.code));
        if(deferred.length)day.openingWaiting=deferred.map(order=>order.code);
        else delete day.openingWaiting;
        if(day.openingEvidence&&(!enabled||observedStamp.slice(11)>=openingEnd))delete day.openingEvidence.consideredThrough;
        if(!openingPlan&&s.opening?.date===date)
          day.earlierOpeningDecisions=[...s.opening.earlierDecisions??[],...(s.opening.decision?[s.opening.decision]:[])];
        if(s.opening&&s.opening.date<=date)delete s.opening;
      }
      const sessionStart=date+(observedStamp.slice(11)>='13:00'?'T13:00':'T09:30');
      const repriced=new Set<string>();
      for(const p of day.positions){
        const tick=ticks.find(q=>q.code===p.code);
        const at=Date.parse(tick?.quote_time??'');
        if(tick&&Number.isFinite(tick.price)&&tick.price>0&&at<=+observed&&+observed-at<90_000
          &&(at<=morningEnd||observedStamp.slice(11)>='13:00')
          &&localTime(new Date(at))>=sessionStart){
          p.close=tick.price;repriced.add(p.code);
        }
      }
      // Accept the final morning print on delayed delivery, never replace it with a lunch quote.
      if(!openingActive&&+observed>morningEnd&&observedStamp.slice(11)<'13:00'&&!repriced.size)return;
      day.generated=observed.toISOString();
      const missingPrice=repriced.size<day.positions.length;
      day.equity=base?.gaps.length||day.gaps.length||missingPrice?null:accountEquity(day);
      this.lastCheck=day.openingWaiting?.length?{date,phase:'等待开盘行情',reason:`${day.openingWaiting.length} 笔委托等待有效盘口`}:
        missingPrice?{date,phase:'盘中行情待核',reason:'部分持仓没有有效盘中报价'}:{date,phase:'盘中已核对'};
      s.live=day;s.note=!running?'已暂停交易':day.openingWaiting?.length?`开盘 · ${day.openingWaiting.length} 笔委托等待盘口`:
        missingPrice?'盘中估值待核':'盘中 · '+day.trades.filter(t=>t.price!==null).length+' 笔成交';
      this.save(s,this.publishSignals&&day.trades.length>priorTradeCount?this.executionSignals(s,day,priorTradeCount):[]);
    }finally{
      this.busy=false;
      if(this.researching){
        delete this.researching;
        this.onResearch?.();
      }
    }
  }
}
