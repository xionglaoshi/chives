import {isDeepStrictEqual} from 'node:util';
import type {MorningRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {WaveDay,WaveStock} from '../api/protocol.js';
import type {FundDay,Position} from './fund.js';
import {clock,rowAt,type MinuteAccount,type MinuteEvent} from './minute-engine.js';
import {lot,matchOpening,type Tick} from './fund-execution.js';
import {paperPath} from './liquidity-dice.js';
import {sha,type Tape} from './minute-tape.js';
import {morningSignals,type MorningReadings} from './morning.js';
import {selectionFrame} from './selection-history.js';

const money=(n:number)=>Math.round(n*100)/100;
const hash=(x:unknown)=>sha(JSON.stringify(x));
type Attempt={code:string;time:number;sent:number;sell:boolean;amount:number;capacity:number;quote:Tick};
export type MinuteMatch={inputs:Attempt[];events:MinuteEvent[];hash:string;output:string;market:string;model:string;index:string};
function match(x:Attempt,date:string){
  const {code,time,sent,sell,amount,quote,capacity}=x;
  const end=Date.parse(date+'T'+clock(time)+':00+08:00'),at=Date.parse(quote.quote_time);
  const unit=lot(code);
  if(!unit||quote.code!==code||!(sent<time&&at>end-60000&&at<=end)||!Number.isSafeInteger(capacity)||capacity<0||
     !Number.isFinite(amount)||amount<=0)throw Error('分钟委托时序或数量无效 '+date+' '+code);
  return matchOpening(quote,unit,sell,sell?amount:0,sell?0:amount,sell?amount:0,undefined,paperPath,capacity);
}
const output=(d:FundDay)=>hash([d.date,d.cash,d.equity,d.trades,d.positions,d.pending,d.snapshot,d.corporateActions,d.benchmark]);
export function auditMinuteMatches(day:FundDay){
  const p=day.minuteMatch;
  if(!p||p.hash!==hash([p.inputs,p.events,p.market,p.model,p.index])||p.output!==output(day)||p.inputs.length!==day.trades.length)return false;
  return p.inputs.every((a,i)=>{
    const t=day.trades[i]!,v=match(a,day.date);
    if(t.code!==a.code||t.at!==a.quote.quote_time||(t.side==='卖出')!==a.sell||t.date!==day.date)return false;
    return 'failure' in v?t.price===null&&!t.shares&&isDeepStrictEqual(t.draw,v.draw):
      t.price===v.fill.averagePrice&&t.shares===v.fill.shares&&t.cost===v.fill.fees&&isDeepStrictEqual(v.fill,t.matching);
  });
}

// Reconcile instructions, the first visible book, actual bar capacity and cash separately
// from the minute reducer. No curve, stock list or trade can be supplied by the caller.
export function settleMinute(t:Tape,books:ReadonlyMap<string,Tick>,rule:MorningRule,limits:ExecutionPolicy,
  nameOf:(code:string,date:string)=>string,prior:FundDay|undefined,events:MinuteEvent[],end:MinuteAccount,equity:number,benchmark:number,
  live?:{at:number;complete:boolean}){
  const {date}=t;
  if(t.estimated||!t.morning||!t.benchmarkSha||(!live||live.at===900)&&end.last!==date||prior&&prior.date>=date)throw Error('分钟证据或时钟不完整 '+date);
  const name=(code:string)=>nameOf(code,date)||code;
  const readings:MorningReadings|undefined=live&&live.at<900?{date,minute:live.at,stocks:new Map()}:undefined;
  const signalSet=morningSignals(t,rule,limits,live?.at??900,readings);
  const picks=new Map<string,WaveStock>();
  for(const {s,time,details:v} of signalSet.signals){
    if(picks.has(s.code))continue;
    picks.set(s.code,{code:s.code,name:name(s.code),round:0,events:['观察','可买入'],waveEntryAllowed:true,
      price:v.price!,change:v.change!,gap:null,volumeRatio:v.ratio!,reason:clock(time)+' 早盘回踩确认',
      evidence:{knownAt:date+'T'+clock(time)+':00+08:00',mechanicalMetrics:v}});
  }
  for(const s of t.stocks){
    if(!s.eligible||!s.hit||s.hit>rule.limitDays||!s.count||picks.has(s.code)||limits.excludeCodes?.includes(s.code)||
       limits.allowCodes&&!limits.allowCodes.includes(s.code))continue;
    const o=rowAt(t.bytes,s.off*32),cap=o.open*s.total/1e8;
    if(o.t!==570||!o.open||cap<rule.capMin||cap>rule.capMax||100*(o.open/s.prev-1)>rule.gapMax+1e-7)continue;
    picks.set(s.code,{code:s.code,name:name(s.code),round:0,events:['观察'],waveEntryAllowed:false,price:o.open,
      change:100*(o.open/s.prev-1),gap:null,volumeRatio:null,reason:'近 '+s.hit+' 日触板，开盘市值和高开幅度入围，未满足全部分钟信号'});
  }
  const generated=date+'T'+clock(live?.at??900)+':00+08:00',stocks=[...picks.values()];
  const board:WaveDay={date,generated,version:'morning-v1',coverage:{status:live&&!live.complete?'partial':'complete',valid:signalSet.eligible,expected:signalSet.eligible},stocks,picks:[]};
  const corporateActions:NonNullable<FundDay['corporateActions']>=[];
  const trades:FundDay['trades']=[],inputs:Attempt[]=[],omissions:FundDay['omissions']=[];
  if(live&&!live.complete)omissions.push({code:'',reason:'本次仅观察了部分交易时段，未追补信号或成交'});
  let cash=prior?.cash??1e6,held:Position|undefined=prior?.positions[0]?structuredClone(prior.positions[0]):undefined;
  let order:MinuteEvent|undefined,quantity=0;
  for(const e of events){
    const {code,time}=e;
    if(e.action==='dividend'){
      const action=t.cashActions?.find(a=>a.code===code&&a.exDate===date&&a.paymentDate===date&&a.recordDate===prior?.date);
      const shares=prior?.positions.find(h=>h.code===code)?.shares;
      if(!action||!shares||time!==900||corporateActions.length||Date.parse(action.knownAt)>Date.parse(generated))
        throw Error('现金分派日期或登记持仓无法核实 '+date);
      const amount=money(shares*action.cashPerShare);
      cash=money(cash+amount);
      corporateActions.push({action,shares,date,amount,stage:'confirmed'},{action,shares,date,amount,stage:'paid'});
      continue;
    }
    if(live&&e.action==='miss'&&e.gap&&!e.shares&&order&&order.code===code&&order.time===e.order){
      omissions.push({code,reason:clock(time)+' '+e.gap+'，未模拟成交'});continue;
    }
    if(e.gap||e.action==='hold')throw Error('分派、延迟持有或成交依据须另核 '+date+' '+code+' '+(e.gap??e.action));
    if(e.action==='signal'||e.action==='exit'){
      order=e;
      if(e.action==='signal'){
        const signal=signalSet.signals.find(x=>x.time===time&&x.s.code===code);
        if(!signal||held||!isDeepStrictEqual(signal.details,e.details))throw Error('买入依据不符 '+date);
        quantity=money(cash*Math.min(signal.weight,limits.maxSinglePct/100,limits.maxTotalPct/100));
      }else quantity=e.shares!;
      continue;
    }
    const sell=order?.action==='exit';
    if(!order||order.code!==code||order.time!==e.order||!sell&&time!==order.time+1||
       sell&&(!held||code!==held.code||date<=held.bought||quantity>held.shares))throw Error('委托或可售股数不符 '+date);
    const s=t.stocks.find(s=>s.code===code)!,quote=books.get(code+'@'+time);
    let i=0;while(i<s.count&&t.bytes.readUInt32LE((s.off+i)*32)<time)i++;
    if(!quote||i===s.count)throw Error('缺少当时的盘口或分钟 '+date+' '+code);
    const bar=rowAt(t.bytes,(s.off+i)*32);
    if(bar.t!==time||bar.volume<=0||quote.price<bar.low||quote.price>bar.high)throw Error('价格与分钟冲突 '+date);
    const a={code,time,sent:order.time,sell,amount:quantity,capacity:Math.floor(bar.volume*rule.capacityBps/10000),quote};
    const v=match(a,date);
    inputs.push(a);
    const base={code,name:name(code),signal:date,date,at:quote.quote_time,reason:clock(order.time)+' '+order.reason,
      side:sell?'卖出' as const:'买入' as const,...(sell?{}:{budget:quantity}),...(e.draw?{draw:e.draw}:{})};
    if('failure' in v){
      if(e.action!=='miss'||v.evidenceGap||!isDeepStrictEqual(e.draw,v.draw))throw Error('未成交回执不符 '+date);
      trades.push({...base,status:v.failure,shares:0,cost:0,price:null});continue;
    }
    const f=v.fill;
    if(e.action!==(sell?'sell':'buy')||f.shares!==e.shares||f.averagePrice!==e.price||f.fees!==e.cost||
       !f.draw||!isDeepStrictEqual(e.draw,f.draw))throw Error('逐档成交不符 '+date);
    const trade:FundDay['trades'][number]={...base,shares:f.shares,cost:f.fees,price:f.averagePrice,matching:f,
      requestedShares:f.requestedShares,status:f.unfilledShares?'部分成交':'已成交'};
    if(sell){
      const h=held!;
      trade.openedOn=h.bought;
      const cost=money(h.cost*f.shares/h.shares);
      trade.soldCost=cost;trade.realizedPnl=money(f.gross-f.fees-cost);
      h.shares-=f.shares;quantity-=f.shares;h.cost=money(h.cost-cost);cash=money(cash+f.gross-f.fees);
      if(!h.shares)held=undefined;
    }else{
      const cost=money(f.gross+f.fees);
      if(cost>quantity||cost>cash)throw Error('分钟买入超出预算');
      cash=money(cash-cost);
      held={code,name:name(code),shares:f.shares,cost,bought:date,trend:'早盘隔夜',factor:0,close:f.averagePrice,entryPrice:f.averagePrice};
    }
    trades.push(trade);
  }
  const positions:Position[]=[];
  if(held){
    const pos=end.positions[held.code],close=live&&live.at<900?pos?.mark:t.stocks.find(x=>x.code===held!.code)?.mark;
    if(!pos||pos.shares!==held.shares||!close||pos.mark!==close||pos.date!==held.bought)throw Error('分钟持仓数量、日期或估值不符 '+date);
    held.close=close;positions.push(held);
  }
  if(Object.keys(end.positions).length!==positions.length||cash!==end.cash||money(cash+(held?held.close*held.shares:0))!==equity)
    throw Error('分钟现金与持仓核对失败 '+date);
  const day:FundDay={date,generated,cash,equity,positions,trades,benchmark,...(corporateActions.length?{corporateActions}:{}),omissions,review:[],evidence:[],
    pending:live&&live.at<900?(order?.action==='signal'&&order.time===live.at?
      [{code:order.code,name:name(order.code),signal:date,side:'买入',reason:order.reason,budget:quantity}]:
      held&&order?.action==='exit'&&quantity>0?[{code:held.code,name:held.name,signal:date,side:'卖出',reason:order.reason}]:[]):
      held&&held.bought<date?[{code:held.code,name:held.name,signal:date,side:'卖出',reason:'退出受阻，次日继续'}]:[],
    previous:prior?hash(prior):'',snapshot:hash(board),gaps:[]};
  const market=t.sha,model=t.morning.sha,index=t.benchmarkSha;
  day.minuteMatch={inputs,events,market,model,index,hash:hash([inputs,events,market,model,index]),output:output(day)};
  return {day,frame:selectionFrame(board),readings};
}
