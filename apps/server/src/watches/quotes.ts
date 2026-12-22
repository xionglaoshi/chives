import {randomUUID} from 'node:crypto';
import type {FundUsageContext} from '../settings/fund-usage.js';
import { normalizeSymbolCode } from '../symbols.js';
import type { RadarQuoteStatus } from '../api/protocol.js';
import { OpeningQuoteObservations, type Tick } from '../strategies/fund-execution.js';

export type RadarQuote=Tick&{change_pct:number|null;volume_ratio:number|null};
export type QuoteScope=keyof RadarQuoteStatus['scopes'];
type Intent='trade'|'observe';
type Provider=(codes:string[])=>Promise<{stale?:boolean;data:{quotes:RadarQuote[]}}>;
type RestoreOpeningQuotes=(day:string)=>readonly Tick[]|undefined;
type SharedRead={id:string;at:Date;available:boolean};
type Pending={code:string;intent:Intent;beneficiaries:FundUsageContext[];result:Promise<RadarQuote|undefined>;resolve:(quote?:RadarQuote)=>void};
const rank:readonly QuoteScope[]=['order','fund-holding','held','condition','followed','candidate'];
const equityCode=/^\d{6}\.(SH|SZ|BJ)$/;
const usableForMs=60_000;
const cacheForMs=8_000;
const openingWindow=(time:number)=>{
  const day=new Date(time+8*3600_000).toISOString().slice(0,10);
  const start=Date.parse(day+'T09:30:00+08:00');
  return time>=start&&time<start+300_000?{day,start}:undefined;
};

export function collectQuoteScopes(groups:Partial<Record<QuoteScope,readonly string[]>>) {
  const symbols=new Map<string,Set<QuoteScope>>();
  for(const scope of rank)for(const raw of groups[scope]??[]){
    const code=normalizeSymbolCode(raw);
    if(!equityCode.test(code))continue;
    const membership=symbols.get(code)??new Set();
    membership.add(scope);
    symbols.set(code,membership);
  }
  return symbols;
}

/** Share the same observed time and quote across advisor watches and simulated accounts. */
export class RadarQuotes {
  private cache=new Map<string,{quote:RadarQuote;fetched:number;read:SharedRead}>();
  private pending=new Map<string,Pending>();
  private waiting:Pending[]=[];
  private running=0;
  private queued=false;
  private activity?:RadarQuoteStatus;
  private opening?:{day:string;observations:OpeningQuoteObservations};

  constructor(private fetch:Provider,private now:()=>Date,
    private observed?:(at:Date,quotes:readonly RadarQuote[])=>void,
    private restoreOpeningQuotes?:RestoreOpeningQuotes,
    private onUsage?:(read:SharedRead,contexts:readonly FundUsageContext[])=>void) {}

  private fresh(quote:RadarQuote,at:number,intent:Intent='observe'){
    const observed=Date.parse(quote.quote_time);
    const age=at-observed;
    // An opening order must wait for a print from continuous trading.
    const opening=Date.parse(new Date(at+8*3600_000).toISOString().slice(0,10)+'T09:30:00+08:00');
    return Number.isFinite(quote.price)&&quote.price>0&&age>=0&&age<=usableForMs
      &&(intent!=='trade'||observed>=opening);
  }

  async get(rawCodes:readonly string[],intent:Intent='observe',usage?:FundUsageContext){
    const codes=this.codes(rawCodes);
    return (await Promise.all(codes.map(code=>this.obtain(code,intent,usage))))
      .filter((quote):quote is RadarQuote=>!!quote&&this.fresh(quote,+this.now(),intent));
  }

  async getOpening(orders:readonly string[],marks:readonly string[],milliseconds:number,usage?:FundUsageContext){
    const orderCodes=new Set(this.codes(orders));
    const ready=new Map<string,RadarQuote>();
    const obtain=async(code:string,intent:Intent)=>{
      const quote=await this.obtain(code,intent,usage);
      if(quote)ready.set(code,quote);
    };
    const opening=Promise.all([...orderCodes].map(code=>obtain(code,'trade')));
    for(const code of this.codes(marks))if(!orderCodes.has(code))void obtain(code,'observe');
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([opening,new Promise<void>(resolve=>{timer=setTimeout(resolve,milliseconds);})]);
      const at=+this.now();
      return [...ready.values()].filter(quote=>this.fresh(quote,at,orderCodes.has(quote.code)?'trade':'observe'));
    }finally{clearTimeout(timer);}
  }

  private codes(raw:readonly string[]){
    return [...new Set(raw.map(normalizeSymbolCode))].filter(code=>equityCode.test(code));
  }

  private obtain(code:string,intent:Intent,usage?:FundUsageContext){
    const at=+this.now(), cached=this.cache.get(code);
    if(cached&&at>=cached.fetched&&at-cached.fetched<=cacheForMs&&this.fresh(cached.quote,at,intent)){
      if(usage)this.reportUsage(cached.read,[usage]);
      return Promise.resolve(cached.quote);
    }
    const previous=this.pending.get(code);
    if(previous){
      if(intent==='trade')previous.intent=intent;
      if(usage)previous.beneficiaries.push(usage);
      return previous.result;
    }
    let resolve!:Pending['resolve'];
    const result=new Promise<RadarQuote|undefined>(done=>{resolve=done;});
    const request={code,intent,result,resolve,beneficiaries:usage?[usage]:[]};
    this.pending.set(code,request);
    this.waiting.push(request);
    if(!this.queued){
      this.queued=true;
      queueMicrotask(()=>{this.queued=false;this.drain();});
    }
    return result;
  }

  private drain(){
    this.waiting.sort((a,b)=>Number(b.intent==='trade')-Number(a.intent==='trade'));
    while(this.running<4&&this.waiting.length&&(this.running<3||this.waiting[0]!.intent==='trade')){
      const limit=this.waiting[0]!.intent==='trade'?this.waiting.filter(row=>row.intent==='trade').length:20;
      const batch=this.waiting.splice(0,Math.min(20,limit));
      this.running++;
      void this.fetchBatch(batch).finally(()=>{this.running--;this.drain();});
    }
  }

  private reportUsage(read:SharedRead,contexts:readonly FundUsageContext[]) {
    if(!contexts.length)return;
    try{this.onUsage?.(read,contexts);}
    catch(error){console.warn('[radar-usage]',error instanceof Error?error.message:String(error));}
  }

  private async fetchBatch(batch:Pending[]){
    const id=randomUUID(),started=this.now();
    const codes=batch.map(row=>row.code);
    let quotes:RadarQuote[]=[];
    try{
      const response=await this.fetch(codes);
      if(!response.stale&&Array.isArray(response.data?.quotes))quotes=response.data.quotes;
    }catch{
      // Retry on demand, the previous batch must never stand in for a failed live quote.
    }
    const at=+this.now(),window=openingWindow(at);
    const usable=quotes.filter(quote=>quote&&codes.includes(quote.code)&&this.fresh(quote,at));
    const opening=window?usable.filter(quote=>Date.parse(quote.quote_time)>=window.start):[];
    const continuous=new Set(opening);
    let selected=usable;
    if(window&&opening.length){
      try{
        if(this.opening?.day!==window.day){
          const observations=new OpeningQuoteObservations();
          observations.select(this.restoreOpeningQuotes?.(window.day)??[]);
          this.opening={day:window.day,observations};
        }
        selected=[...usable.filter(quote=>!continuous.has(quote)),...this.opening.observations.select(opening)];
      }catch{
        // Retry restoration on the next request and withhold continuous prints until it succeeds.
        selected=usable.filter(quote=>!continuous.has(quote));
      }
    }
    const accepted=new Map<string,RadarQuote>();
    for(const quote of selected){
      const before=accepted.get(quote.code);
      if(!before||Date.parse(quote.quote_time)>Date.parse(before.quote_time))accepted.set(quote.code,quote);
    }
    const read={id,at:started,available:accepted.size>0};
    this.reportUsage(read,batch.flatMap(row=>row.beneficiaries));
    for(const row of batch){
      const quote=accepted.get(row.code);
      if(quote)this.cache.set(row.code,{quote,fetched:at,read});
      else this.cache.delete(row.code);
      this.pending.delete(row.code);
      row.resolve(quote);
    }
    if(usable.length&&this.observed)this.observed(new Date(at),usable);
  }

  async observe(groups:Partial<Record<QuoteScope,readonly string[]>>,live=true){
    const universe=collectQuoteScopes(groups);
    const scopes=Object.fromEntries(rank.map(scope=>[scope,0])) as Record<QuoteScope,number>;
    for(const memberships of universe.values())for(const scope of memberships)scopes[scope]++;
    for(const [code,entry] of this.cache)if(+this.now()-entry.fetched>usableForMs)this.cache.delete(code);
    const fresh=live?(await this.get([...universe.keys()])).length:null;
    this.activity={at:this.now().toISOString(),tracked:universe.size,fresh,scopes};
    return this.activity;
  }

  status(){return this.activity??null;}
}
