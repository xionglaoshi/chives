import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';
import type {StrategyDiagnosis,WaveDay} from '../api/protocol.js';
import {FundStrategyScan,fundExecutor,fundRuleTemplate,fundScanKey,type FundStrategy} from './catalog.js';
import {applyWaveParameters,waveEntryQualification} from './wave-parameters.js';
import {execute,readyOpeningQuote,type Position} from './fund.js';
import {originalOpeningSource} from './fund-execution.js';
import {openingSnapshots, type OpeningEvidence} from './opening-evidence.js';
import {controls,policyExit} from './fund-limits.js';
import {holdingVote,exitReason,reviewFscorePosition} from './operating-rules.js';
import {usesFilingVote} from './composite-strategy.js';
import { isResearchBoard } from './board-origin.js';
import {errorMessage} from '../errors.js';

const kinds=['entry','skip','exit','missing'] as const;
export const fundHistoryCases=z.strictObject({
  format:z.literal(1),
  scenarios:z.array(z.strictObject({
    kind:z.enum(kinds),date:z.iso.date(),code:z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/),
    heldFromSignal:z.iso.date().optional(),
    openingAsOf:z.iso.datetime({offset:true}).optional(),
    openingCheckpoint:z.iso.datetime({offset:true}).optional(),
    heldFromOpeningAsOf:z.iso.datetime({offset:true}).optional(),
    heldFromOpeningCheckpoint:z.iso.datetime({offset:true}).optional(),
  })).length(4).refine(rows=>new Set(rows.map(row=>row.kind)).size===kinds.length,
    '历史案例须各提供一次入场、拒买、退出和缺数').refine(rows=>rows.every(row=>
      (!row.heldFromSignal||row.kind==='exit'&&(row.heldFromSignal<row.date
        ||row.heldFromSignal===row.date&&!!row.heldFromOpeningAsOf&&!row.openingAsOf))&&(!row.heldFromOpeningAsOf||row.heldFromSignal)
      &&(!row.openingCheckpoint||row.openingAsOf)&&(!row.heldFromOpeningCheckpoint||row.heldFromOpeningAsOf)),
    '退出案例须引用更早的入场信号，可引用同日收盘前的盘前入场'),
});
export type FundHistoryCases=z.infer<typeof fundHistoryCases>;

type LoadBoard=(day:string)=>Promise<WaveDay|undefined>;
type CaseBoard=WaveDay|StrategyDiagnosis;
type CasePhase={date:string;openingAsOf?:string|undefined;openingCheckpoint?:string|undefined};
type RecreatePosition=(signal:CasePhase,stock:CaseBoard['stocks'][number],through:CasePhase)=>{
  position:Position; age:number; matchedAt:string; openingHash:string;
};
type LoadCase=(date:string,codes:readonly string[],openingAsOf?:string,openingCheckpoint?:string)=>Promise<CaseBoard|undefined>;
const labels={entry:'入场',skip:'拒买',exit:'退出',missing:'缺数'};
const caseKey=({date,openingAsOf,openingCheckpoint}:CasePhase)=>openingAsOf?`${date}/${openingAsOf}/${openingCheckpoint??''}`:date;
function entryPhaseOf(row:FundHistoryCases['scenarios'][number]):CasePhase|undefined{
  return row.heldFromSignal?{date:row.heldFromSignal,openingAsOf:row.heldFromOpeningAsOf,
    openingCheckpoint:row.heldFromOpeningCheckpoint}:undefined;
}

export async function verifyFundHistoryCases(strategy:FundStrategy,cases:FundHistoryCases,
  load:LoadCase,recreate?:RecreatePosition){
  const executor=fundExecutor(strategy);
  const wave=executor==='zhushenglang';
  const boards=new Map<string,CaseBoard|Error|undefined>();
  const requested=new Map<string,CasePhase&{codes:Set<string>}>();
  for(const row of cases.scenarios){
    const entry=entryPhaseOf(row);
    for(const {date,openingAsOf,openingCheckpoint} of entry?[row,entry]:[row]){
      const key=caseKey({date,openingAsOf,openingCheckpoint});
      const request=requested.get(key)??{date,openingAsOf,openingCheckpoint,codes:new Set<string>()};
      request.codes.add(row.code);
      requested.set(key,request);
    }
  }
  // Cases at the same cutoff share one scan.
  for(const [key,{date,codes,openingAsOf,openingCheckpoint}] of requested){
    try{
      const board=await load(date,[...codes],openingAsOf,openingCheckpoint);
      if(board&&isResearchBoard(board))throw Error('研究补采资料不能用于原时点历史案例，请使用当时可核验的快照');
      boards.set(key,board);
    }
    catch(error){boards.set(key,new Error(errorMessage(error)));}
  }
  function checkedStock(phase:CasePhase,code:string,label:string){
    const {date,openingAsOf}=phase;
    const board=boards.get(caseKey(phase));
    if(board instanceof Error)throw Error(label+'：'+board.message);
    if(!board?.coverage||(!openingAsOf&&board.date!==date))
      throw Error(label+'：缺少该日可核对的本机原时点快照');
    if('generated' in board){
      const generated=Date.parse(board.generated);
      const endOfDay=Date.parse(date+'T00:00:00+08:00')+86_400_000;
      const limit=openingAsOf?Date.parse(openingAsOf)+1:endOfDay;
      if(!(generated>=Date.parse(board.date+'T15:00:00+08:00')&&generated<limit))
        throw Error(label+'：策略快照生成时间超出案例所用窗口');
    }
    const detail='criteria' in board?board.stocks.find(item=>item.code===code):undefined;
    const gap='criteria' in board?board.dataGaps?.find(item=>item.code===code):undefined;
    const stock=detail??board.stocks.find(item=>item.code===code)??(gap?{
      code,name:gap.name,events:[],price:null,change:null,gap:null,volumeRatio:null,round:0,
    }:undefined);
    if(!stock)throw Error(label+'：此证券未出现在快照，无法核对案例');
    const {coverage}=board;
    const openingReady=!openingAsOf||coverage.status==='complete'&&coverage.expected>0
      &&coverage.valid>=.95*coverage.expected&&coverage.valid<=coverage.expected;
    const independent=stock.evidence?.mechanicalMetrics?.composite_exit_without_filing;
    const exit=openingReady&&(wave?stock.events.includes('主升浪移出'):executor!=='earnings'&&stock.events.includes('策略退出')
      &&(independent===undefined||independent===1));
    const filing=stock.evidence;
    const entry=openingReady&&!coverage.componentIssues?.length&&!gap&&!exit&&(wave?waveEntryQualification(stock):stock.events.includes('可买入'))
      &&(!openingAsOf||!!filing?.announcementId&&(!usesFilingVote(strategy)||filing.mechanicalMetrics?.composite_filing_buy===1)
        &&Date.parse(filing.publishedAt??'')<=Date.parse(openingAsOf)
        &&Date.parse(filing.firstKnownAt??'')<=Date.parse(openingAsOf));
    const conditions='criteria' in board&&detail?
      board.criteria.map((criterion,index)=>({stage:criterion.stage,label:criterion.label,value:detail.conditionValues[index]})):[];
    const entryChecks=conditions.filter(check=>['买入','股票池'].includes(check.stage));
    const gaps=[
      ...coverage.componentIssues??[],
      ...(!openingReady||coverage.status!=='complete'?[`数据覆盖 ${coverage.valid}/${coverage.expected} 待核`]:[]),
      ...(gap?.reason==='conflicting-daily-bar'?['收盘行情与归档交易状态冲突']:[]),
      ...(stock.price===null?['缺少当日有效收盘日线']:[]),
      ...entryChecks.filter(check=>typeof check.value?.[0]!=='boolean').map(check=>check.label+'待核'),
      ...(stock.entryChecks??[]).filter(check=>['买入','股票池'].includes(check.stage)&&check.passed===null)
        .map(check=>check.label+'待核'),
    ];
    return {board,stock,conditions,exit,entry,gaps:[...new Set(gaps)],openingReady};
  }
  function verifyOne(row:FundHistoryCases['scenarios'][number]){
    const label=labels[row.kind]+' '+row.date+' '+row.code;
    const {board,stock,conditions,gaps,openingReady,...signals}=checkedStock(row,row.code,label);
    const missing=gaps.length!==0;
    let positionExit:{reason:string;matchedAt:string;shares:number;price:number;holdingSessions:number;
      openingHash:string;signalEvidenceHash:string}|undefined;
    const entryPhase=entryPhaseOf(row);
    if(entryPhase){
      if(!openingReady)throw Error(label+'：盘前资料覆盖不足，暂停持仓退出判断');
      const signal=checkedStock(entryPhase,row.code,label+'的入场信号');
      if(!recreate||!signal.entry||signal.gaps.length)throw Error(label+'：缺少策略合格的历史入场信号');
      const {position,age,matchedAt,openingHash}=recreate(entryPhase,signal.stock,row);
      const annualReview=!row.openingAsOf&&executor==='fscore'?reviewFscorePosition(row.date,stock,position):undefined;
      const risk=!row.openingAsOf&&stock.price?policyExit(strategy.execution,{...position,close:stock.price},age,true):undefined;
      const vote=holdingVote(strategy.composite,stock,position,age,row.date);
      const reason=risk??vote??(wave?(signals.exit?'主升浪移出':undefined):exitReason(executor,stock,position,age,
        strategy.composite?.maxHoldingSessions??strategy.mechanical?.maxHoldingSessions)
        ??(annualReview==='退出'?'持仓一年复核未达入选条件':undefined));
      if(!reason||!position.entryPrice)throw Error(label+'：重放持仓后未触发退出');
      positionExit={reason,matchedAt,shares:position.shares,price:position.entryPrice,holdingSessions:age,openingHash,
        signalEvidenceHash:createHash('sha256').update(JSON.stringify([signal.board.version,signal.stock,signal.conditions])).digest('hex')};
    }
    const exit=signals.exit||!!positionExit;
    const entry=!exit&&signals.entry;
    const passed=row.kind==='entry'?entry&&!missing:
      row.kind==='skip'?!entry&&!exit&&!missing:row.kind==='exit'?exit:missing&&!entry&&!exit;
    if(!passed){
      const failed=[...new Set([
        ...conditions.filter(check=>check.stage!=='退出'&&check.value?.[0]===false).map(check=>check.label),
        ...(stock.entryChecks??[]).filter(check=>check.passed===false).map(check=>check.label),
      ])];
      const actual=exit?'已触发退出':entry?'已触发入场':missing?'数据待核':'未触发入场或退出';
      const reasons=gaps.length?gaps:failed;
      throw Error(`${label}：策略案例与实际计算不符（${actual}${reasons.length?'，'+reasons.slice(0,4).join('、'):''}）`);
    }
    return {...row,entry,exit,missing,passed,version:board.version,
      coverage:board.coverage,source:row.openingAsOf?'local-point-in-time-opening-scan' as const:'local-point-in-time-scan' as const,
      ...(row.openingAsOf?{referenceDate:board.date,generated:'generated' in board?board.generated:undefined}:{}),
      ...(positionExit?{positionExit}:{}),
      ...(gaps.length?{dataGaps:gaps}:{}),
      evidenceHash:createHash('sha256').update(JSON.stringify({version:board.version,coverage:board.coverage,stock,conditions,positionExit,
        ...(gaps.length?{gaps}:{})})).digest('hex')};
  }
  const failures:string[]=[];
  const results=cases.scenarios.flatMap(row=>{
    try{return [verifyOne(row)];}
    catch(error){failures.push(errorMessage(error));return [];}
  });
  if(failures.length)throw Error(failures.join('；'));
  return results;
}

export type FundHistoryCaseResults=Awaited<ReturnType<typeof verifyFundHistoryCases>>;

export async function replayInstallHistoryCases(input:{
  strategy:FundStrategy;cases:FundHistoryCases;repoRoot:string;daily:string;closedDates:readonly string[];
  calendar?:readonly string[];now?:Date;
  loadWave:LoadBoard;opening?:(day:string)=>readonly OpeningEvidence[]|undefined;
}){
  const {strategy,cases,repoRoot,daily,closedDates,calendar=closedDates,now=new Date(),loadWave,opening}=input;
  function referenceFor({date,openingAsOf,openingCheckpoint}:CasePhase){
    if(!openingAsOf){
      if(!closedDates.includes(date))throw Error(date+'：历史案例须使用已收盘交易日');
      return date;
    }
    const reference=calendar[calendar.indexOf(date)-1];
    const at=Date.parse(openingAsOf);
    if(fundExecutor(strategy)!=='earnings'&&!usesFilingVote(strategy))throw Error('只有公告策略可验证盘前时点');
    if(!reference||!closedDates.includes(reference)||!(at>=Date.parse(reference+'T15:00:00+08:00')
      &&at<Date.parse(date+'T09:29:55+08:00')&&at<=+now))throw Error(date+'：公告案例须使用已经过的有效盘前时点');
    if(openingCheckpoint){
      const checkpoint=Date.parse(openingCheckpoint);
      if(!(checkpoint>=Date.parse(reference+'T09:00:00+08:00')&&checkpoint<Date.parse(reference+'T09:30:00+08:00')))
        throw Error(date+'：公告检查点须在上一交易日开盘前的 09:00 至 09:30');
    }
    return reference;
  }
  for(const row of cases.scenarios){
    referenceFor(row);
    const entry=entryPhaseOf(row);
    if(entry)referenceFor(entry);
  }
  const recreate:RecreatePosition=(signal,stock,through)=>{
    const prior=referenceFor(signal);
    const entryIndex=calendar.indexOf(prior)+1;
    const date=calendar[entryIndex];
    const label=stock.code+' '+signal.date;
    if(!date||date>through.date||through.openingAsOf&&date===through.date)throw Error(label+'：入场后的有效交易日不足');
    const records=opening?.(date)?.filter(frame=>frame.source===originalOpeningSource);
    if(!records?.length)throw Error(label+'：缺少入场交易日的本机原始开盘盘口');
    const frame=openingSnapshots(date,records).find(frame=>frame.quotes.some(quote=>
      quote.code===stock.code&&readyOpeningQuote(quote,date,frame.at)));
    if(!frame)throw Error(label+'：开盘窗口缺少此股的有效原始盘口');
    const account:Parameters<typeof execute>[0]={date,cash:1_000_000,
      pending:[{code:stock.code,name:stock.name,signal:prior,side:'买入',reason:'创建案例重放',budget:1_000_000,evidence:stock.evidence}],
      positions:[],gaps:[],trades:[]};
    execute(account,prior,frame.quotes,frame.at,true,[],controls(strategy.execution,calendar,date,[]));
    const position=account.positions[0];
    const trade=account.trades[0];
    if(!position||!trade?.quote||trade.price===null)
      throw Error(label+'：原始盘口未形成可复核的模拟买入'+(trade?.status?'（'+trade.status+'）':''));
    return {position:{...position,entryPrice:trade.price},age:through.openingAsOf?0:calendar.indexOf(through.date)-entryIndex+1,
      matchedAt:trade.at,openingHash:createHash('sha256').update(JSON.stringify(trade.quote)).digest('hex')};
  };
  const id='creation_case_fund';
  const fixture={...fundRuleTemplate(strategy),id,botId:id};
  if(fundExecutor(fixture)==='zhushenglang')
    return verifyFundHistoryCases(fixture,cases,async date=>{
      const board=await loadWave(date);
      return board&&applyWaveParameters(board,fixture);
    },recreate);
  const directory=mkdtempSync(join(tmpdir(),'chives-creation-cases-'));
  try{
    const catalog=join(directory,'catalog.json');
    writeFileSync(catalog,JSON.stringify([fixture]),{flag:'wx',mode:0o600});
    const scanner=new FundStrategyScan(repoRoot,daily,catalog,loadWave);
    return await verifyFundHistoryCases(fixture,cases,async (date,codes,openingAsOf,openingCheckpoint)=>{
      const expected=referenceFor({date,openingAsOf,openingCheckpoint});
      const key=fundScanKey(fixture);
      try{
        if(!openingAsOf)return await scanner.diagnose(key,date,codes);
        const board=await scanner.readEarningsOpening(expected,date,new Date(openingAsOf),openingCheckpoint,key,codes);
        return board?.date===expected?board:undefined;
      }
      catch{throw Error(date+'：本机无法计算历史案例，请核对行情和策略输入');}
    },recreate);
  }finally{rmSync(directory,{recursive:true,force:true});}
}
