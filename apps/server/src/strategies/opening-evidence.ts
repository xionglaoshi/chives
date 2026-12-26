import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localTime, type Tick } from './fund.js';
import { OpeningQuoteObservations } from './fund-execution.js';

export type OpeningEvidence = {source:string;at:string;quotes:readonly Tick[]};
const contentHash=(content:string|Buffer)=>createHash('sha256').update(content).digest('hex');

export function writeEvidenceFile(directory:string,data:string|Buffer,extension:'json'|'json.gz'){
  const hash=contentHash(data);
  const file=join(directory,hash+'.'+extension);
  mkdirSync(directory,{recursive:true});
  const temporary=join(directory,'.'+randomUUID()+'.tmp');
  try{
    writeFileSync(temporary,data,{flag:'wx',mode:0o600});
    try{linkSync(temporary,file);}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='EEXIST'||contentHash(readFileSync(file))!==hash)throw error;
    }
  }finally{if(existsSync(temporary))unlinkSync(temporary);}
}

export function captureOpeningEvidence(path:string,at:Date,source:string,quotes:readonly Tick[]) {
  const stamp=localTime(at),day=stamp.slice(0,10),time=stamp.slice(11);
  if(time<'09:30'||time>='09:35'||!quotes.length)return;
  const start=+new Date(day+'T09:30:00+08:00');
  const observed=quotes.filter(quote=>{
    const exchangeTime=Date.parse(quote.quote_time);
    return exchangeTime>=start&&exchangeTime<=+at&&+at-exchangeTime<=60_000;
  });
  if(!observed.length)return;
  const directory=join(path,day);
  const evidence:OpeningEvidence={source,at:at.toISOString(),quotes:observed};
  writeEvidenceFile(directory,JSON.stringify(evidence),'json');
}

export function readOpeningEvidence(path:string,day:string):OpeningEvidence[]|undefined {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('开盘观测日期无效');
  const directory=join(path,day);
  if(!existsSync(directory))return undefined;
  return readdirSync(directory).filter(file=>/^[0-9a-f]{64}\.json$/.test(file)).map(file=>{
    const content=readFileSync(join(directory,file));
    if(contentHash(content)!==file.slice(0,-5))throw Error(day+' 开盘观测文件摘要不符 '+file);
    const record=JSON.parse(content.toString('utf8')) as OpeningEvidence;
    if(!record||typeof record.source!=='string'||typeof record.at!=='string'||!Array.isArray(record.quotes))
      throw Error(day+' 开盘观测记录无效 '+file);
    return record;
  });
}

export function openingSnapshots(day:string,records:readonly OpeningEvidence[],holdings?:ReadonlySet<string>){
  const start=Date.parse(day+'T09:30:00+08:00');
  const cutoff=Date.parse(day+'T09:35:00+08:00');
  const frames=new Map<number,{sources:Set<string>;quotes:Tick[]}>();
  for(const record of records){
    const at=Date.parse(record.at);
    if(!record.source.trim()||!Number.isFinite(at)||at<start||at>=cutoff)
      throw Error(day+' 开盘观测时间或来源无效');
    const frame=frames.get(at)??{sources:new Set<string>(),quotes:[]};
    frames.set(at,frame);
    frame.sources.add(record.source);
    for(const quote of record.quotes){
      const exchangeTime=Date.parse(quote.quote_time);
      if(exchangeTime>=start&&exchangeTime<=at&&at-exchangeTime<=60_000)frame.quotes.push(quote);
    }
  }
  const observations=new OpeningQuoteObservations();
  const seen=new Map<string,Tick>();
  return [...frames].sort(([a],[b])=>a-b).map(([time,frame])=>{
    const quotes=observations.select(frame.quotes);
    const marks:Tick[]=[];
    if(holdings){
      const current=new Set(frame.quotes.map(q=>q.code));
      for(const code of current)seen.delete(code);
      for(const [code,q] of seen){
        if(time-Date.parse(q.quote_time)>60_000||!observations.accepts(q))seen.delete(code);
        else marks.push(q);
      }
      for(const q of quotes)if(holdings.has(q.code)){
        const {order_book,...price}=q;
        seen.set(q.code,price);
      }
    }
    return {at:new Date(time),sources:[...frame.sources],quotes,marks};
  });
}
