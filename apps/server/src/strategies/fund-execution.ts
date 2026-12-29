import {liquidityDraw,volumeDraw,type DrawPath,type DrawReceipt} from './liquidity-dice.js';
export type OrderLevel={price:number;shares:number};
export type OrderBook={bids:OrderLevel[];asks:OrderLevel[]};
export type Tick={code:string;price:number;prev_close:number;volume_shares:number;limit_up:number;limit_down:number;
  quote_time:string;order_book?:OrderBook};
type Lot={min:number;step:number;max:number};
const cent=(value:number)=>Math.round((value+Number.EPSILON)*100)/100;
const asCents=(value:number)=>Math.round(value*100);
const exactPrice=(value:number)=>Number.isFinite(value)&&value>0&&Math.abs(value*100-asCents(value))<1e-6;
const maxSlippageBps=200;
export const openingExecutionPolicy='visible-book-v1';
export const originalOpeningSource='Chives 数据站 market_quote';

export function lot(code:string):Lot|undefined {
  if(/^68[89]\d{3}\.SH$/.test(code))return {min:200,step:1,max:100000};
  if(/^\d{6}\.BJ$/.test(code))return {min:100,step:1,max:1000000};
  if(/^30[012]\d{3}\.SZ$/.test(code))return {min:100,step:100,max:300000};
  if(/^(60\d{4}\.SH|00\d{4}\.SZ)$/.test(code))return {min:100,step:100,max:1000000};
}

function validDepth(levels:unknown,ascending:boolean):levels is OrderLevel[] {
  return Array.isArray(levels)&&levels.length<=5&&levels.every((level,index)=>level&&exactPrice(level.price)
    &&Number.isSafeInteger(level.shares)&&level.shares>0
    &&(index===0||(ascending?level.price>levels[index-1].price:level.price<levels[index-1].price)));
}

export function verifiedBook(quote:Tick):OrderBook|undefined{
  const book=quote.order_book;
  if(!book||!validDepth(book.bids,false)||!validDepth(book.asks,true))return undefined;
  if(book.bids[0]&&book.asks[0]&&book.bids[0].price>book.asks[0].price)return undefined;
  return book;
}

/** A conflicting print cannot become executable by repeating either version. */
export class OpeningQuoteObservations {
  private prints=new Map<string,string|null>();

  private key(quote:Tick){return quote.code+'@'+Date.parse(quote.quote_time);}

  accepts(quote:Tick){return this.prints.get(this.key(quote))!==null;}

  select<T extends Tick>(quotes:readonly T[]):T[]{
    const latest=new Map<string,T>();
    for(const quote of quotes){
      const book=verifiedBook(quote);
      const fingerprint=JSON.stringify([quote.price,quote.prev_close,quote.limit_up,quote.limit_down,quote.volume_shares,
        book?.bids.map(level=>[level.price,level.shares]),book?.asks.map(level=>[level.price,level.shares])]);
      const key=this.key(quote), prior=this.prints.get(key);
      this.prints.set(key,prior===undefined||prior===fingerprint?fingerprint:null);
      const previous=latest.get(quote.code);
      if(!previous||Date.parse(quote.quote_time)>Date.parse(previous.quote_time))latest.set(quote.code,quote);
    }
    return [...latest.values()].filter(quote=>this.accepts(quote));
  }
}

export function fees(gross:number,sell:boolean){
  // Round each component once in cents, including exact half-cent ties.
  const amount=asCents(gross);
  return (Math.max(500,Math.round(amount/4000))+Math.round(amount/100000)+(sell?Math.round(amount/2000):0))/100;
}

function affordable(max:number,step:number,cash:number,cost:(shares:number)=>number){
  let low=0,high=Math.floor(max/step);
  while(low<high){
    const units=Math.floor((low+high+1)/2);
    if(cost(units*step)<=cash)low=units;else high=units-1;
  }
  return low*step;
}

function sellable(held:number,available:number,rules:Lot){
  const size=Math.min(held,available,rules.max);
  if(rules.step===1)return size>=rules.min||size===held?size:0;
  const odd=held%rules.step,whole=Math.floor(size/rules.step)*rules.step;
  return odd&&whole+odd<=size?whole+odd:whole;
}

function takeLevels(levels:readonly OrderLevel[],shares:number){
  const fills:OrderLevel[]=[];
  for(const level of levels){
    if(!shares)break;
    const taken=Math.min(shares,level.shares);
    fills.push({price:level.price,shares:taken});
    shares-=taken;
  }
  return fills;
}

export type SimulatedFill={draw?:DrawReceipt;method:typeof openingExecutionPolicy|typeof windowExecutionPolicy;requestedShares:number;unfilledShares:number;
  referencePrice:number;slippageBps:number;gross:number;fees:number;shares:number;averagePrice:number;
  limitPrice:number;legs:OrderLevel[];source:'Chives 数据站盘口'|'历史五分钟均价';window?:WindowPolicy&{source:string;vwap:number}};

/** Use only the archived depth in the given snapshot. No later prices or liquidity enter. */
export function matchOpening(quote:Tick,rules:Lot,sell:boolean,held:number,cash:number,available=held,accept?:(shares:number,gross:number,fees:number)=>boolean,simulation?:DrawPath,capacity?:number):
  {failure:string;requestedShares?:number;evidenceGap?:true;draw?:DrawReceipt}|{fill:SimulatedFill} {
  const book=verifiedBook(quote);
  if(!book)return {failure:'开盘盘口缺失或待核'};
  const opposing=sell?book.bids:book.asks;
  const best=opposing[0];
  if(!best)return {failure:sell&&quote.price===quote.limit_down?'跌停无法卖出，买盘为空':
    !sell&&quote.price===quote.limit_up?'涨停无法买入，卖盘为空':'开盘无对手盘',
    ...(simulation?{draw:liquidityDraw(quote,book,sell,sell?held:0,0,simulation)}:{})};
  if(simulation&&[...book.bids,...book.asks].some(l=>l.price<quote.limit_down||l.price>quote.limit_up))
    return {failure:'盘口价格与当日涨跌停区间冲突',evidenceGap:true};
  if(best.price<quote.limit_down||best.price>quote.limit_up)return {failure:'盘口价格与当日涨跌停区间冲突',evidenceGap:true};
  const bestPrice=asCents(best.price);
  if(simulation&&Math.abs(bestPrice-asCents(quote.price))*10000>maxSlippageBps*asCents(quote.price))
    return {failure:'对手盘与行情偏差超过保护范围',evidenceGap:true};
  const limit=sell?Math.max(asCents(quote.limit_down)+(simulation?0:1),Math.ceil(bestPrice*(10000-maxSlippageBps)/10000))
    :Math.min(asCents(quote.limit_up)-(simulation?0:1),Math.floor(bestPrice*(10000+maxSlippageBps)/10000));
  const eligible=opposing.filter(level=>sell?asCents(level.price)>=limit:asCents(level.price)<=limit);
  const visible=Math.min(Math.floor(quote.volume_shares),eligible.reduce((sum,level)=>sum+level.shares,0));
  const allowed=Math.min(visible,capacity??visible);
  if(!allowed)return {failure:'保护价内无可见对手盘'};
  const requestedShares=sell?sellable(held,rules.max,rules)
    :affordable(rules.max,rules.step,cash,shares=>{
      const gross=shares*bestPrice/100;
      return cent(gross+fees(gross,false));
    });
  if(!requestedShares||!sell&&requestedShares<rules.min)return {failure:'预算不足最低申报量',requestedShares};
  const grossFor=(shares:number)=>takeLevels(eligible,shares).reduce((sum,leg)=>sum+asCents(leg.price)*leg.shares,0)/100;
  const shares=sell?sellable(held,Math.min(available,allowed),rules):affordable(Math.min(requestedShares,allowed),rules.step,cash,shares=>{
    const gross=grossFor(shares);
    const cost=fees(gross,false);
    return accept&&!accept(shares,gross,cost)?Infinity:cent(gross+cost);
  });
  if(!shares||!sell&&shares<rules.min)return {failure:'已核验的盘口不足最低模拟成交量',requestedShares};
  const draw=simulation?liquidityDraw(quote,book,sell,requestedShares,shares,simulation,visible):undefined;
  if(draw&&!draw.filled)return {failure:'盘口概率判定未成交',requestedShares,draw};
  const legs=takeLevels(eligible,shares),gross=grossFor(shares),averagePrice=gross/shares;
  return {fill:{...(draw?{draw}:{}),method:openingExecutionPolicy,requestedShares,unfilledShares:requestedShares-shares,
    referencePrice:quote.price,slippageBps:cent((sell?quote.price-averagePrice:averagePrice-quote.price)/quote.price*10000),
    gross,fees:fees(gross,sell),shares,averagePrice,limitPrice:limit/100,legs,source:'Chives 数据站盘口'}};
}

export type HistoricalBar=Tick & {source:string;riskWarning?:true;order_book?:never} & (
  {amount:number;high:number;low:number}|{impactPpm:number});
export type WindowPolicy={slipBps:number;capacityBps:number;scenario:'ideal'|'standard'|'conservative'|'severe'};
export type WindowBatch={bars:HistoricalBar[];policy:WindowPolicy};
export const windowExecutionPolicy='opening-vwap-v1';

/** Quantity uses the frozen budget and opening protection price. Only the fill
 * check may consult the completed interval, never the signal or order size. */
export function matchWindow(q:HistoricalBar,policy:WindowPolicy,rules:Lot,sell:boolean,held:number,cash:number,
  available:number,accept?:Parameters<typeof matchOpening>[6],simulation?:DrawPath):ReturnType<typeof matchOpening>{
  if(!sell&&q.riskWarning)return {failure:'风险警示证券禁止新买入'};
  const {slipBps,capacityBps,scenario}=policy;
  const invalid={failure:'五分钟行情待核',evidenceGap:true as const};
  if(![slipBps,capacityBps].every(n=>Number.isInteger(n)&&n>0&&n<=10000)
    ||!Number.isSafeInteger(q.volume_shares)||q.volume_shares<=0
    ||![q.price,q.limit_up,q.limit_down].every(exactPrice)||!q.source?.trim()||q.order_book)return invalid;
  if('impactPpm' in q){
    if(!Number.isSafeInteger(q.impactPpm)||Math.abs(q.impactPpm)>250000)return invalid;
  }else if(!Number.isFinite(q.amount)||q.amount<=0||![q.low,q.high].every(exactPrice)||
    q.low>q.price||q.high<q.price||q.low<q.limit_down||q.high>q.limit_up)return invalid;
  // A price at the limit is not evidence of a lock for the whole window.
  // No opposing depth and no observable reopening cannot establish execution.
  if(simulation&&(sell?q.price===q.limit_down:q.price===q.limit_up)&&
     (!('low' in q)||(sell?q.high<=q.limit_down:q.low>=q.limit_up)))
    return {failure:'封板区间缺排队成交证据',evidenceGap:true};
  const open=asCents(q.price);
  const limit=sell?Math.max(asCents(q.limit_down)+1,Math.ceil(open*98/100))
    :Math.min(asCents(q.limit_up)-1,Math.floor(open*102/100));
  const shares=sell?sellable(held,available,rules):affordable(rules.max,rules.step,cash,n=>{
    const gross=n*limit/100;
    return cent(gross+fees(gross,false));
  });
  if(!shares||(!sell&&shares<rules.min))return {failure:'预算不足最低申报量'};
  if(shares*10000>q.volume_shares*capacityBps)return {failure:'超过五分钟成交量上限',requestedShares:shares};
  const vwap='impactPpm' in q?q.price*(1+q.impactPpm/1000000):q.amount/q.volume_shares;
  if(vwap<q.limit_down||vwap>q.limit_up||('low' in q&&(vwap<q.low-1e-8||vwap>q.high+1e-8)))return invalid;
  const cents=sell?Math.floor(vwap*(10000-slipBps)/100+1e-9):Math.ceil(vwap*(10000+slipBps)/100-1e-9);
  if(sell?cents<limit:cents>limit)return {failure:'五分钟均价超出保护价',requestedShares:shares};
  const gross=shares*cents/100,cost=fees(gross,sell),averagePrice=cents/100;
  if(!sell&&(cent(gross+cost)>cash||accept&&!accept(shares,gross,cost)))return {failure:'超出委托预算或仓位'};
  // Only the isolated VWAP estimator uses turnover as a proxy. A fully
  // saturated participation budget has half the margin of a half-used one.
  const draw=simulation?volumeDraw(q.code,q.quote_time,sell,shares,shares,
    Math.floor(q.volume_shares*capacityBps/20000),simulation):undefined;
  if(draw&&!draw.filled)return {failure:'五分钟容量概率判定未成交',requestedShares:shares,draw};
  return {fill:{...(draw?{draw}:{}),method:windowExecutionPolicy,source:'历史五分钟均价',window:{source:q.source,vwap,slipBps,capacityBps,scenario},
    requestedShares:shares,unfilledShares:0,referencePrice:q.price,averagePrice,gross,fees:cost,shares,limitPrice:limit/100,
    slippageBps:cent((sell?q.price-averagePrice:averagePrice-q.price)/q.price*10000),legs:[{price:averagePrice,shares}]}};
}
