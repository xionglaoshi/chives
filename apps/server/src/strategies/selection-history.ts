import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import type {WaveDay,WaveStock} from '../api/protocol.js';
import type {FundStudy} from '../bots/fund-study.js';
import type {FundDay} from './fund.js';

// Only locally settled simulations supply this archive. It is not part of a market package.
// Use an anniversary, not January 1. The historical archive itself never expires.
export function annualWatchStart(date:string){
  const prior=Number(date.slice(0,4))-1;
  return prior+(date.endsWith('-02-29')?'-02-28':date.slice(4));
}
export type SelectionFrame={date:string;size:number;data:string};
type Payload={format:1;accountId:string;through:string;anchor:string;frames:SelectionFrame[]};
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const file='selection-history.json';
export function selectionFrame(board:WaveDay):SelectionFrame{
  // Ignore stocks without a stage event. Store the screened board, never the unfiltered replay input.
  const stocks=board.coverage.status==='complete'?board.stocks.filter(s=>s.first||s.main||s.events.includes("主升浪移出")||s.events.some(event=>['观察','可买入','策略退出'].includes(event))):[];
  const {date,generated,version,coverage}=board;
  const value={date,generated,version,coverage:{status:coverage.status,valid:coverage.valid,expected:coverage.expected},stocks,picks:[]};
  return {date,size:stocks.length,data:gzipSync(JSON.stringify(value),{level:1}).toString('base64')};
}

export function studySelections(study:FundStudy,observations:ReadonlyMap<string,WaveStock[]>=new Map()){
  const byDate=new Map<string,Map<string,WaveStock>>();
  for(const [date,list] of observations){
    if(!study.dates.includes(date))throw Error('观察日期超出模拟范围');
    const rows=new Map<string,WaveStock>();
    for(const s of list){
      if(rows.has(s.code)||!s.code||!s.name||s.evidence?.knownAt&&s.evidence.knownAt>=date)
        throw Error('历史观察重复或依据晚于选股日');
      rows.set(s.code,{...s,events:['观察']});
    }
    byDate.set(date,rows);
  }
  for(const [i,j,score,previous,pct,dd,change] of study.qualified){
    const date=study.dates[i]!,[code,name]=study.symbols[j]!;
    const rows=byDate.get(date)??new Map<string,WaveStock>();
    const row=rows.get(code);
    if(row&&(row.events.includes('可买入')||row.evidence?.fscore!==score||
        Math.abs((row.evidence.pbSectorPct??-1)-pct)>.000001))throw Error('历史观察与入围记录不一致');
    rows.set(code,{code,name,round:0,price:null,change:null,gap:null,volumeRatio:null,...row,events:['观察','可买入'],
      evidence:{...row?.evidence,fscore:score,previousFscore:previous,pbSectorPct:pct,
        mechanicalMetrics:{...row?.evidence?.mechanicalMetrics,dd252:dd,return60:change}}});
    byDate.set(date,rows);
  }
  return study.dates.map(date=>{
    const stocks=[...byDate.get(date)?.values()??[]];
    return selectionFrame({date,version:'study/'+study.primary,generated:date,stocks,picks:[],
      coverage:{status:'complete',valid:stocks.length,expected:stocks.length}});
  });
}

export function saveSelectionHistory(directory:string,accountId:string,history:FundDay[],frames:SelectionFrame[]){
  const end=history.at(-1);
  if(!end||history.length!==frames.length||frames.some((f,i)=>f.date!==history[i]?.date))
    throw Error('历史选股日期与已确认的模拟账本不一致');
  const value:Payload={format:1,accountId,through:end.date,anchor:hash(end),frames};
  writeFileSync(join(directory,file),JSON.stringify({value,hash:hash(value)}),{flag:'wx',mode:0o600,flush:true});
}

export class SelectionHistory{
  readonly dates:string[];
  private readonly index:Map<string,SelectionFrame>;
  private readonly recent=new Map<string,WaveDay>();
  constructor(frames:SelectionFrame[]){
    this.index=new Map(frames.map(f=>[f.date,f]));
    this.dates=[...this.index.keys()].reverse();
  }
  signalDates(through:string){
    return Object.fromEntries([...this.index.values()].filter(f=>f.date<=through&&f.size).map(f=>[f.date,f.size]));
  }
  hasSignals(date:string){return Boolean(this.index.get(date)?.size);}
  read(date:string){
    const frame=this.index.get(date);
    if(!frame)return undefined;
    const cached=this.recent.get(date);
    if(cached)return cached;
    const board=JSON.parse(gunzipSync(Buffer.from(frame.data,'base64'),{maxOutputLength:64*1024*1024}).toString()) as WaveDay;
    if(board.date!==date||!Array.isArray(board.stocks))throw Error('历史选股日期错误');
    if(this.recent.size>=6)this.recent.delete(this.recent.keys().next().value!);
    this.recent.set(date,board);
    return board;
  }
}
export function readSelectionHistory(directory:string,accountId:string,history:FundDay[],through:string){
  const path=join(directory,file);
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat)return undefined;
  if(!stat.isFile())throw Error('历史选股文件异常');
  const {value,hash:expected}=JSON.parse(readFileSync(path,'utf8')) as {value:Payload;hash:string};
  const final=history[value.frames.length-1];
  if(value.format!==1||value.accountId!==accountId||through!==value.through||!final||final.date!==through||
     value.anchor!==hash(final)||value.frames.some((f,i)=>f.date!==history[i]?.date)||expected!==hash(value))
    throw Error('历史选股未通过模拟账本核对');
  const later=history.slice(value.frames.length).flatMap(day=>day.minuteSelection?[day.minuteSelection]:[]);
  return new SelectionHistory([...value.frames,...later]);
}
