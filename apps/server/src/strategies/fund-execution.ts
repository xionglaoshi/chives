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

export type SimulatedFill={method:typeof openingExecutionPolicy;requestedShares:number;unfilledShares:number;
  referencePrice:number;slippageBps:number;gross:number;fees:number;shares:number;averagePrice:number;
  limitPrice:number;legs:OrderLevel[];source:'Chives 数据站盘口'};

/** Use only the archived depth in the given snapshot. No later prices or liquidity enter. */
export function matchOpening(quote:Tick,rules:Lot,sell:boolean,held:number,cash:number,available=held,accept?:(shares:number,gross:number,fees:number)=>boolean):
  {failure:string;requestedShares?:number;evidenceGap?:true}|{fill:SimulatedFill} {
  const book=verifiedBook(quote);
  if(!book)return {failure:'开盘盘口缺失或待核'};
  const opposing=sell?book.bids:book.asks;
  const best=opposing[0];
  if(!best)return {failure:'开盘无对手盘'};
  if(best.price<quote.limit_down||best.price>quote.limit_up)return {failure:'盘口价格与当日涨跌停区间冲突',evidenceGap:true};
  const bestPrice=asCents(best.price);
  const limit=sell?Math.max(asCents(quote.limit_down)+1,Math.ceil(bestPrice*(10000-maxSlippageBps)/10000))
    :Math.min(asCents(quote.limit_up)-1,Math.floor(bestPrice*(10000+maxSlippageBps)/10000));
  const eligible=opposing.filter(level=>sell?asCents(level.price)>=limit:asCents(level.price)<=limit);
  const visible=Math.min(Math.floor(quote.volume_shares),eligible.reduce((sum,level)=>sum+level.shares,0));
  if(!visible)return {failure:'保护价内无可见对手盘'};
  const requestedShares=sell?sellable(held,rules.max,rules)
    :affordable(rules.max,rules.step,cash,shares=>{
      const gross=shares*bestPrice/100;
      return cent(gross+fees(gross,false));
    });
  if(!requestedShares||!sell&&requestedShares<rules.min)return {failure:'预算不足最低申报量',requestedShares};
  const grossFor=(shares:number)=>takeLevels(eligible,shares).reduce((sum,leg)=>sum+asCents(leg.price)*leg.shares,0)/100;
  const shares=sell?sellable(available,visible,rules):affordable(Math.min(requestedShares,visible),rules.step,cash,shares=>{
    const gross=grossFor(shares);
    const cost=fees(gross,false);
    return accept&&!accept(shares,gross,cost)?Infinity:cent(gross+cost);
  });
  if(!shares||!sell&&shares<rules.min)return {failure:'已核验的盘口不足最低模拟成交量',requestedShares};
  const legs=takeLevels(eligible,shares),gross=grossFor(shares),averagePrice=gross/shares;
  return {fill:{method:openingExecutionPolicy,requestedShares,unfilledShares:requestedShares-shares,
    referencePrice:quote.price,slippageBps:cent((sell?quote.price-averagePrice:averagePrice-quote.price)/quote.price*10000),
    gross,fees:fees(gross,sell),shares,averagePrice,limitPrice:limit/100,legs,source:'Chives 数据站盘口'}};
}
