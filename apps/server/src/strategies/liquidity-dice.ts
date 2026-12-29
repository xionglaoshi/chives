import {createHash} from 'node:crypto';
import type {Tick, OrderBook} from './fund-execution.js';

export type DrawPath={seed:string;path:number};
export const paperPath:DrawPath=Object.freeze({seed:'chives-paper-v1',path:0});
export type DrawReceipt=DrawPath & {
  model:'depth-imbalance-v1'|'volume-proxy-v1'|'unknown-80-v1';side:'buy'|'sell';limit:boolean;bid:number|null;ask:number|null;requested:number;
  tradable:number;probability:number;draw:number;filled:boolean;at:string;event:string;
};

// One uniform variate per market event and path. The quote's mutable contents,
// budget and retry number cannot reroll an order. The same path is replayable.
export function drawEvent(key:string,scenario:DrawPath){
  if(!scenario.seed.trim()||scenario.seed.length>128||!Number.isSafeInteger(scenario.path)||scenario.path<0)
    throw Error('模拟路径无效');
  return createHash('sha256').update(JSON.stringify(['depth-imbalance-v1',scenario.seed,scenario.path,key]))
    .digest().readUIntBE(0,6)/2**48;
}

export function decide(event:string,probability:number,path:DrawPath=paperPath){
  if(!event.trim()||!Number.isFinite(probability)||probability<0||probability>1)throw Error('事件或概率无效');
  const draw=drawEvent(event,path);
  return {draw,filled:draw<probability};
}

export function liquidityDraw(q:Tick,b:OrderBook,sell:boolean,requested:number,tradable:number,path:DrawPath,visible=tradable):DrawReceipt{
  const sum=(levels:OrderBook['asks'])=>levels.reduce((v,x)=>v+x.shares,0);
  const bid=sum(b.bids),ask=sum(b.asks),same=sell?ask:bid,other=sell?bid:ask;
  if(![bid,ask,requested,tradable,visible].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('盘口数量无效');
  const limit=sell?q.price===q.limit_down:q.price===q.limit_up;
  // An explicit assumption, not a calibrated exchange queue. Away from the limit,
  // queue pressure only discounts the portion exposed to insufficient liquidity.
  const coverage=requested?Math.min(1,visible/requested):0;
  const probability=!requested||!tradable||!other?0:limit?Math.min(1,other/Math.max(1,same)):
    other/(other+Math.max(0,same-other)*(1-coverage));
  const side=sell?'sell':'buy';
  const at=new Date(q.quote_time).toISOString(),event=[q.code,at,side].join('/');
  return {model:'depth-imbalance-v1',seed:path.seed,path:path.path,side,limit,bid,ask,requested,tradable,
    probability,...decide(event,probability,path),at,event};
}

// Only for isolated historical research when no quote exists. A capacity constraint
// is not a measured queue. Pure locks without visible depth stay unresolved.
export function volumeDraw(code:string,quoteTime:string,sell:boolean,requested:number,tradable:number,
                           capacity:number,path:DrawPath,unknownPct?:80):DrawReceipt{
  if(![requested,tradable,capacity].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('成交容量异常');
  const side=sell?'sell':'buy',at=new Date(quoteTime).toISOString(),event=[code,at,side].join('/');
  const probability=requested&&tradable&&capacity?(unknownPct===80 ? .8 : Math.min(1,capacity/requested)):0;
  return {model:unknownPct===80?'unknown-80-v1':'volume-proxy-v1',...path,side,limit:false,bid:null,ask:null,requested,tradable,
    probability,...decide(event,probability,path),at,event};
}
