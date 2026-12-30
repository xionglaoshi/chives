import type { CompassInputStatus, CompassStatus, MarketSession } from '../api/protocol.js';
import { callGateway,type GatewayOptions } from './gateway.js';
import { CoalescedTtlCache } from './cache.js';
import { closingBreadth } from './compass-breadth.js';
import { shanghaiDayKey } from '../time.js';

type RecordValue=Record<string,unknown>;
type Index={code:string;name:string;price:number;change_pct:number|null;amount_yuan:number|null;asOf:string;stale:boolean};
type Close={date:string;close:number};
type Context={at:Date;session:MarketSession;closedDay:string|undefined};
const record=(value:unknown):RecordValue=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as RecordValue:{};
const rows=(value:unknown)=>Array.isArray(value)?value.map(record):[];
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
const string=(value:unknown)=>typeof value==='string'&&value.trim()?value:null;
const isDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value);
const chronological=(value:unknown,at:Date)=>{
  const text=string(value);
  return text&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(text)&&Date.parse(text)<=+at?new Date(text).toISOString():null;
};
const minDate=(timestamps:string[])=>timestamps.sort()[0]??null;
const mainIndexes=['000001.SH','399001.SZ','000985.SH'];
const marketIndexes=[...mainIndexes,'000852.SH','399006.SZ','000688.SH'];
const livePrices=new Set<MarketSession>(['trading','auction']);
const status=(source:string,state:CompassInputStatus['state'],asOf:string|null,reason?:string|null):CompassInputStatus=>
  ({source,state,asOf,...(reason?{reason}:{})});

const fallbackBreadthSource='数据站沪深日线';
const listedQuotesSource='沪深在市 A 股逐股报价';
const industryFallback='备用行业分类，仅供显示';

function quoteWindow({at,session,closedDay}:Context){
  const live=livePrices.has(session),lunch=session==='lunch_break';
  const day=live||lunch?shanghaiDayKey(at):closedDay??null;
  const lower=live?+at-120_000:lunch?Date.parse(day+'T11:28:00+08:00'):Date.parse(day+'T15:00:00+08:00');
  const upper=lunch?Math.min(+at,Date.parse(day+'T11:30:59.999+08:00')):+at;
  return {day,allowCloseFallback:!live&&!lunch,usable:(stamp:string|null,reportedStale=false,listedQuotes=false)=>{
    if(!stamp||live&&reportedStale)return false;
    const time=Date.parse(stamp);
    const afternoon=Date.parse(day+'T13:00:00+08:00');
    const minimum=live&&listedQuotes&&+at>=afternoon?Math.max(lower,afternoon):lower;
    const maximum=lunch&&listedQuotes?+at:upper;
    return time>=minimum&&time<=maximum&&shanghaiDayKey(new Date(time))===day;
  }};
}

/** A point-in-time view of the existing Compass process and its documented fallback sources. */
export class MarketCompass {
  private latest:Awaited<ReturnType<MarketCompass['collect']>>|null=null;
  private fundQuote=new CoalescedTtlCache<Index|undefined>(()=>+this.now());
  private benchmarks=new Map<string,CoalescedTtlCache<Close[]>>();
  private work:ReturnType<MarketCompass['collect']>|undefined;

  constructor(private backend:string,private gateway:GatewayOptions,private daily:string,
    private now:()=>Date,private fetchImpl:typeof fetch=fetch){}

  private async read(path:string) {
    try{
      const response=await this.fetchImpl(this.backend+path,{signal:AbortSignal.timeout(2200)});
      if(response.ok){
        const payload=record(await response.json());
        if(payload.ok===true)return payload;
      }
    }catch{/* The caller records the unavailable input. */}
    return {};
  }

  benchmark(start:string,end:string,closedDay:string|undefined) {
    return this.indexCloses('H00985',start,end,closedDay);
  }

  // Existing daily trading models were created with this series, independently of performance.
  strategyClose(day:string,closedDay:string|undefined) {
    return this.indexCloses('000300.SH',day,day,closedDay);
  }

  private async indexCloses(code:'H00985'|'000300.SH',start:string,end:string,closedDay:string|undefined) {
    if(!closedDay||!isDay(start)||!isDay(end)||!isDay(closedDay)||start>end||start>closedDay)return [];
    const through=end<closedDay?end:closedDay;
    const key=code+'/'+start+'/'+through;
    const cached=this.benchmarks.get(key)??new CoalescedTtlCache<Close[]>(()=>+this.now());
    this.benchmarks.set(key,cached);
    if(this.benchmarks.size>24)this.benchmarks.delete(this.benchmarks.keys().next().value!);
    try{
      return await cached.get(15*60_000,async()=>{
        const quote=await callGateway<{code?:string;bars:unknown[]}>(this.gateway,'market_bars',{
          code,interval:'1d',start,end:through,adjust:'none',limit:366,
        });
        const selected=new Map<string,number>();
        const conflicts=new Set<string>();
        for(const row of rows(quote.data?.bars)){
          const date=string(row.time)?.slice(0,10), value=number(row.close);
          if(!date||!isDay(date)||date<start||date>through||value===null||value<=0)continue;
          if(selected.has(date)&&selected.get(date)!==value)conflicts.add(date);
          selected.set(date,value);
        }
        if(quote.stale||quote.data?.code&&quote.data.code!==code||!selected.size)throw Error(code+' 日线待核');
        return [...selected].filter(([date])=>!conflicts.has(date)).sort(([a],[b])=>a.localeCompare(b))
          .map(([date,close])=>({date,close}));
      });
    }catch{return [];}
  }

  /** A separate intraday price reference. Never splice it into total return closes. */
  async intradayPriceIndex(context:Context,date:string,generated:string) {
    const {at,session}=context;
    if(date!==shanghaiDayKey(at)||!chronological(generated,at)||
      shanghaiDayKey(new Date(generated))!==date||!['trading','lunch_break','closed'].includes(session))return;
    const morningEnd=Date.parse(date+'T11:30:00+08:00'),resume=Date.parse(date+'T13:00:00+08:00');
    const close=Date.parse(date+'T15:00:00+08:00');
    // The gateway can stamp a lunch snapshot with its fetch time. No trading occurs during the break.
    const marketTime=(ms:number)=>ms>=resume?Math.min(ms,close):Math.min(ms,morningEnd);
    const current=(ms:number)=>ms<=+this.now()&&ms>=Date.parse(date+'T09:30:00+08:00')&&
      (+at<resume||ms>=resume)&&marketTime(+at)-marketTime(ms)<=120_000;
    if(!current(Date.parse(generated)))return;
    const usable=(row:Index|undefined)=>row&&!row.stale&&current(Date.parse(row.asOf));
    let index=this.snapshot(context)?.indexes.find(row=>row.code==='000985.SH');
    if(!usable(index)){
      index=await this.fundQuote.get(10_000,async()=>{
        const reply=await callGateway<{quotes:unknown[]}>(this.gateway,'market_quote',{codes:['000985.SH']});
        if(reply.stale)return;
        const matches=this.readIndexes(reply.data?.quotes,this.now()).filter(row=>row.code==='000985.SH');
        return matches.length===1?matches[0]:undefined;
      }).catch(()=>undefined);
    }
    if(index&&usable(index))return {code:'000985.SH',date,price:index.price,observedAt:index.asOf,
      asOf:new Date(marketTime(Date.parse(index.asOf))).toISOString()};
  }

  refresh(context:Context){
    return this.work??=(this.collect(context).then(snapshot=>(this.latest=snapshot))
      .finally(()=>{this.work=undefined;}));
  }

  snapshot(context:Context){
    if(!this.latest)return null;
    const {status:previous}=this.latest,{day,usable}=quoteWindow(context);
    const inputs={...previous.inputs};
    const valid=(value:CompassInputStatus)=>value.state==='ready'||value.state==='fallback';
    for(const key of Object.keys(inputs) as (keyof typeof inputs)[]){
      const input=inputs[key];
      const current=key==='benchmark'?input.asOf===context.closedDay:usable(input.asOf,false,
        key==='breadth'&&input.source===listedQuotesSource);
      if(valid(input)&&!current)inputs[key]={...input,state:'stale',reason:'上次观测已超出当前交易时段'};
    }
    return {...this.latest,status:{...previous,day,session:context.session,inputs},
      indexes:this.latest.indexes.filter(index=>usable(index.asOf,index.stale)),
      breadth:valid(inputs.breadth)?this.latest.breadth:null,
      limits:valid(inputs.breadth)?this.latest.limits:{up:null,down:null},
      sentiment:valid(inputs.sentiment)?this.latest.sentiment:null,
      amountYuan:valid(inputs.activity)?this.latest.amountYuan:null,
      style:valid(inputs.style)?this.latest.style:{smallMinusLarge:null,growthMinusLarge:null},
      industry:valid(inputs.industry)?this.latest.industry:{...this.latest.industry,rows:[]},
      benchmark:valid(inputs.benchmark)?this.latest.benchmark:null,
    };
  }

  private readIndexes(value:unknown,at:Date) {
    return rows(value).flatMap((row):Index[]=>{
      const code=string(row.code),name=string(row.name),price=number(row.price),stamp=chronological(row.as_of??row.quote_time,at);
      return code&&marketIndexes.includes(code)&&name&&price!==null&&price>0&&stamp?[{code,name,price,change_pct:number(row.change_pct),
        amount_yuan:number(row.amount_yuan),asOf:stamp,stale:row.stale===true}]:[];
    });
  }

  private async collect({at,session,closedDay}:Context){
    const [overview,health,sector,benchmarks]=await Promise.all([this.read('/overview'),this.read('/health'),this.read('/sectors?level=sw1'),
      closedDay?this.benchmark(closedDay,closedDay,closedDay):[]]);
    const {day,usable,allowCloseFallback}=quoteWindow({at,session,closedDay});
    const sources=record(health.sources);
    const sourceReason=(key:string)=>string(record(sources[key]).last_error);
    const sourceStatus=(source:string,stamp:string|null,present:boolean,alreadyStale=false,reason?:string|null)=>
      status(source,present?(usable(stamp,alreadyStale)?'ready':'stale'):'missing',stamp,reason);

    const useIndex=(index:Index|undefined)=>!!index&&usable(index.asOf,index.stale);
    let indexes=this.readIndexes(overview.indexes,at);
    let constituents=mainIndexes.map(code=>indexes.find(index=>index.code===code));
    let direct=false;
    if(!constituents.every(useIndex)){
      const response=await callGateway<{quotes:unknown[]}>(this.gateway,'market_quote',{codes:marketIndexes}).catch(()=>null);
      const replacement=response&&!response.stale?this.readIndexes(response.data?.quotes,at):[];
      const selected=mainIndexes.map(code=>replacement.find(index=>index.code===code));
      if(selected.every(useIndex)){indexes=replacement;constituents=selected;direct=true;}
    }
    const indexAsOf=minDate(constituents.flatMap(index=>index?[index.asOf]:[]));
    const indexState=direct?status('数据站直查指数','fallback',indexAsOf,'罗盘指数未齐，直接向数据站核对'):
      sourceStatus('数据站指数报价',indexAsOf,constituents.every(index=>!!index),
        constituents.some(index=>!!index&&!usable(index.asOf,index.stale)),sourceReason('index'));
    const hadIndexes=indexState.state==='ready'||indexState.state==='fallback';

    const marketBreadth=record(overview.breadth), stamp=chronological(marketBreadth.as_of,at);
    const counts={up:number(marketBreadth.up),down:number(marketBreadth.down),flat:number(marketBreadth.flat)};
    const primaryPresent=Object.values(counts).every(value=>value!==null&&Number.isInteger(value)&&value>=0);
    const listedObservation=marketBreadth.source==='gateway.market_overview.listed_quotes';
    let breadthState=sourceStatus('数据站实时宽度',stamp,primaryPresent,marketBreadth.stale===true,
      sourceReason('breadth'));
    if(listedObservation&&primaryPresent){
      breadthState.state=usable(stamp,marketBreadth.stale===true,true)?'ready':'stale';
    }
    const fallback=(allowCloseFallback&&closedDay&&(!primaryPresent||breadthState.state!=='ready'||sourceReason('breadth')))
      ?closingBreadth(this.daily,closedDay,at):undefined;
    if(fallback)breadthState=status(fallbackBreadthSource,'fallback',fallback.asOf,
      `${fallback.covered}/${fallback.expected} 只有可比收盘价${sourceReason('breadth')?' · '+sourceReason('breadth'):''}`);
    else if(sourceReason('breadth')&&primaryPresent)breadthState=status('数据站保留的宽度','stale',stamp,sourceReason('breadth'));
    if(!overview.ok&&breadthState.state==='missing')breadthState.reason='罗盘暂未返回涨跌家数';
    const listedQuotes=breadthState.state==='ready'&&listedObservation;
    if(listedQuotes)breadthState=status(listedQuotesSource,'fallback',stamp,'只统计当日已有成交的证券');
    const breadth=fallback??(breadthState.state==='ready'||listedQuotes?{...counts,upRatio:number(marketBreadth.up_ratio)}:null);

    const [sh,sz,benchmarkIndex]=constituents;
    const amountYuan=hadIndexes&&typeof sh?.amount_yuan==='number'&&typeof sz?.amount_yuan==='number'
      &&sh.amount_yuan>0&&sz.amount_yuan>0?sh.amount_yuan+sz.amount_yuan:null;
    const activityState=status('上证与深证指数成交额',amountYuan===null?indexState.state==='stale'?'stale':'missing':direct?'fallback':'ready',indexAsOf);
    const small=indexes.find(index=>index.code==='000852.SH');
    const growth=indexes.find(index=>index.code==='399006.SZ');
    const spread=(index:Index|undefined)=>index?.change_pct!=null&&usable(index.asOf,index.stale)&&benchmarkIndex?.change_pct!=null
      &&usable(benchmarkIndex.asOf,benchmarkIndex.stale)?+(index.change_pct-benchmarkIndex.change_pct).toFixed(4):null;
    const style={smallMinusLarge:spread(small),growthMinusLarge:spread(growth)};
    const styleState=status('中证1000、创业板指相对中证全指',Object.values(style).every(value=>value!==null)?direct?'fallback':'ready':
      indexState.state==='stale'?'stale':'missing',minDate([small,growth,benchmarkIndex].flatMap(index=>index?[index.asOf]:[])));

    const regime=record(overview.regime);
    const primaryRegime=string(regime.label);
    const validRegime=primaryRegime==='risk_on'||primaryRegime==='risk_off'||primaryRegime==='neutral';
    const regimeReasons=Array.isArray(regime.reasons)?regime.reasons.filter((value):value is string=>typeof value==='string'):[];
    const sentiment=breadth&&hadIndexes&&breadth.upRatio!==null&&constituents.every(index=>index?.change_pct!=null)
      ?fallback?{label:breadth.upRatio>=.6&&constituents.every(index=>index!.change_pct!>0)?'risk_on':'neutral',
        reasons:['使用已归档的收盘宽度及同日指数，盘中风控事件未纳入']}
        :validRegime?{label:primaryRegime,reasons:regimeReasons}:null:null;
    const sentimentAsOf=minDate([breadthState.asOf,indexAsOf].filter((stamp):stamp is string=>!!stamp));
    const sentimentState=status(fallback?'收盘宽度与指数':'罗盘市场情绪',sentiment?fallback||listedQuotes?'fallback':'ready':'missing',sentimentAsOf,
      sentiment?.reasons[0]);

    const sectorRows=rows(sector.rows);
    const sectorAsOf=chronological(sector.as_of,at);
    const taxonomy=string(sector.taxonomy);
    const marketSectors=sectorRows.filter(row=>string(row.name)&&number(row.change_pct)!==null)
      .map(row=>({name:string(row.name)!,changePct:number(row.change_pct)!,relativeToAllShare:number(row.rel_all_share_pct)}));
    const industrySource=string(sector.source)??'罗盘行业排名';
    const industryState=sourceStatus(industrySource,sectorAsOf,marketSectors.length>0,
      sectorRows.every(row=>row.stale===true),sourceReason('industry'));
    if(sector.fallback===true&&industryState.state==='ready'){
      industryState.state='fallback';industryState.reason=industryFallback;
    }
    const benchmark=benchmarks[0]??null;
    const benchmarkState=status('数据站中证全指全收益日线',benchmark?'ready':'missing',benchmark?.date??null);
    const inputs:CompassStatus['inputs']={indexes:indexState,breadth:breadthState,sentiment:sentimentState,
      activity:activityState,style:styleState,industry:industryState,benchmark:benchmarkState};
    return {status:{session,checkedAt:at.toISOString(),day,inputs},indexes:indexes.filter(useIndex),breadth,amountYuan,style,sentiment,
      limits:breadthState.state==='ready'?{up:number(marketBreadth.limit_up),down:number(marketBreadth.limit_down)}:{up:null,down:null},
      industry:{taxonomy,rows:industryState.state==='ready'||industryState.state==='fallback'?marketSectors:[]},benchmark};
  }
}
