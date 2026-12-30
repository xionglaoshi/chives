import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {cashAction,type CashAction} from './company-actions.js';
import {historyWindow} from './creation-history.js';
import {minuteScope,type IntradayRule} from '../api/intraday.js';

export type MinuteStock={code:string;prev:number;up:number;lo:number;total:number;floating:number;adv:number;
  age:number|null;hit:number|null;eligible:boolean;off:number;count:number;mark:number|null};
export type TapeHeader={cashActions?:CashAction[];morning?:import('./morning-factors.js').MorningFactors;benchmark?:IntradayRule['benchmark'];benchmarkSha?:string;schema:number;date:string;source:string;estimated:boolean;universe:number;touched:number;
  sealed:number;uncertain:number;market:[number,number,number][];stocks:MinuteStock[];audit:Record<string,number>};
// Native paper trading may start mid-session. Backfilled bars can inform a
// calculation, but only a minute actually observed while enabled may issue an order.
export type Tape=TapeHeader&{bytes:Buffer;sha:string;observed?:Record<string,number[]>};
export type TapeRow={date:string;sha:string;estimated:boolean;rows:number;stocks:number};
export const minuteRoot=(root:string)=>join(root,'runtime','intraday');
export const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const dateFormat=/^\d{4}-\d\d-\d\d$/;
const unzip=promisify(gunzip);
export function inventory(dir:string){
  const days=new Map<string,TapeRow>();
  if(!existsSync(dir))return days;
  for(const name of readdirSync(dir).filter(n=>/^\d{4}-\d\d\.json$/.test(n)).sort()){
    const receipt=JSON.parse(readFileSync(join(dir,name),'utf8'));
    for(const row of receipt.days as TapeRow[]){
      if(!dateFormat.test(row.date)||row.date.slice(0,7)!==name.slice(0,7)||days.has(row.date)||!/^[a-f0-9]{64}$/.test(row.sha))
        throw Error('分钟分片索引异常 '+name);
      if(existsSync(join(dir,row.date+'.bin.gz')))days.set(row.date,row);
    }
  }
  return days;
}
type BenchmarkDay={prev:number;close:number;prices:number[];digest:string};
let cache:{key:string;values:ReadonlyMap<string,BenchmarkDay>}|undefined;
export function csi300(dir:string):ReadonlyMap<string,BenchmarkDay>{
  const file=join(dir,'000300.SH.json');
  const stat=statSync(file,{throwIfNoEntry:false});
  if(!stat)return new Map();
  const key=[file,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join('|');
  if(cache?.key===key)return cache.values;
  const data=JSON.parse(readFileSync(file,'utf8'));
  if(data.schema!==1||data.code!=='000300.SH'||!Array.isArray(data.days))throw Error('沪深300分钟索引无效');
  const values=new Map<string,BenchmarkDay>();
  for(const [date,prev,prices,close,source,digest] of data.days){
    if(!dateFormat.test(date)||values.has(date)||!Number.isSafeInteger(prev)||prev<=0||
       !Number.isSafeInteger(close)||close<=0||typeof source!=='string'||!source.trim()||
       !Array.isArray(prices)||prices.length!==240||prices.some((v:unknown)=>!Number.isSafeInteger(v)||Number(v)<=0)||
       Math.abs(prices[239]-close)>1||sha(JSON.stringify([date,prev,prices,close,source]))!==digest)
      throw Error('沪深300分钟数量、收盘或指纹异常 '+date);
    values.set(date,{prev,close,prices,digest});
  }
  cache={key,values};
  return values;
}
export function withCSI(t:Tape,d:BenchmarkDay):Tape{
  // End-stamped index. The previous close is fixed before the opening auction.
  return {...t,benchmark:'csi300',benchmarkSha:d.digest,
    market:d.prices.map((price,i)=>[571+i+(i>=120?90:0),100*(price/d.prev-1),1])};
}
export function minuteCoverage(dir:string,calendar:readonly string[],through:string,years=3,allowEstimates=false,
                               benchmark:IntradayRule['benchmark']='main-equal'){
  const index=inventory(dir);
  const suitable=(d:string)=>index.has(d)&&(allowEstimates||index.get(d)?.estimated===false);
  const end=calendar.findLast(d=>d<=through&&suitable(d));
  let range:ReturnType<typeof historyWindow>|undefined;
  let issue='';
  if(end){
    try{range=historyWindow(calendar,end,end,years);}
    catch(err){
      if(!(err instanceof Error)||err.message!=='交易日历不足以覆盖所选周期')throw err;
      issue=err.message+'，请先补齐日历。';
    }
  }else if(index.size)issue='没有可用于本次验证的已收盘分钟行情，请检查日历与成交额来源。';
  const dates=range?calendar.filter(d=>d>=range.from&&d<=range.through):[];
  const csi=benchmark==='csi300'?csi300(dir):undefined;
  const missing=dates.filter(d=>!suitable(d)||csi&&!csi.has(d));
  if(csi&&dates.some(d=>!csi.has(d)))issue='沪深300同步分钟数据不足，不能用日线或等权涨幅代替。';
  const tail=end?calendar.filter(d=>d>end&&d<=through):[];
  const estimated=tail.filter(d=>index.get(d)?.estimated).length;
  const unavailable=tail.filter(d=>!index.has(d)).length;
  return {tail:tail.length,estimated,unavailable,from:range?.from??'',through:end??'',days:dates.length,available:dates.length-missing.length,
    ready:dates.length>1&&!missing.length,missing:missing.length,firstGap:missing[0]??'',latest:through,
    issue,scope:minuteScope};
}
export async function readTape(dir:string,row:TapeRow):Promise<Tape>{
  if(!dateFormat.test(row.date))throw Error('分钟日期无效');
  const data=readFileSync(join(dir,row.date+'.bin.gz'));
  if(sha(data)!==row.sha)throw Error('分钟分片指纹不符 '+row.date);
  const raw=await unzip(data,{maxOutputLength:64*1024*1024});
  const cut=raw.indexOf(10);
  const meta=JSON.parse(raw.toString('utf8',0,cut)) as TapeHeader;
  const bytes=raw.subarray(cut+1);
  if(cut<1||meta.schema!==1||meta.date!==row.date||meta.stocks.length!==row.stocks||
    bytes.length!==row.rows*32||typeof meta.estimated!=='boolean'||meta.estimated!==row.estimated||!meta.market.length&&!(meta.benchmark==='csi300'&&meta.stocks.every(s=>s.count<=1)))
    throw Error('分钟分片结构错误 '+row.date);
  const seen=new Set<string>();
  let end=0,sparse=0;
  for(const x of meta.stocks){
    if(!/^(60\d{4}\.SH|00\d{4}\.SZ)$/.test(x.code)||seen.has(x.code)||!Number.isInteger(x.count)||x.count<0||
      x.count>242||x.count&&x.off!==end||x.eligible&&![x.prev,x.up,x.lo,x.total,x.floating,x.adv].every(n=>Number.isFinite(n)&&n>0))
      throw Error('分钟证券或序列无效 '+row.date+' '+x.code);
    // Some sources omit the two empty closing-auction slots, or record a 13:00 uncross.
    // Count missing continuous sessions explicitly instead of interpreting a 239-row day as a gap.
    let regular=0,previous=0;
    for(let i=0;i<x.count;i++){
      const at=bytes.readUInt32LE((x.off+i)*32);
      if(at<=previous||at<570||at>900||at>690&&at<780)throw Error('分钟序列重复或越界 '+row.date+' '+x.code);
      if(at>570&&at<=690||at>780&&at<=897)regular++;
      previous=at;
    }
    if(x.count&&regular<237)sparse++;
    seen.add(x.code);end+=x.count;
  }
  if(end!==row.rows)throw Error('分钟行数不符 '+row.date);
  return {...meta,audit:{...meta.audit,sparse},bytes,sha:row.sha};
}

export function cashCalendar(dir:string,dates:readonly string[]){
  const payouts=new Map<string,CashAction[]>(),file=join(dir,'cash-actions.json');
  if(!existsSync(file))return payouts;
  for(const row of cashAction.array().parse(JSON.parse(readFileSync(file,'utf8')))){
    const i=dates.indexOf(row.exDate);
    if(i<=0)continue;
    const current=payouts.get(row.exDate)??[];
    if(row.id!==row.code+'@'+row.exDate||row.paymentDate!==row.exDate||row.recordDate!==dates[i-1]||
      Date.parse(row.knownAt)>=Date.parse(row.recordDate+'T09:30:00+08:00')||current.some(x=>x.code===row.code)||
      (row.cashForReference??0)>row.cashPerShare)throw Error('现金分派时点或条款待核 '+row.id);
    current.push(row);payouts.set(row.exDate,current);
  }
  return payouts;
}
