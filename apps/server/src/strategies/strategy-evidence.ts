import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { WaveDay } from '../api/protocol.js';
import { localTime } from './fund.js';
import { writeEvidenceFile } from './opening-evidence.js';

export type ValuationRow={code:string;close:number|null;adj_factor:number|null;volume:number|null};
type StrategyEvidence={strategy:string;at:string;closeHash:string;board:WaveDay}
  & ({schema:1}|{schema:2;valuationFileHash:string});
type EarningsOpeningRecord={schema:1;reference:string;session:string;at:string;after:string|null;board:WaveDay};
export type EarningsOpeningEvidence={board:WaveDay;capturedAt:string;hash:string;boardHash:string;origin:'archived'};
const sha=(content:string|Buffer)=>createHash('sha256').update(content).digest('hex');
const validHash=(value:string)=>/^[a-f0-9]{64}$/.test(value);
const zoned=(value:string)=>/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)?Date.parse(value):NaN;
const endOfDay=(day:string)=>Date.parse(day+'T23:59:59.999+08:00');
const afterClose=(day:string,at:number)=>at>=Date.parse(day+'T15:00:00+08:00')&&at<=endOfDay(day);

export function fundEvidenceKey(strategy:string,activeRule?:string){
  return activeRule?strategy+'_rules_'+sha(activeRule):strategy;
}

function dayDirectory(root:string,strategy:string,day:string){
  if(!/^[a-z0-9_]+$/.test(strategy)||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('策略证据标识或日期无效');
  return join(root,strategy,day);
}

export function readValuationRows(daily:string,day:string):ValuationRow[]{
  const db=new DatabaseSync(daily,{readOnly:true});
  try{
    return db.prepare('SELECT code, close, adj_factor, volume FROM bars WHERE date=? ORDER BY code').all(day) as ValuationRow[];
  }finally{db.close();}
}

function valuationDirectory(root:string,day:string){
  return join(root,'.valuations',day);
}

function isResearchBoard(board:WaveDay){
  return board.coverage.researchOnly===true||board.stocks.some(stock=>stock.evidence?.membershipResearchOnly===true);
}

function validEarningsOpening(record:EarningsOpeningRecord,version:string){
  const {reference,session,at,after,board}=record;
  const observed=zoned(at),generated=zoned(board?.generated??'');
  const coverage=board?.coverage;
  return record.schema===1&&reference<session&&generated>=Date.parse(reference+'T15:00:00+08:00')
    &&generated<=observed&&observed<Date.parse(session+'T09:29:55+08:00')
    &&(after===null||(zoned(after)>=Date.parse(reference+'T09:00:00+08:00')
      &&zoned(after)<Date.parse(reference+'T09:30:00+08:00')))
    &&board.date===reference&&board.version===version&&Array.isArray(board.stocks)&&Array.isArray(board.picks)
    &&!!coverage&&coverage.status==='complete'&&coverage.expected>0&&coverage.valid<=coverage.expected
    &&coverage.valid/coverage.expected>=.95&&!isResearchBoard(board);
}

export function captureEarningsOpeningEvidence(root:string,reference:string,session:string,at:Date,
  board:WaveDay,after?:string,strategy='earnings',archiveKey=strategy,version=strategy+'-v1'){
  const directory=dayDirectory(root,archiveKey+'_opening',session);
  const record:EarningsOpeningRecord={schema:1,reference,session,at:at.toISOString(),after:after??null,board};
  if(!validEarningsOpening(record,version))return false;
  writeEvidenceFile(directory,gzipSync(JSON.stringify(record)),'json.gz');
  return true;
}

export function readEarningsOpeningEvidence(root:string,reference:string,session:string,asOf:Date,after?:string,
  strategy='earnings',archiveKey=strategy,version=strategy+'-v1'):EarningsOpeningEvidence|undefined{
  const directory=dayDirectory(root,archiveKey+'_opening',session);
  if(!existsSync(directory))return undefined;
  const choices=new Map<number,{record:EarningsOpeningRecord;hash:string}>();
  for(const file of readdirSync(directory).filter(name=>/^[a-f0-9]{64}\.json\.gz$/.test(name))){
    const content=readFileSync(join(directory,file)),hash=sha(content);
    if(hash!==file.slice(0,64))throw Error(session+' 超预期盘前快照摘要不符');
    const record=JSON.parse(gunzipSync(content,{maxOutputLength:64*1024*1024}).toString('utf8')) as EarningsOpeningRecord;
    if(!record||record.session!==session||!validEarningsOpening(record,version))throw Error(session+' 公告盘前快照档案无效');
    const observed=Date.parse(record.at);
    if(record.reference!==reference||record.after!==(after??null)||observed>+asOf)continue;
    if(choices.has(observed))
      throw Error(session+' 同一时点的超预期盘前快照存在冲突');
    choices.set(observed,{record,hash});
  }
  const chosen=choices.get(Math.max(...choices.keys()));
  if(!chosen)return undefined;
  return {board:chosen.record.board,capturedAt:chosen.record.at,hash:chosen.hash,
    boardHash:sha(JSON.stringify(chosen.record.board)),origin:'archived'};
}

function readArchivedValuation(root:string,day:string,fileHash:string,closeHash:string):ValuationRow[]{
  const file=join(valuationDirectory(root,day),fileHash+'.json.gz');
  if(!existsSync(file))throw Error(day+' 缺少原始收盘估值档案');
  const compressed=readFileSync(file);
  if(sha(compressed)!==fileHash)throw Error(day+' 收盘估值档案文件摘要不符');
  const original=gunzipSync(compressed,{maxOutputLength:8*1024*1024});
  if(sha(original)!==closeHash)throw Error(day+' 收盘估值档案原值摘要不符');
  const rows=JSON.parse(original.toString('utf8')) as ValuationRow[];
  if(!Array.isArray(rows)||!rows.length||rows.some((row,index)=>!row||typeof row.code!=='string'||!row.code
    ||index>0&&row.code<=rows[index-1]!.code
    ||[row.close,row.adj_factor,row.volume].some(value=>value!==null&&!Number.isFinite(value))))
    throw Error(day+' 收盘估值档案数据无效');
  return rows;
}

export function captureStrategyEvidence(root:string,strategy:string,at:Date,board:WaveDay,daily:string){
  const day=localTime(at).slice(0,10);
  if(board.date!==day||!afterClose(day,+at)||board.coverage.status!=='complete'||isResearchBoard(board)||!(board.coverage.expected>0
    &&board.coverage.valid<=board.coverage.expected&&board.coverage.valid/board.coverage.expected>=.95))return;
  const rows=readValuationRows(daily,day);
  if(!rows.length)throw Error(day+' 缺少可核验的收盘日线');
  const original=JSON.stringify(rows);
  const compressed=gzipSync(original);
  const evidence:StrategyEvidence={schema:2,strategy,at:at.toISOString(),closeHash:sha(original),
    valuationFileHash:sha(compressed),board};
  writeEvidenceFile(valuationDirectory(root,day),compressed,'json.gz');
  writeEvidenceFile(dayDirectory(root,strategy,day),gzipSync(JSON.stringify(evidence)),'json.gz');
}

export function readStrategyEvidence(root:string,strategy:string,day:string,daily:string){
  const directory=dayDirectory(root,strategy,day);
  if(!existsSync(directory))return undefined;
  const choices=readdirSync(directory).filter(file=>/^[a-f0-9]{64}\.json\.gz$/.test(file)).map(file=>{
    const content=readFileSync(join(directory,file)),hash=sha(content);
    if(hash!==file.slice(0,64))throw Error(day+' 策略快照摘要不符');
    const record=JSON.parse(gunzipSync(content,{maxOutputLength:64*1024*1024}).toString('utf8')) as StrategyEvidence;
    if(!record||(record.schema!==1&&record.schema!==2)||record.strategy!==strategy||record.board?.date!==day
      ||!afterClose(day,Date.parse(record.at))||!validHash(record.closeHash)
      ||(record.schema===2&&!validHash(record.valuationFileHash))||!Array.isArray(record.board.stocks)||!record.board.coverage
      ||isResearchBoard(record.board))
      throw Error(day+' 策略快照档案无效');
    return {record,hash};
  });
  const first=choices.sort((a,b)=>a.record.at.localeCompare(b.record.at)||a.hash.localeCompare(b.hash))[0];
  if(!first)return undefined;
  if(choices.some(choice=>choice.record.at===first.record.at&&choice.hash!==first.hash))
    throw Error(day+' 同一时点的策略快照存在冲突');
  const {record,hash}=first;
  const valuation=record.schema===2?readArchivedValuation(root,day,record.valuationFileHash,record.closeHash)
    :readValuationRows(daily,day);
  if(record.schema===1&&record.closeHash!==sha(JSON.stringify(valuation)))
    throw Error(day+' 当前收盘日线与原始策略快照的估值依据不一致');
  return {board:record.board,origin:'archived' as const,capturedAt:record.at,hash,
    valuation,valuationHash:record.closeHash};
}
