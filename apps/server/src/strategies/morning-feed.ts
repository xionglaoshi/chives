import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {callGateway,type GatewayOptions} from '../dashboard/gateway.js';
import {fundStrategyPython} from './fund-rule-cases.js';
import {inventory,minuteRoot,readTape,sha,type MinuteStock,type Tape} from './minute-tape.js';
import {checkFactors,type MorningFactors} from './morning-factors.js';
import {rowAt} from './minute-engine.js';
import type {Tick} from './fund-execution.js';

type History=(number|null)[];
export type Ref={industry:string|null;prior:number;asOf:string;adv:number;total:number;floating:number;
  hit:number;age:number|null;history:History;touchDay:string};
type References=Record<string,Ref>;
export type Quote={price:number;prev:number;open:number;high:number;up:number;lo:number;stamp:string};
export type Quotes=Record<string,Quote>;
type Model=MorningFactors['model'];
type Bar={time:string;open:number;high:number;low:number;close:number;volume_shares:number;amount_yuan:number};
export type Row=ReturnType<typeof rowAt>;
type DayContext={refs:References;model:Model;sourceDay:string};
export type Stream={open:Quotes;frames:MorningFactors['frames'];series:Record<string,Row[]>;
  index:Record<number,number>;previous:number;observed:Record<string,number[]>};
const hash=(v:unknown)=>sha(JSON.stringify(v));
export const midnight=(date:string)=>Date.parse(date+'T00:00:00+08:00');
const worker=promisify(execFile);
async function collect<T>(repo:string,action:string,date:string,args:string[]){
  try{
    const {stdout}=await worker(fundStrategyPython(repo),['-B',join(repo,'scripts','morning-live.py'),action,date,...args],
      {cwd:repo,timeout:16000,maxBuffer:4*1024*1024});
    return JSON.parse(stdout) as T;
  }catch{throw Error(action==='quotes'?'盘中主板快照暂缺':'前一交易日行情、股本或行业资料暂缺');}
}

// The deployed monthly model is frozen until a newer, already trained shard is available.
// Never import its historical stock list, orders, same-day outcomes, or peer snapshots.
function trained(repo:string,date:string,prior:string){
  const dir=join(minuteRoot(repo),'momentum');
  let latest:DayContext['model']=null,sourceDay='';
  for(const span of readdirSync(dir).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)).sort()){
    const base=join(dir,span);
    if(!existsSync(join(base,'manifest.json')))continue;
    const manifest:Record<string,string>=JSON.parse(readFileSync(join(base,'manifest.json'),'utf8'));
    const day=Object.keys(manifest).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)&&d<=prior&&d>sourceDay).sort().at(-1);
    if(!day)continue;
    const disk=readFileSync(join(base,day+'.json.gz'));
    if(sha(disk)!==manifest[day])throw Error('早盘模型分片核验失败');
    const f=JSON.parse(gunzipSync(disk,{maxOutputLength:16*1024*1024}).toString());
    if(f.date===day&&f.model?.seal2&&f.model.firstSignal<=day&&day<date){
      latest=f.model;sourceDay=day;
    }
  }
  if(!latest)throw Error('尚无经核对的早盘双评分模型');
  return {model:latest,sourceDay};
}

// Preflight verifies the model without populating the live session cache.
export function checkMorningModel(repo:string,date:string,prior:string){
  trained(repo,date,prior);
}

// Preview only. Do not seed the execution cache with a potentially incomplete closing batch.
export function referencePreview(repo:string,date:string,prior:string){
  return cached(['preview',repo,date,prior].join('|'),300000,()=>collect<Record<string,Partial<Ref>&{missingLimit?:string;missingBar?:string|null}>>(repo,'preview',date,[prior]));
}

async function loadContext(repo:string,date:string,prior:string):Promise<DayContext>{
  const refs=await collect<References>(repo,'reference',date,[prior]);
  const dir=minuteRoot(repo),inputs=inventory(dir);
  const refsByDay=new Set(Object.values(refs).filter(x=>x.touchDay).map(x=>x.touchDay));
  for(const day of refsByDay){
    const file=inputs.get(day);
    if(!file||file.estimated||day>prior)continue;
    const t=await readTape(dir,file);
    for(const s of t.stocks){
      const v=refs[s.code];
      if(!v||v.touchDay!==day||!s.count)continue;
      let first:number|null=null,breaks=0,locked=0,last=0;
      for(let i=0;i<s.count;i++){
        const b=rowAt(t.bytes,(s.off+i)*32);
        if(b.high>=s.up&&first===null)first=b.t;
        if((b.high>=s.up||last>=s.up)&&b.price<s.up)breaks++;
        if(b.price>=s.up)locked++;
        last=b.price;
      }
      if(first!==null)v.history.splice(1,3,first,breaks,locked);
    }
  }
  return {refs,...trained(repo,date,prior)};
}

// Share only immutable market inputs, never a portfolio or a trade decision.
const shared=new Map<string,{expiry:number;request:Promise<unknown>}>();
function cached<T>(key:string,ttl:number,task:()=>Promise<T>){
  const now=Date.now();
  for(const [k,entry] of shared)if(entry.expiry<=now)shared.delete(k);
  const hit=shared.get(key);
  if(hit)return hit.request as Promise<T>;
  const request=task();
  shared.set(key,{expiry:now+ttl,request});
  request.catch(()=>{if(shared.get(key)?.request===request)shared.delete(key);});
  return request;
}
export function sessionContext(repo:string,date:string,prior:string){
  return cached([repo,date,prior].join('|'),86400000,()=>loadContext(repo,date,prior));
}
export function quotes(repo:string,date:string,codes:string[]){
  return cached(repo+'|quotes|'+date+'|'+hash(codes),4000,()=>collect<Quotes>(repo,'quotes',date,codes));
}
export async function currentIndex(gateway:GatewayOptions,date:string,at:number){
  const result=await callGateway<{quotes:Tick[]}>(gateway,'market_quote',{codes:['000300.SH']});
  const q=result.data.quotes.find(v=>v.code==='000300.SH');
  const t=Date.parse(q?.quote_time??''),limit=midnight(date)+at*60000;
  if(result.stale||!q||!(q.price>0&&q.prev_close>0&&t<=Date.now()&&t>=limit-(at===900?0:60000)))
    throw Error('沪深300实时报价尚未更新');
  return q;
}
export function completedBars(bars:Bar[],date:string,at:number){
  const start=midnight(date);
  const out:Row[]=[];
  for(const b of bars){
    const t=(Date.parse(b.time)-start)/60000;
    if(t>at)continue; // upstream sometimes includes the open, still-forming minute
    if(!Number.isInteger(t)||!(t>=571&&t<=690||t>=781&&t<=900)||t<=(out.at(-1)?.t??570)||
       ![b.open,b.high,b.low,b.close,b.amount_yuan].every(Number.isFinite)||!(b.low>0&&b.high>=Math.max(b.open,b.close)&&
       b.low<=Math.min(b.open,b.close))||!Number.isSafeInteger(b.volume_shares)||b.volume_shares<0||
       b.amount_yuan<0||b.volume_shares>0&&b.amount_yuan<=0)throw Error('分钟量价、时点或成交额异常');
    out.push({t,open:b.open,price:b.close,high:b.high,low:b.low,volume:b.volume_shares,amount:b.amount_yuan});
  }
  if(out.at(-1)?.t!==at)throw Error('最新完整分钟尚未到达');
  return out;
}
export function barsAt(gateway:GatewayOptions,code:string,date:string,at:number){
  return cached([gateway.baseUrl,date,code,at].join('|'),55000,async()=>{
    const response=await callGateway<{code:string;bar_time_basis:string;adjust:string;bars:Bar[]}>(gateway,'market_bars',
      {code,interval:'1m',adjust:'none',start:date,end:date,limit:250});
    const b=response.data;
    if(response.stale||b.code!==code||b.bar_time_basis!=='end'||b.adjust!=='none')throw Error('需要未复权、按结束时间标记的真实分钟行情');
    return completedBars(b.bars,date,at);
  });
}

export function peers(refs:References,book:Quotes){
  const group=new Map<string,number[]>(),out:Record<string,History>={};
  let sum=0,count=0,y=0,yn=0,yp=0;
  for(const [code,q] of Object.entries(book)){
    const f=refs[code];
    if(!f)continue;
    const ret=100*(q.price/q.prev-1);
    sum+=ret;count++;
    if(f.age===1){y+=ret;yn++;yp+=Number(ret>0);}
    if(!f.industry)continue;
    const v=group.get(f.industry)??[0,0,0,0,0];
    group.set(f.industry,[v[0]!+1,v[1]!+ret,v[2]!+Number(ret>0),v[3]!+Number(q.price>=q.up),v[4]!+Number(q.high>=q.up)]);
  }
  if(!count||count<.95*Object.keys(refs).length)throw Error('主板同业快照覆盖不足');
  for(const [code,q] of Object.entries(book)){
    const f=refs[code];
    if(!f?.hit)continue;
    const v=group.get(f.industry??''),n=(v?.[0]??0)-1,r=100*(q.price/q.prev-1);
    out[code.slice(0,6)]=[sum/count,yn?y/yn:null,yn?yp/yn:null,n>0?(v![1]!-r)/n:null,
      n>0?(v![2]!-Number(r>0))/n:null,n>=0?v![3]!-Number(q.price>=q.up):null,n>=0?v![4]!-Number(q.high>=q.up):null];
  }
  return out;
}

export function liveTape(date:string,at:number,calendar:readonly string[],ctx:DayContext,stream:Stream){
  const {refs,model}=ctx;
  const stocks:MinuteStock[]=[],history:Record<string,History>={},rows:Row[]=[];
  for(const [code,q] of Object.entries(stream.open)){
    const f=refs[code],series=stream.series[code]??[];
    // The gateway includes the uncross in the first completed bar. The open
    // seeds the gap and breadth only; recording its volume twice biases VWAP.
    const off=rows.length;
    rows.push({t:570,open:q.open,price:q.open,low:q.open,high:q.open,volume:0,amount:0},...series);
    stocks.push({code,off,count:series.length+1,prev:q.prev,up:q.up,lo:q.lo,eligible:!!f?.hit,
      total:f?.total??0,floating:f?.floating??0,adv:f?.adv??0,hit:f?.hit??null,age:f?.age??null,
      mark:at===900?series.at(-1)?.price??null:null});
    if(f?.history)history[code.slice(0,6)]=f.history;
  }
  const bytes=Buffer.alloc(rows.length*32);
  rows.forEach((b,i)=>{
    [b.t,b.open*100,b.high*100,b.low*100,b.price*100,b.volume].forEach((n,j)=>bytes.writeUInt32LE(Math.round(n),i*32+j*4));
    bytes.writeDoubleLE(b.amount,i*32+24);
  });
  const t:Tape={schema:1,date,source:'Chives 数据站与主板快照',estimated:false,benchmark:'csi300',
    universe:Object.keys(refs).length,touched:stocks.length,sealed:stocks.filter(x=>x.age===1).length,uncertain:0,
    audit:{},bytes,stocks,observed:stream.observed,sha:hash([date,stocks,sha(bytes),stream.observed]),
    benchmarkSha:hash([date,stream.previous,stream.index]),
    market:Object.entries(stream.index).map(([m,price])=>[Number(m),100*(price/stream.previous-1),1])};
  t.morning=checkFactors({schema:1,date,prior:calendar[calendar.indexOf(date)-1],marketSha:t.sha,indexSha:t.benchmarkSha,
    stocks:history,model,frames:stream.frames},t,calendar,at);
  return t;
}
