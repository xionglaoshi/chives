import {paperPath,drawEvent,type DrawPath} from './liquidity-dice.js';
import { verifyRotation } from './rotation.js';
import { verifyFixedClose } from './fund-decisions.js';
import { carrySecurity, sessionCode } from './security-transition.js';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WaveDay } from '../api/protocol.js';
import { openingQuoteReceipts, WaveFund, type Planner, type Tick } from './fund.js';
import { type WindowBatch, windowExecutionPolicy, openingExecutionPolicy, originalOpeningSource, verifiedBook } from './fund-execution.js';
import { usesFilingVote } from './composite-strategy.js';
import { readValuationRows, type EarningsOpeningEvidence, type ValuationRow } from './strategy-evidence.js';

import type { CompanyActionLookup } from './company-actions.js';
import { fundScanKey, type FundStrategy } from './catalog.js';
import { openingSnapshots, type OpeningEvidence } from './opening-evidence.js';

export type ReplayBoard={board:WaveDay;origin:'archived';capturedAt:string;hash:string;
  valuation:readonly ValuationRow[];valuationHash:string}
  |{board:WaveDay;origin:'reconstructed'};
type BoardOrigin=ReplayBoard['origin']|'supplied'|'missing';
type OpeningOrigin='archived'|'supplied'|'fixture';
type ReplayOpeningBoard=EarningsOpeningEvidence|{board:WaveDay;origin:'reconstructed'};
export type ReplayValuation={rows:readonly ValuationRow[];hash:string;origin:'archived'|'frozen'};
type EarningsReplayCheck={date:string;reference:string;asOf:string;status:'verified'|'missing'|'partial';orders:number;
  decisionComplete:boolean;
  source:BoardOrigin;capturedAt?:string;hash?:string;boardHash?:string;reason?:string};
export interface ReplayInput {
  scenario?:DrawPath;
  isolateUnavailable?:boolean;
  strictCreation?:boolean;
  verifiedOpeningRisk?:(day:string)=>string|undefined;
  window?: (day:string,codes:readonly string[])=>Promise<WindowBatch>;
  record?:(day:import('./fund.js').FundDay,evidence:unknown,screened:WaveDay|undefined)=>void;
  checkpoint?:()=>Promise<void>;
  repoRoot?:string;
  strategy:string;
  calendar:readonly string[];
  from:string;
  through:string;
  daily:string;
  valuation?:(day:string)=>ReplayValuation|undefined;
  load:(day:string)=>Promise<WaveDay|ReplayBoard|undefined>;
  opening:(day:string)=>OpeningEvidence|readonly OpeningEvidence[]|undefined;
  researchBooks?:(day:string,wanted:ReadonlySet<string>)=>readonly OpeningEvidence[];
  openingOrigin?:(day:string)=>OpeningOrigin;
  earningsOpening?:(reference:string,session:string,asOf:Date,after?:string)=>Promise<WaveDay|ReplayOpeningBoard|undefined>;
  benchmark?:(day:string)=>number|undefined;
  benchmarkSource?:string;
  corporateActions?:CompanyActionLookup;
  configuration?:Pick<FundStrategy,'mechanical'|'composite'|'cadence'|'executor'|'nativeParameters'|'execution'|'assessment'>;
  plan?:Planner;
}

const baseline:Planner=async data=>{
  const eligible=data.candidates.slice(0,Math.max(0,10-data.reserved.length));
  // This is a fixed research benchmark for comparing rules. In live operation,
  // the configured model independently chooses each position and budget.
  const budget=Math.floor(data.cash/Math.max(1,eligible.length));
  return data.candidates.map((row,i)=>({
    code:row.code,budget:i<eligible.length?budget:0,reason:'按规则排序的等金额回放基准',
  }));
};

const dateOnly=/^\d{4}-\d{2}-\d{2}$/;
const timeZoneSuffix=/(?:Z|[+-]\d{2}:\d{2})$/i;
const shenwanWorkbook='https://www.swsresearch.com/swindex/pdf/SwClass2021/StockClassifyUse_stock.xls';
function availableAt(value:string){
  if(dateOnly.test(value))return Date.parse(value+'T23:59:59.999+08:00');
  return timeZoneSuffix.test(value)?Date.parse(value):NaN;
}

function sourceAvailableAt(value:string){
  const stamp=availableAt(value);
  return dateOnly.test(value)?stamp+1:stamp;
}

function validateStockTimes(board:WaveDay,cutoff:number,researchMembership=false){
  const {researchAsOf,membershipObservedAt,membershipSourceUpdateThrough,membershipRevision}=board.coverage;
  const observed=availableAt(membershipObservedAt??'');
  const updated=sourceAvailableAt(membershipSourceUpdateThrough??'');
  const researchLimit=availableAt(researchAsOf??'');
  const membershipVerified=researchMembership&&updated<=cutoff&&cutoff<observed&&observed<=researchLimit
    &&[researchAsOf,membershipObservedAt,membershipSourceUpdateThrough].every(time=>timeZoneSuffix.test(time??''))
    &&observed-cutoff<=7*86_400_000&&/^[a-f0-9]{64}$/.test(membershipRevision??'');
  for(const stock of board.stocks){
    const evidence=stock.evidence;
    const reconstructed=evidence?.membershipResearchOnly===true;
    if(reconstructed&&!(membershipVerified&&evidence.source===shenwanWorkbook&&evidence.knownAt===membershipObservedAt
      &&evidence.revision===membershipRevision&&evidence.membershipSourceUpdateThrough===membershipSourceUpdateThrough))
      throw Error(board.date+' '+stock.code+' 含有当时尚不可用的策略数据：行业原表的研究来源或时点未通过核对');
    const times=[
      reconstructed?undefined:evidence?.knownAt,evidence?.firstKnownAt,evidence?.publishedAt,
      evidence?.industryKnownAt,evidence?.correctionPublishedAt,
      evidence?.profitKnownAt,evidence?.operatingCashFlowKnownAt,evidence?.dividendsKnownAt,
      evidence?.balanceKnownAt,evidence?.financingKnownAt,evidence?.peKnownAt,
      evidence?.valuationKnownAt,evidence?.previousMonthKnownAt,
      ...Object.values(evidence?.earningsCorrections??{}).map(correction=>correction.publishedAt),
    ];
    for(const time of times){
      if(time!=null&&!(sourceAvailableAt(time)<=cutoff))
        throw Error(board.date+' '+stock.code+' 含有当时尚不可用的策略数据');
    }
  }
}

function validateBoard(day:string,board:WaveDay,expectedVersion:string,origin:BoardOrigin,executor:string,capturedAt?:string){
  const close=Date.parse(day+'T15:00:00+08:00'), cutoff=availableAt(day);
  const observed=capturedAt===undefined?cutoff:availableAt(capturedAt);
  const generated=board.generated===day?observed:availableAt(board.generated);
  if(board.date!==day||!(observed>=close&&observed<=cutoff&&generated>=close&&generated<=observed))
    throw Error(day+' 策略快照日期或生成时点超出当日收盘范围');
  if(board.version!==expectedVersion)throw Error(day+' 策略快照版本与回放策略不相符');
  if(board.coverage.researchOnly&&origin!=='reconstructed')throw Error(day+' 研究补采快照须在隔离回放中使用');
  validateStockTimes(board,generated,origin==='reconstructed'&&board.coverage.researchOnly===true&&executor==='sector');
  return new Date(capturedAt===undefined?generated:observed);
}

// Only a price-only scanner can be verified using daily bars and the historical risk panel.
const priceScans=new Set(['turtle','squeeze','pullback','bollinger','spring','gap','nr7','momentum','lowvol','reversal','ma','volume']);
export function auditedClose(day:string,coverage:WaveDay['coverage'],panel:string,opening?:string){
  const c=coverage as typeof coverage & {riskPanelSha256?:string;openingRiskSha256?:string;unavailable?:Record<string,string>;
    originalCoverage?:{expected:number;valid:number};financialCoverage?:{expected:number;valid:number};
    marketValid?:number;marketUnavailable?:number};
  const original=c.originalCoverage;
  const market=c.financialCoverage?c.marketValid:c.valid;
  const missing=c.financialCoverage?c.marketUnavailable:Object.keys(c.unavailable??{}).length;
  if(!market||!Number.isSafeInteger(market)||missing===undefined||!Number.isSafeInteger(missing)||missing<0||
     c.financialCoverage&&(!Number.isSafeInteger(c.financialCoverage.expected)||!(c.financialCoverage.expected>0)||
      c.valid>c.financialCoverage.expected||c.valid<c.financialCoverage.expected*.95))return false;
  // The reader verifies the compressed bytes and checks that this date is on its axis.
  // If two sources contributed, both hashes have to match independently.
  const panelOK=/^[a-f0-9]{64}$/.test(panel)&&panel===c.riskPanelSha256;
  const openingOK=!!opening&&/^[a-f0-9]{64}$/.test(opening)&&opening===c.openingRiskSha256;
  const verified=c.openingRiskSha256===undefined?panelOK:openingOK&&(c.riskPanelSha256===undefined||panelOK);
  const time=availableAt(c.researchAsOf??'');
  return !!c.researchAsOf&&timeZoneSuffix.test(c.researchAsOf)&&c.researchOnly===true&&c.status==='complete'&&time>=Date.parse(day+'T15:00:00+08:00')
    &&time<=Date.parse(day+'T23:59:59.999+08:00')&&verified
    &&!!original&&Number.isSafeInteger(original.expected)&&original.expected>0&&Number.isSafeInteger(c.valid)
    &&c.valid===c.expected&&market>=original.expected*.95&&!!c.unavailable
    &&missing+market===original.expected&&!c.componentIssues?.length;
}

export async function replayFund(input:ReplayInput) {
  if(input.configuration?.assessment&&!input.plan)throw Error('该版本需要模型审查，不能用机械分配替代');
  const days=input.calendar.filter(d=>d>=input.from&&d<=input.through);
  if(!days.length||days[0]!==input.from||days.at(-1)!==input.through)
    throw Error('回放起止须是所给日历中的交易日');
  if(input.calendar.some((day,i)=>i>0&&day<=input.calendar[i-1]!))
    throw Error('交易日历须按时间升序且唯一');
  const directory=mkdtempSync(join(tmpdir(),'chives-fund-replay-'));
  const replayDaily=join(directory,'valuation.sqlite');
  let daily:DatabaseSync|undefined;
  try{
    daily=new DatabaseSync(replayDaily);
    // This valuation mirror is private to one replay and discarded on success or failure.
    // All original market databases and persisted evidence retain their durability settings.
    daily.exec('PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF');
    daily.exec(`CREATE TABLE bars (
      code TEXT NOT NULL,date TEXT NOT NULL,close REAL,adj_factor REAL,volume REAL,
      PRIMARY KEY (code,date)
    )`);
    const insert=daily.prepare('INSERT INTO bars (code,date,close,adj_factor,volume) VALUES (?,?,?,?,?)');
    const account=new WaveFund(input.repoRoot??'',directory,'research',input.strategy,false,input.configuration);
    const scenario=input.scenario??paperPath;
    drawEvent('validate',scenario);
    if(input.strictCreation&&(scenario.path!==paperPath.path||scenario.seed!==paperPath.seed))throw Error('正式验收须使用固定模拟路径');
    account.enableMemoryLedger(scenario);
    account.change('clone',new Date(input.from+'T08:00:00+08:00'));
    const exclusions:{date:string;phase:'open'|'close';code:string;reason:string}[]=[];
    const observations:{date:string;source:string|null;coverage:'verified'|'partial'|'missing';planned:number;unquoted:number;
      origin:OpeningOrigin|'missing'|'window';openingHash?:string;originalBuys:number;originalSells:number;gaps:{code:string;reason:string}[]}[]=[];
    const exits:{return:number;holdingDays:number}[]=[];
    const session=new Map(days.map((day,index)=>[day,index]));
    let empty=0, turnover=0;
    const checks:{date:string;auditedReconstruction?:boolean;priced:boolean;strategyData:boolean;decisionComplete:boolean;planning:string;
      origin:BoardOrigin;capturedAt?:string;hash?:string;valuationHash?:string;valuationOrigin?:'archived'|'frozen'|'current';inputError?:string;
      research?:Record<'researchAsOf'|'membershipObservedAt'|'membershipSourceUpdateThrough'|'membershipRevision',string|null>}[]=[];
    const earningsChecks:EarningsReplayCheck[]=[];
    const executor=input.configuration?.executor??input.strategy;
    let riskHash='';
    const rule=input.configuration?.mechanical;
    const plainPrices=rule?!(rule.version==='v17'&&rule.metrics.w17_gate):priceScans.has(executor);
    const financial=executor==='fscore'&&!rule;
    const auditable=!!(input.isolateUnavailable&&input.record&&input.plan&&!input.configuration?.composite&&
      (plainPrices||financial||executor==='rotation'));
    if(auditable){
      try{
        const panel=join(dirname(dirname(input.daily)),'fund-lab/archive/research-status/daily-risk.npz');
        riskHash=createHash('sha256').update(readFileSync(panel)).digest('hex');
      }catch{/* Missing risk evidence keeps reconstructed results research-only. */}
    }
    const earnings=executor==='earnings'||usesFilingVote(input.configuration??{});
    const version=input.configuration?.composite?.version??input.configuration?.mechanical?.version??'v1';
    const scanKey=executor==='zhushenglang'&&input.configuration?.nativeParameters?input.strategy:
      fundScanKey({...input.configuration,id:input.strategy});
    const expectedVersion=executor==='zhushenglang'&&!input.configuration?.nativeParameters?version:scanKey+'-'+version;
    const skipCloseBuys=executor==='earnings'?async()=>undefined:undefined;
    let settlementStopped: {date:string;reason:string} | undefined;
    let verifiedOpeningOrders=0;
    const isolatedOpens=new Set<string>();
    let priorBlocked=new Set<string>();
    for(const [i,day] of days.entries()){
      // Local daily frames and cached scans can resolve entirely in microtasks. Give the
      // workbench, the cancellation signal and market timers a turn between sessions.
      if(i&&input.strictCreation)await new Promise<void>(resolve=>setImmediate(resolve));
      await input.checkpoint?.();
      const previous=account.replaySnapshot().last;
      const heldAtOpen=carrySecurity(previous?.positions??[],previous?.date,day);
      let orders=carrySecurity(previous?.pending??[],previous?.date,day);
      priorBlocked=new Set([...priorBlocked].map(code=>sessionCode(code,day)));
      if(earnings&&i>0){
        const reference=days[i-1]!;
        const asOf=new Date(day+'T09:29:54+08:00');
        let reason='缺少当时可核验的盘前公告快照';
        let componentIssues:string[]|undefined;
        const provenance:Pick<EarningsReplayCheck,'source'|'capturedAt'|'hash'|'boardHash'>={source:'missing'};
        await account.tick(()=>asOf,input.calendar,async()=>undefined,replayDaily,async()=>[],input.plan??baseline,
          undefined,undefined,input.corporateActions,async(previousDay,session,after)=>{
            try{
              const loaded=await input.earningsOpening?.(previousDay,session,asOf,after);
              if(!loaded)return undefined;
              const bundle='board' in loaded?loaded:undefined;
              let board='board' in loaded?loaded.board:loaded;
              const effective=Date.parse(board.generated);
              const received=bundle?.origin==='archived'?availableAt(bundle.capturedAt):+asOf;
              if(board.date!==reference||board.version!==expectedVersion
                  ||!(effective>=Date.parse(reference+'T15:00:00+08:00')&&effective<=received&&received<=+asOf)){
                reason='公告快照日期或取得时点超出盘前窗口';
                return undefined;
              }
              if(input.isolateUnavailable){
                const detail=board.coverage as WaveDay['coverage']&{unavailable?:Record<string,string>};
                const denied=new Map(Object.entries(detail.unavailable??{}));
                for(const stock of board.stocks){
                  if(priorBlocked.has(stock.code)||stock.evidence?.scope)denied.set(stock.code,'盘前资料不全');
                  try{validateStockTimes({...board,stocks:[stock]},effective);}
                  catch{denied.set(stock.code,'盘前资料时点不可用');}
                }
                for(const [code,reason] of denied){
                  exclusions.push({date:day,phase:'open',code,reason});
                  priorBlocked.add(code);
                }
                board={...board,stocks:board.stocks.filter(s=>!denied.has(s.code)),picks:board.picks.filter(code=>!denied.has(code))};
              }
              validateStockTimes(board,effective);
              componentIssues=board.coverage.componentIssues;
              provenance.source=bundle?.origin??'supplied';
              if(bundle?.origin==='archived'){
                Object.assign(provenance,{capturedAt:bundle.capturedAt,hash:bundle.hash,boardHash:bundle.boardHash});
              }
              return board;
            }catch(error){
              reason=error instanceof Error?error.message:reason;
              return undefined;
            }
          });
        const preopen=account.replaySnapshot();
        const verified=preopen.plannedOpening?.date===day;
        const decision=account.decisionEvidence(day);
        const decisionComplete=verified&&!componentIssues?.length&&(!decision||decision.outcome==='complete');
        orders=carrySecurity(preopen.last?.pending??orders,previous?.date,day);
        const reconstructed=provenance.source==='reconstructed';
        earningsChecks.push({date:day,reference,asOf:asOf.toISOString(),
          status:verified?(reconstructed||!decisionComplete?'partial':'verified'):'missing',orders:orders.length,
          decisionComplete,...provenance,...(verified?(!decisionComplete?{reason:componentIssues?.join('、')||'盘前决策未完成'}:
            reconstructed?{reason:'按当时可见的历史公告重算'}:{}):{reason})});
      }
      // Freeze orders first. A window run never falls back to an order book or vice versa.
      const wanted=new Set([...orders.map(o=>o.code),...heldAtOpen.map(p=>p.code)].filter(c=>!priorBlocked.has(c)));
      const windowBatch=input.window&&i>0?await input.window(day,[...wanted]):undefined;
      if(windowBatch)windowBatch.bars=windowBatch.bars.filter(b=>wanted.has(b.code));
      const opening=input.window?undefined:input.opening(day);
      const openingOrigin=input.openingOrigin?.(day)??'supplied';
      const frames:readonly OpeningEvidence[]=!opening?[]:'source' in opening?[opening]:opening;
      const archived=openingOrigin==='archived'?frames.filter(frame=>frame.source===originalOpeningSource):frames;
      const originalFrames=openingOrigin==='archived'&&input.researchBooks
        ?archived.map(f=>({...f,quotes:f.quotes.filter(q=>wanted.has(q.code))})).filter(f=>f.quotes.length)
        :archived;
      // An unrelated archive print must not suppress the whole research universe.
      // Compare arrival times per symbol. A later archive cannot change an earlier decision.
      const firstSeen=new Map<string,number>();
      for(const frame of originalFrames)for(const q of frame.quotes){
        const at=Date.parse(frame.at);
        if(wanted.has(q.code))firstSeen.set(q.code,Math.min(firstSeen.get(q.code)??Infinity,at));
      }
      const available=!input.window&&(!originalFrames.length||openingOrigin==='archived')
        ?input.researchBooks?.(day,wanted):undefined;
      const research=(available??[]).map(frame=>({...frame,quotes:frame.quotes.filter(q=>
        wanted.has(q.code)&&Date.parse(frame.at)<(firstSeen.get(q.code)??Infinity))})).filter(f=>f.quotes.length);
      const observed=research.length?[...originalFrames,...research]:originalFrames;
      const deadline=new Date(day+'T09:35:00+08:00');
      const snapshots=openingSnapshots(day,observed,wanted);
      const quoted=new Set(snapshots.flatMap(s=>s.quotes.filter(q=>!priorBlocked.has(q.code)&&verifiedBook(q)).map(q=>q.code)));
      verifiedOpeningOrders+=orders.filter(o=>quoted.has(o.code)).length;
      if(i>0){
        for(const snapshot of snapshots)
          await account.tick(()=>snapshot.at,input.calendar,async()=>undefined,replayDaily,async (codes,request)=>
            [...snapshot.quotes,...snapshot.marks.filter(q=>!request?.orders.includes(q.code))]
              .filter(q=>codes.includes(q.code)&&!priorBlocked.has(q.code)),input.plan??baseline,undefined,undefined,input.corporateActions);
        await account.tick(()=>deadline,input.calendar,async()=>undefined,replayDaily,async()=>[],input.plan??baseline,undefined,undefined,input.corporateActions,
          undefined,undefined,undefined,undefined,windowBatch?'isolated-replay':'live',undefined,windowBatch);
      }
      let inputError:string|undefined;
      const loaded=await input.load(day).catch((error:unknown)=>{
        inputError=error instanceof Error?error.message.split('\n')[0]:'读取策略输入失败';
        return undefined;
      });
      const evidence=loaded&&'board' in loaded?loaded:undefined;
      let board=loaded&&'board' in loaded?loaded.board:loaded;
      const archive=evidence?.origin==='archived'?evidence:undefined;
      const origin:BoardOrigin=evidence?.origin??(board?'supplied':'missing');
      const coverage=board?.coverage;
      const source={origin,
        ...(archive?{capturedAt:archive.capturedAt,hash:archive.hash}:{}),
        ...(coverage?.researchOnly?{research:{researchAsOf:coverage.researchAsOf??null,membershipObservedAt:coverage.membershipObservedAt??null,
          membershipSourceUpdateThrough:coverage.membershipSourceUpdateThrough??null,membershipRevision:coverage.membershipRevision??null}}:{}),
        ...(inputError?{inputError}:{})};
      const frozen=input.valuation?.(day);
      let rows=archive?.valuation??frozen?.rows;
      if(!rows&&!input.valuation){
        try{rows=readValuationRows(input.daily,day);}
        catch(error){
          inputError??=error instanceof Error?error.message.split('\n')[0]:'读取估值日线失败';
        }
      }
      // The close is processed only after today's opening. Never use today's
      // final bar to decide whether a previous order could fill this morning.
      const blocked=new Map<string,string>();
      if(input.strictCreation&&board){
        // A date-only generation marker must not widen an earlier intraday cutoff.
        const cutoff=Math.min(availableAt(day),availableAt(board.generated),
          availableAt(archive?.capturedAt??day),availableAt(board.coverage.researchAsOf??day));
        if(!Number.isFinite(cutoff))throw Error(day+' 选股截止时点无效');
        validateStockTimes(board,cutoff);
      }
      if(input.isolateUnavailable&&board){
        const detail=board.coverage as WaveDay['coverage']&{unavailable?:Record<string,string>};
        for(const [code,reason] of Object.entries(detail.unavailable??{}))blocked.set(code,reason);
        const prices=new Map<string,ValuationRow>();
        for(const row of rows??[]){
          if(prices.has(row.code))blocked.set(row.code,'重复估值记录');
          prices.set(row.code,row);
        }
        for(const pos of heldAtOpen){
          const row=prices.get(pos.code);
          if(!row?.close||!row.adj_factor||!row.volume)blocked.set(pos.code,'持仓缺有效量价');
        }
        const observed=new Set<string>();
        for(const stock of board.stocks){
          const row=prices.get(stock.code);
          if(observed.has(stock.code))blocked.set(stock.code,'重复策略记录');
          observed.add(stock.code);
          if(!row||![row.close,row.adj_factor,row.volume,stock.price].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0))
            blocked.set(stock.code,'停牌或缺少有效量价');
          else if(stock.evidence?.scope)blocked.set(stock.code,'策略资料未核实');
          else if(Math.abs(row.close!-stock.price!)>.005)blocked.set(stock.code,'策略价格与估值不符');
          else {
            try{validateStockTimes({...board,stocks:[stock]},availableAt(board.generated===day?day:board.generated),
              origin==='reconstructed'&&detail.researchOnly===true&&executor==='sector');}
            catch{blocked.set(stock.code,'策略资料在当时不可用');}
          }
        }
        for(const [code,reason] of blocked)exclusions.push({date:day,phase:'close',code,reason});
        if(board.rotation&&blocked.size){
          const rotation=structuredClone(board.rotation);
          for(const code of blocked.keys())if(rotation.stocks[code])rotation.stocks[code]!.safe=false;
          // Never promote a different stock to a leader when a selected constituent cannot be verified.
          for(const group of Object.values(rotation.sectors))if(group.picks.some(c=>blocked.has(c)))group.picks=[];
          board={...board,rotation};
        }
        board={...board,stocks:board.stocks.filter(s=>!blocked.has(s.code)),picks:board.picks.filter(code=>!blocked.has(code))};
        rows=[...prices.values()].filter(row=>row.close!=null&&row.close>0&&row.adj_factor!=null&&row.adj_factor>0);
      }
      if(input.strictCreation&&board){
        const issue=board.coverage.componentIssues?.[0];
        if(issue)throw Error(day+' 策略输入缺失：'+issue);
        if(board.coverage.status!=='complete'||!board.coverage.expected||board.coverage.valid<board.coverage.expected*.95)
          throw Error(day+' 选股截面覆盖不足');
        if(board.stocks.some(stock=>stock.evidence?.membershipResearchOnly))
          throw Error(day+' 不可使用事后补录的成分股');
        if(financial)for(const stock of board.stocks){
          const e=stock.evidence;
          if(stock.events.includes('可买入')&&(!e?.knownAt||!e.balanceKnownAt||!e.financingKnownAt||
             !e.industryKnownAt||!e.valuationKnownAt||!Number.isFinite(e.fscore)||!Number.isFinite(e.pbSectorPct)))
            throw Error(day+' 缺少财报、行业或估值可知时点');
        }
      }
      const openingBlocked=priorBlocked;
      priorBlocked=new Set(blocked.keys());
      const settledAt=board?validateBoard(day,board,expectedVersion,origin,executor,archive?.capturedAt):new Date(availableAt(day));
      if(rows?.length){
        daily.exec('BEGIN');
        for(const row of rows)insert.run(row.code,day,row.close,row.adj_factor,row.volume);
        daily.exec('COMMIT');
      }
      await account.tick(()=>settledAt,input.calendar,async date=>date===day?board:undefined,replayDaily,async()=>[],input.plan??baseline,
        undefined,undefined,input.corporateActions,skipCloseBuys,undefined,undefined,undefined,input.isolateUnavailable&&day!==input.through?'isolated-replay':'replay');
      const report=account.replaySnapshot(),settled=report.last;
      if(i>0&&settled?.date===day){
        const attempted=new Set(settled.trades.map(trade=>trade.code+'/'+trade.side));
        const missingReceipts=orders.filter(order=>!attempted.has(order.code+'/'+order.side));
        const gaps=[
          ...settled.trades.filter(trade=>trade.evidenceGap).map(trade=>({code:trade.code,reason:trade.status})),
          ...missingReceipts.map(order=>({code:order.code,reason:'缺少撮合回执'})),
        ];
        let originalBuys=0,originalSells=0;
        if(openingOrigin==='archived'&&originalFrames.length){
          const received=openingQuoteReceipts(day,observed);
          for(const trade of settled.trades){
            if(trade.price===null||!trade.quote)continue;
            if(research.some(f=>Date.parse(f.at)===Date.parse(trade.at)&&
              f.quotes.some(q=>q.code===trade.code&&q.quote_time===trade.quote?.quote_time)))continue;
            if(!received(trade.quote,trade.at))gaps.push({code:trade.code,reason:'成交盘口未与原始档案对上'});
            else if(trade.side==='买入')originalBuys++;
            else originalSells++;
          }
        }
        if(windowBatch)verifiedOpeningOrders+=settled.trades.filter(t=>t.matching?.method===windowExecutionPolicy).length;
        if(input.isolateUnavailable){
          if(!missingReceipts.length&&gaps.every(g=>settled.trades.some(t=>t.code===g.code&&t.price===null&&t.shares===0&&t.evidenceGap)
              &&!settled.trades.some(t=>t.code===g.code&&t.price!==null)))isolatedOpens.add(day);
          for(const gap of gaps)exclusions.push({date:day,phase:'open',code:gap.code,
            reason:openingBlocked.has(gap.code)?'前一交易日资料不可用':gap.reason});
        }
        const planned=settled.trades.length+missingReceipts.length;
        const hasObservedBook=snapshots.some(snapshot=>snapshot.quotes.some(verifiedBook));
        const fingerprints=observed.map(record=>createHash('sha256').update(JSON.stringify(record)).digest('hex')).sort();
        if(windowBatch)fingerprints.push(createHash('sha256').update(JSON.stringify(windowBatch)).digest('hex'));
        const sources=windowBatch?windowBatch.bars.map(b=>b.source):snapshots.flatMap(snapshot=>snapshot.sources);
        observations.push({date:day,source:[...new Set(sources)].join(' · ')||null,
          origin:windowBatch?'window':research?.length?'supplied':observed.length?openingOrigin:'missing',originalBuys,originalSells,
          ...(fingerprints.length?{openingHash:createHash('sha256').update(fingerprints.join('\n')).digest('hex')}:{}),
          coverage:planned?(gaps.length?(gaps.length===planned?'missing':'partial'):'verified'):(hasObservedBook?'verified':'missing'),
          planned,unquoted:gaps.length,gaps});
      }
      if(settled?.date!==day||report.closed!==day){
        settlementStopped={date:day,reason:inputError??report.note??'缺少可结算的策略快照'};
        checks.push({date:day,priced:false,strategyData:false,decisionComplete:false,planning:settlementStopped.reason,...source});
        break;
      }
      const strategyData=settled.closeReview?.checks.find(item=>item.label==='数据覆盖')?.state==='已核对';
      // The account lookup also matches yesterday's order targeting today.
      // Only a decision generated at this close belongs to this signal date.
      const related=account.decisionEvidence(day);
      const decision=related?.phase==='close'&&related.signalDate===day?related:undefined;
      const decisionComplete=!decision||decision.phase!=='close'||decision.signalDate!==day||decision.outcome==='complete';
      const needsDecision=board?.stocks.some(s=>s.events.includes('可买入')&&!settled.positions.some(p=>p.code===s.code));
      const policy=input.configuration?.execution;
      const mechanical=policy?.fixedAllocationPct&&!input.configuration?.assessment;
      const evidenceComplete=executor==='rotation'?!!board?.rotation&&!!policy&&decisionComplete&&
        verifyRotation(previous?.rotation,settled,board,policy):!decision?!needsDecision:decisionComplete&&(
        mechanical?!!board&&verifyFixedClose(decision,settled,board.stocks,policy):
        decision.batches.every(b=>!!b.model&&!!b.receipt?.id&&!!b.receipt.model&&!!b.prompt
          &&b.promptSha256===createHash('sha256').update(b.prompt).digest('hex')&&!b.failure));
      if(input.strictCreation){
        if(inputError||settled.gaps.length)throw Error(day+' '+(inputError||settled.gaps.slice(0,3).join('、')));
        if(!evidenceComplete)throw Error(day+(executor==='rotation'?' 轮动状态或订单核验不一致':mechanical?' 固定仓位预算与订单证据不完整':' 必要的逐日模型决策证据不完整'));
      }
      const auditedReconstruction=origin==='reconstructed'&&auditable&&!!coverage&&auditedClose(day,coverage,riskHash,input.verifiedOpeningRisk?.(day))
        &&!inputError&&!settled.gaps.length&&!!rows?.length&&evidenceComplete;
      checks.push({date:day,...(origin==='reconstructed'?{auditedReconstruction}:{}),priced:settled.equity!==null&&!!rows?.length,strategyData,decisionComplete,
        planning:report.note??'',...source,
        ...(rows?.length?{valuationHash:archive?.valuationHash??frozen?.hash??createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
          valuationOrigin:archive?'archived':frozen?.origin??'current'}:{}),
        ...(inputError?{inputError}:{})});
      if(input.strictCreation&&origin==='reconstructed'&&!auditedReconstruction)
        throw Error(day+' 缺少当时可核验的历史截面、风险来源或模型回执，已提前停止');
      input.record?.(account.settledCopy()!,{loaded,opening,windowBatch,decision,
        ...(related?.phase==='opening'?{openingDecision:related}:{}),valuation:rows},board);
      if(!settled.positions.length)empty++;
      let gross=0;
      for(const trade of settled.trades){
        if(trade.price===null)continue;
        const amount=trade.matching?.gross??trade.price*trade.shares;
        gross+=amount;
        if(trade.side==='买入')continue;
        const opened=trade.openedOn?session.get(trade.openedOn):undefined;
        if(opened===undefined||!(trade.soldCost&&trade.soldCost>0)||trade.realizedPnl===undefined)
          throw Error('回放卖出缺少账本上的建仓日或分摊成本');
        exits.push({return:trade.realizedPnl/trade.soldCost,holdingDays:i-opened});
      }
      if((previous?.equity??report.initial)>0)turnover+=gross/(previous?.equity??report.initial);
    }
    const report=account.report(),end=report.last?.equity,openingCoverage=observations.filter(o=>o.coverage==='verified').length;
    const complete=!settlementStopped&&checks.every(c=>(c.origin!=='reconstructed'||c.auditedReconstruction===true)&&c.priced&&c.strategyData&&c.decisionComplete)
      &&observations.every(o=>!o.planned||o.origin!=='fixture'&&(o.unquoted===0||
        input.isolateUnavailable&&verifiedOpeningOrders>0&&isolatedOpens.has(o.date)))
      &&earningsChecks.every(c=>c.status==='verified');
    const benchmarkCurve=days.flatMap(date=>{
      const close=input.benchmark?.(date);
      return close!==undefined&&Number.isFinite(close)&&close>0?[{date,close}]:[];
    });
    const benchmarkStart=benchmarkCurve.find(point=>point.date===input.from)?.close;
    const benchmarkEnd=benchmarkCurve.find(point=>point.date===input.through)?.close;
    const benchmarkReturn=benchmarkStart&&benchmarkEnd?benchmarkEnd/benchmarkStart-1:null;
    const avg=(values:number[])=>values.reduce((sum,x)=>sum+x,0)/values.length;
    const won=exits.filter(t=>t.return>0),lost=exits.filter(t=>t.return<0);
    return {
      strategy:input.strategy,version:report.version,from:input.from,through:input.through,
      sample:'research',scenario,
      executionPolicy:input.window?windowExecutionPolicy:openingExecutionPolicy,
      allocationPolicy:input.configuration?.assessment?'model_veto_fixed_v1':input.configuration?.execution?.fixedAllocationPct?'fixed_nav_v1':input.plan?'caller-supplied':'top10_equal_budget_baseline',
      complete,settledDays:report.curve.length,requestedDays:days.length,openingCoverage,openingDays:observations.length,
      ...(settlementStopped?{settlementStopped,unprocessedDays:days.filter(day=>day>settlementStopped.date)}:{}),
      metrics:{
        cumulativeReturn:complete&&end!=null?end/report.initial-1:null,
        annualized:complete&&end!=null&&days.length>=2?(end/report.initial)**(252/days.length)-1:null,
        maximumDrawdown:complete?report.drawdown:null,
        benchmarkReturn,excessReturn:complete&&end!=null&&benchmarkReturn!==null?end/report.initial-1-benchmarkReturn:null,
        completedSales:exits.length,winRate:complete&&exits.length?won.length/exits.length:null,
        profitLossRatio:complete&&won.length&&lost.length?avg(won.map(t=>t.return))/-avg(lost.map(t=>t.return)):null,
        expectation:complete&&exits.length?avg(exits.map(t=>t.return)):null,
        averageHoldingSessions:complete&&exits.length?avg(exits.map(t=>t.holdingDays)):null,
        emptyRatio:complete?empty/days.length:null,turnover:complete?turnover:null,
      },
      exclusions,observations,checks,...(earnings?{earningsChecks}:{}),curve:report.curve,trades:report.trades,corporateActions:report.corporateActions,
      benchmark:{code:'H00985',source:input.benchmarkSource??null,valid:benchmarkCurve.length,
        expected:days.length,curve:benchmarkCurve},
    };
  }finally{
    daily?.close();
    rmSync(directory,{recursive:true,force:true});
  }
}
