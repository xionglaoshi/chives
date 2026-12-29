import type {IntradayRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {MinuteStock,Tape} from './minute-tape.js';
import {fees,lot,matchOpening,verifiedBook,type Tick} from './fund-execution.js';

export const clock=(at:number)=>String(Math.floor(at/60)).padStart(2,'0')+':'+String(at%60).padStart(2,'0');
const money=(n:number)=>Math.round(n*100)/100;
const next=(at:number)=>at===690?781:at+1;
const elapsed=(at:number)=>at-570-(at>690?90:0);
type Position={code:string;date:string;shares:number;mark:number;cost:number;volumes:Record<number,number>;delayed:boolean};
export type MinuteAccount={cash:number;positions:Record<string,Position>;last:string};
export const initialAccount=():MinuteAccount=>({cash:1e6,positions:{},last:''});
export type Depth=ReadonlyMap<string,Tick>;
const visible=(depth:Depth,s:MinuteStock,at:number,date:string)=>{
  const tick=depth.get(s.code+'@'+at);
  if(!tick||tick.code!==s.code||tick.prev_close!==s.prev||tick.limit_up!==s.up||tick.limit_down!==s.lo||
     !Number.isFinite(tick.volume_shares)||tick.volume_shares<=0||!verifiedBook(tick)||
     Date.parse(tick.quote_time)!==Date.parse(date+'T'+clock(at)+':00+08:00'))return;
  return tick;
};
export type MinuteEvent={code:string;time:number;action:'signal'|'buy'|'exit'|'sell'|'hold'|'miss';reason:string;
  order?:number;price?:number;shares?:number;cost?:number;details?:Record<string,number>};
type Signal={s:MinuteStock;time:number;ratio:number;details:Record<string,number>};
type Row={t:number;open:number;high:number;low:number;price:number;volume:number;amount:number};
const rowAt=(bytes:Buffer,off:number):Row=>({
  t:bytes.readUInt32LE(off),open:bytes.readUInt32LE(off+4)/100,high:bytes.readUInt32LE(off+8)/100,
  low:bytes.readUInt32LE(off+12)/100,price:bytes.readUInt32LE(off+16)/100,
  volume:bytes.readUInt32LE(off+20),amount:bytes.readDoubleLE(off+24),
});
function valid(r:Row){
  return r.low>0&&r.high>=Math.max(r.price,r.open)&&r.low<=Math.min(r.price,r.open)&&
    Number.isFinite(r.amount)&&r.amount>=0&&(r.volume===0?r.amount===0:r.amount>0);
}
function scan(tape:Tape,s:MinuteStock,r:IntradayRule,market:Map<number,number>,until:number,
              counts:Record<string,number>):Signal|undefined {
  const drop=(key:string)=>{counts[key]=(counts[key]??0)+1;return undefined;};
  if(!s.eligible||s.count===0)return drop('缺参考或行情');
  let volume=0,amount=0,peak=0,highAt=0,expected=571,confirmed=0,level=0;
  const reasons=['涨幅','量比','换手','市值','相对强弱','新高后回踩'];
  for(let i=0;i<s.count;i++){
    const off=(s.off+i)*32;
    const at=tape.bytes.readUInt32LE(off);
    if(at>Math.min(until,r.last))break;
    const bar=rowAt(tape.bytes,off);
    // Some feeds break the reopening uncross out of 13:01. Include volume once, no extra elapsed minute.
    if(!(at===570&&i===0||at===780&&expected===781)&&at!==expected||!valid(bar))return drop('行情断档');
    expected=next(at);
    volume+=bar.volume;amount+=bar.amount;
    if(!bar.volume){confirmed=0;continue;}
    const vwap=amount/volume;
    if(at>570&&(r.support==='low'?bar.low:bar.price)+1e-7<vwap)return drop('均线失守');
    const fresh=bar.high>peak&&peak>0;
    if(fresh)highAt=at;
    peak=Math.max(peak,bar.high);
    if(at<r.start)continue;
    const strong=market.get(at);
    if(strong===undefined)return drop('基准缺失');
    const change=100*(bar.price/s.prev-1);
    const ratio=volume*240/(elapsed(at)*s.adv);
    const turn=volume*100/s.floating,cap=bar.price*s.total/1e8;
    const stage=change+1e-8<r.changeLow||change>=r.changeHigh-1e-8?0:ratio<r.minRatio?1:
      turn<r.turnLow||turn>r.turnHigh?2:cap<r.capMin||cap>r.capMax?3:change<=strong?4:5;
    level=Math.max(level,stage);
    if(stage<5||!highAt||highAt>=at||bar.price>=peak||bar.price>vwap*(1+r.touchPct/100)){
      confirmed=0;continue;
    }
    if(++confirmed>=r.confirmBars)return {s,time:at,ratio,details:{highAt,peak,vwap,price:bar.price,change,ratio,turn,cap,market:strong}};
  }
  return drop(expected<=Math.min(until,r.last)?'分钟不足':reasons[level]!);
}
function value(account:MinuteAccount){
  return money(account.cash+Object.values(account.positions).reduce((n,p)=>n+p.mark*p.shares,0));
}
function fill(s:MinuteStock,bar:Row,r:IntradayRule,sell:boolean,max:number,depth:Depth|undefined,date:string){
  const unit=lot(s.code);
  if(!unit||!bar.volume||!valid(bar)||!s.lo||!s.up||bar.high>s.up+.001||bar.low<s.lo-.001||
     (sell?bar.low<=s.lo:bar.high>=s.up))return;
  if(depth&&unit){
    const quote=visible(depth,s,bar.t,date);
    if(!quote||quote.price!==bar.price)return;
    // The quote may contain cumulative volume. The strategy caps participation in this bar only.
    const capacity=Math.min(quote.volume_shares,Math.floor(bar.volume*r.capacityBps/10000));
    const order=matchOpening({...quote,volume_shares:capacity},unit,sell,sell?max:0,sell?0:max);
    if(!('fill' in order))return;
    const {averagePrice:price,shares,fees:cost,gross}=order.fill;
    if(price<bar.low-.001||price>bar.high+.001)return;
    return {price,shares,cost,gross};
  }
  // Match only inside the following continuous interval. Touching a limit is ambiguous without depth.
  const vwap=bar.amount/bar.volume;
  if(vwap<bar.low-.011||vwap>bar.high+.011)return;
  const price=sell?Math.max(bar.low,Math.floor(vwap*(100-r.slipBps/100))/100):
    Math.min(bar.high,Math.ceil(vwap*(100+r.slipBps/100))/100);
  const bound=Math.min(unit.max,bar.volume*r.capacityBps/10000,sell?max:max/price);
  let shares=Math.floor(bound/unit.step)*unit.step;
  while(shares>=unit.min){
    const gross=money(price*shares),cost=fees(gross,sell);
    if(sell||gross+cost<=max)return {price,shares,cost,gross};
    shares-=unit.step;
  }
}
function previousVolumes(t:Tape,s:MinuteStock,until:number){
  const values:Record<number,number>={};
  let sum=0,expected=571;
  for(let i=0;i<s.count;i++){
    const b=rowAt(t.bytes,(s.off+i)*32);
    if(b.t>until||b.t!==expected&&!(b.t===570&&!i||b.t===780&&expected===781)||!valid(b))break;
    sum+=b.volume;values[b.t]=sum;expected=next(b.t);
  }
  return values;
}

// This reducer always starts from the last completed close. Truncating the input at any
// exchange minute must reproduce the exact same order/event prefix, including failed attempts.
export function minuteDay(t:Tape,rule:IntradayRule,p:ExecutionPolicy,prior:MinuteAccount,until=900,depth?:Depth){
  if((t.benchmark??'main-equal')!==rule.benchmark)throw Error('分钟基准与策略不一致');
  if(t.date<=prior.last||!Number.isInteger(until)||until<570||until>900)throw Error('盘中时钟重复或越界');
  const account=structuredClone(prior),events:MinuteEvent[]=[],counts:Record<string,number>={};
  const byCode=new Map(t.stocks.map(s=>[s.code,s]));
  const market=new Map(t.market.filter(([at,m,n])=>at<=until&&Number.isFinite(m)&&n>0).map(([at,m])=>[at,m]));
  const signals:Signal[]=[],held=Object.values(account.positions);
  const cursors=new Map<string,number>();
  const sold=new Set<string>();
  const exits=new Map<string,{high:number;line:boolean;locked:boolean;sent:number;volume:number;valid:boolean;expected:number}>();
  for(const h of held){
    if(h.date>=t.date)throw Error('可卖日期不符');
    exits.set(h.code,{high:0,line:true,locked:false,sent:0,volume:0,valid:true,expected:571});
    if(!byCode.has(h.code))events.push({code:h.code,time:570,action:'miss',reason:'持仓缺参考，顺延'});
  }
  let eligible=0;
  for(const s of t.stocks){
    const age=rule.limitStyle==='close'?s.age:s.hit;
    if(!age||age>rule.limitDays||p.allowCodes&&!p.allowCodes.includes(s.code)||p.excludeCodes?.includes(s.code))continue;
    eligible++;
    const candidate=scan(t,s,rule,market,until,counts);
    if(candidate)signals.push(candidate);
  }
  signals.sort((a,b)=>a.time-b.time||b.ratio-a.ratio||a.s.code.localeCompare(b.s.code));
  const active=new Set(held.map(h=>h.code));
  const pending=new Map<string,Signal>();
  let buys=0,idx=0;
  for(let at=570;at<=until;at=next(at)){
    const bars=new Map<string,Row>();
    for(const code of active){
      const s=byCode.get(code);if(!s)continue;
      let i=cursors.get(code)??0;
      while(i<s.count&&t.bytes.readUInt32LE((s.off+i)*32)<at){
        if(at===781&&t.bytes.readUInt32LE((s.off+i)*32)===780){
          const x=exits.get(code),reopen=rowAt(t.bytes,(s.off+i)*32);
          if(x&&valid(reopen)&&reopen.volume>0){x.volume+=reopen.volume;x.line=x.line&&reopen.low===s.up;}
        }
        i++;
      }
      cursors.set(code,i);
      if(i>=s.count||t.bytes.readUInt32LE((s.off+i)*32)!==at)continue;
      const b=rowAt(t.bytes,(s.off+i)*32);
      if(!valid(b))continue;
      bars.set(code,b);
      const h=account.positions[code];
      if(h&&b.volume>0)h.mark=b.price;
    }
    for(const [code,x] of exits){
      const h=account.positions[code],b=bars.get(code),s=byCode.get(code);
      if(!h||!s)continue;
      if(!b){
        if(at===rule.exitBy||at===571&&h.delayed)events.push({code,time:at,action:'miss',reason:'卖出检查缺行情，继续跟踪'});
        continue;
      }
      if(at!==570&&at!==x.expected)x.valid=false;
      x.expected=next(at);
      x.volume+=b.volume;
      if(!b.volume)continue;
      x.high=Math.max(x.high,b.high);
      x.line=x.line&&b.low===s.up;
      if(at<571||at>896)continue;
      if(x.sent){
        const result=fill(s,b,rule,true,h.shares,depth,t.date);
        if(result){
          const {price,shares,cost,gross}=result;
          account.cash=money(account.cash+gross-cost);
          h.shares-=shares;
          events.push({code,time:at,order:x.sent,action:'sell',reason:h.shares?'部分卖出':'完成退出',price,shares,cost});
          if(!h.shares){delete account.positions[code];active.delete(code);sold.add(code);}
        }else if(at===next(x.sent))events.push({code,time:at,order:x.sent,action:'miss',reason:'无法卖出，等待后续可成交分钟'});
        continue;
      }
      if(!h.delayed&&at<rule.exitFrom)continue;
      const quote=depth?visible(depth,s,at,t.date):undefined;
      const book=quote?.price===b.price?quote.order_book:undefined;
      const stillLocked=rule.holdLimit&&x.valid&&b.price===s.up&&
        (!depth||book?.bids[0]?.price===s.up&&!book.asks.length)&&
        (x.line||x.volume<(h.volumes[at]??0));
      if(stillLocked&&!h.delayed){
        if(!x.locked)events.push({code,time:at,action:'hold',reason:depth?'已见涨停买盘且无卖盘':x.line?'一字涨停价格近似':'同期缩量涨停价格近似'});
        x.locked=true;continue;
      }
      if(x.locked||h.delayed||at>=rule.exitBy||b.price<=x.high*(1-rule.pullbackPct/100)){
        x.sent=at;
        events.push({code,time:at,action:'exit',reason:h.delayed?'顺延退出':x.locked?'开板或缩量例外失效':
          at>=rule.exitBy?'早盘期限':'冲高回落',details:{peak:x.high,price:b.price}});
      }
    }
    for(const [code,o] of pending){
      if(at<=o.time)continue;
      pending.delete(code);
      const b=bars.get(code),nav=value(account);
      const budget=Math.min(account.cash,nav*Math.min(p.fixedAllocationPct!,p.maxSinglePct)/100,
        account.cash-nav*(1-p.maxTotalPct/100));
      const full=Object.keys(account.positions).length>=p.maxPositions||buys>=(p.maxDailyBuys??Infinity);
      const deal=b&&!full&&at<=896&&at===next(o.time)?fill(o.s,b,rule,false,budget,depth,t.date):undefined;
      if(!deal){
        events.push({code,time:at,action:'miss',order:o.time,reason:full?'仓位或每日笔数上限':'下一分钟缺行情、触板或可成交量不足'});
        active.delete(code);continue;
      }
      const {price,shares,cost,gross}=deal;
      buys++;
      account.cash=money(account.cash-gross-cost);
      account.positions[code]={code,shares,mark:b!.price,date:t.date,cost:gross+cost,volumes:{},delayed:false};
      events.push({code,time:at,order:o.time,action:'buy',price,shares,cost,reason:depth?'按下一分钟可见盘口撮合':'按下一分钟量价撮合'});
    }
    while(signals[idx]?.time===at){
      const o=signals[idx++]!,code=o.s.code;
      if(account.positions[code]||sold.has(code))continue;
      events.push({code,time:at,action:'signal',reason:'新高后回踩确认',details:o.details});
      pending.set(code,o);active.add(code);
    }
  }
  if(until===900){
    for(const h of Object.values(account.positions)){
      const s=byCode.get(h.code);
      if(s?.mark&&s.mark>0)h.mark=s.mark;
      h.volumes=s?previousVolumes(t,s,896):{};
      const x=exits.get(h.code);
      h.delayed=!!x&&(!x.locked||!!x.sent);
      if(h.delayed)events.push({code:h.code,time:900,action:'miss',reason:'卖出未完成，持仓跨日'});
    }
    account.last=t.date;
  }
  return {account,events,eligible,counts,equity:value(account)};
}
