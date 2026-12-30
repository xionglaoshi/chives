import {exclusionReference} from './company-actions.js';
import type {MorningRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {MinuteStock,Tape} from './minute-tape.js';
import {rowAt,fill,type Depth,type MatchEvidence,type MinuteAccount,type MinuteEvent} from './minute-engine.js';
import {score} from './morning-factors.js';

const money=(v:number)=>Math.round(v*100)/100;
const log=(v:number)=>Math.log1p(Math.max(0,v));
function average(b:ReturnType<typeof rowAt>){
  const x=b.amount>0?Math.min(b.high*100,Math.max(b.low*100,b.amount*100/b.volume)):100*b.price;
  return (x%1===.5?Math.round(x/2)*2:Math.round(x))/100;
}
function bars(t:Tape,s:MinuteStock,until:number){
  const out:ReturnType<typeof rowAt>[]=[];
  for(let i=0;i<s.count;i++){
    const off=(s.off+i)*32;
    if(t.bytes.readUInt32LE(off)>until)break;
    out.push(rowAt(t.bytes,off));
  }
  return out;
}
type Candidate={time:number;s:MinuteStock;excess:number;weight:number;details:Record<string,number>};
export type MorningReadings={date:string;minute:number;hot?:number;stocks:Map<string,Record<string,number>>;
  held?:{code:string;price:number;gain:number;open:number;mean:number;trimmed:boolean;initial:number}};
// Optional, ephemeral observations for the local workbench. Not written to trading receipts.
export function morningSignals(t:Tape,r:MorningRule,p:ExecutionPolicy,until:number,readings?:MorningReadings){
  const f=t.morning;
  if(!f||f.date!==t.date||t.benchmark!=='csi300')throw Error('无同日早盘因子或同步基准');
  const market=new Map(t.market.filter(([m,,n])=>m<=until&&n>0).map(([m,x])=>[m,x]));
  const signals:Candidate[]=[],counts:Record<string,number>={};
  const skip=(key:string)=>{counts[key]=(counts[key]??0)+1;};
  let higher=0,den=0,eligible=0;
  for(const s of t.stocks){
    if(!s.eligible||!s.count||s.age!==1)continue;
    const open=rowAt(t.bytes,32*s.off);
    if(open.t!==570||!open.open)continue;
    den++;higher+=Number(open.open>s.prev);
  }
  const hot=den?higher/den:0;
  if(readings&&den)readings.hot=100*hot;
  for(const s of t.stocks){
    if(!s.eligible||!s.hit||s.hit>r.limitDays||p.allowCodes&&!p.allowCodes.includes(s.code)||p.excludeCodes?.includes(s.code))continue;
    eligible++;
    const broad=!!den&&100*hot>=r.openingBreadth;
    const track=readings&&readings.minute>=r.start&&readings.minute<=r.last;
    if(!broad){skip('昨日封板股高开不足');if(!track)continue;}
    const code=s.code.slice(0,6),history=f.stocks[code];
    if(!history?.[0]||!s.count){skip('缺参考或行情');continue;}
    const rows=bars(t,s,Math.min(until,r.last)),auction=rows[0];
    if(!auction?.open||auction.t!==570){skip('缺开盘价');continue;}
    const gap=Number((100*(auction.open/s.prev-1)).toFixed(9));
    if(gap>r.gapMax){skip('开盘涨幅');if(!track)continue;}
    let high=0,highAt=0,bad=0,V=0,A=0,expected=570;
    const prices:number[]=[],volumes:number[]=[],amounts:number[]=[];
    for(const b of rows){
      if(b.t!==expected++){skip('行情断档');break;}
      const m=b.t-570;
      prices[m]=b.price;volumes[m]=b.volume;
      if(!b.volume||!b.price)continue;
      if(!Number.isFinite(b.amount)||b.amount<=0||b.low<=0||b.low>b.price||b.high<b.price){skip('无有效成交额或价格');break;}
      amounts[m]=b.volume*average(b);
      V+=b.volume;A+=b.amount;
      const vwap=A/V;
      if(m&&b.price<vwap-1e-7)bad=b.t;
      if(b.high>high){high=b.high;highAt=b.t;}
      if(track&&b.t===readings.minute&&(!t.observed||t.observed[s.code]?.includes(b.t))){
        const index=market.get(b.t);
        readings.stocks.set(s.code,{price:b.price,cap:b.price*s.total/1e8,gap,gain:100*(b.price/s.prev-1),
          ...(index!=null?{index}:{}),volume:100*V/history[0],ratio:V*240/(m*s.adv),pull:100*(1-b.price/high),
          support:Number(highAt<b.t&&b.price<high&&bad<highAt),dev:100*(b.price/vwap-1),vwap,up:s.up});
      }
      if(!broad||gap>r.gapMax||b.t<r.start||highAt>=b.t||b.price>=high||bad>=highAt||b.price>=s.up)continue;
      if(t.observed&&!t.observed[s.code]?.includes(b.t))continue;
      const gain=(b.price/s.prev-1)*100,cap=b.price*s.total/1e8,idx=market.get(b.t),vol=V/history[0],ratio=V*240/(m*s.adv);
      const pull=(1-b.price/high)*100,dev=(b.price/vwap-1)*100;
      if(idx==null||idx<r.indexMin||gain<idx||gain<=r.gainAbove+1e-7||cap<r.capMin||cap>r.capMax||
         vol*100<r.volumePct||ratio<r.minRatio||pull>r.pullPct+1e-7||dev>r.devPct+1e-7)continue;
      const context=f.frames[570+Math.floor(m/5)*5]?.[code];
      if(f.model?.seal2&&!context){skip('缺同期行业行情');continue;}
      const sum=(a:number[],lag:number,n:number)=>a.slice(m-lag-n+1,m-lag+1).reduce((v,x)=>v+(x||0),0);
      const mean=sum(prices,0,5)/5,osc=Math.sqrt(prices.slice(m-4,m+1).reduce((v,x)=>v+(x-mean)**2,0)/5)*100/b.price;
      const shrink=b.volume/Math.max(1,sum(volumes,1,4)/4),vr=sum(amounts,0,2)/2/Math.max(1,sum(amounts,2,3)/3);
      const h=(i:number)=>history[i]??NaN,c=(i:number)=>context?.[i]??NaN;
      const turn=100*V/s.floating;
      const values=[m,s.hit,cap,gap,gain,pull,dev,Math.log(Math.max(ratio,.1)),log(vol),Number(high>=s.up),
        sum(amounts,0,5)/1e8,log(shrink),log(vr),100*(b.price/prices[m-5]!-1),100*(b.price/prices[m-2]!-1),
        osc,(gain-gap)/m,log(turn),idx,hot,c(0),c(1),c(2),c(3),c(4),log(c(5)),log(c(6)),
        h(1),log(h(2)),h(3),h(4),h(5),h(6),h(7),h(8),h(9),log(h(10)),log(h(11)),(h(12)+1)/(h(11)+2),h(13)/5];
      const seal=score(f.model?.seal2,values),pv=score(f.model?.seal1,values);
      const current=readings?.minute===b.t?readings.stocks.get(s.code):undefined;
      if(current)current.seal=seal;
      if(seal<r.minScore){skip('封板评分不足');continue;}
      const weight=(shrink>r.burst?r.burstPct:pv<r.pvFloor?r.weakPct:p.maxSinglePct)/100;
      signals.push({time:b.t,s,excess:gain-idx,weight,
        details:{price:b.price,change:gain,market:idx,highAt,vwap,ratio,cap,turn,weight,seal,pv,shrink,hot}});
    }
  }
  signals.sort((a,b)=>a.time-b.time||b.excess-a.excess||a.s.code.localeCompare(b.s.code));
  return {signals,eligible,counts};
}

export function morningDay(t:Tape,r:MorningRule,p:ExecutionPolicy,prior:MinuteAccount,until:number,depth?:Depth,
                            pool=morningSignals(t,r,p,until)){
  const account=structuredClone(prior),events:MinuteEvent[]=[],held=Object.values(account.positions);
  if(held.length>1||t.date<=prior.last)throw Error('持仓或时钟无效');
  let release=570,dividend=0;
  let heldReading:MorningReadings['held'];
  const h=held[0];
  if(h){
    if(h.date>=t.date||!h.entryPrice||h.sealed==null)throw Error('缺原始买入证据');
    const code=h.code,s=t.stocks.find(a=>a.code===code);
    const action=t.cashActions?.find(x=>x.code===code&&x.exDate===t.date);
    if(action){
      dividend=money(h.shares*action.cashPerShare);
      h.entryPrice=money(h.entryPrice-action.cashPerShare);
      if(h.entryPrice<=0)throw Error('分派后成本异常');
    }
    if(!s||!s.count||Math.abs(s.prev-exclusionReference(h.mark,t.cashActions??[],code,t.date))>.005)throw Error('持仓行情或除权基准待核 '+code+' '+t.date);
    const due=h.sealed?r.sealedBy:r.otherBy,qty=h.shares;
    let opening=0,vol=0,amount=0,trimmed=false,sent=0,pending=0;
    const sell=(time:number,shares:number,reason:string)=>{
      pending=shares;sent=time;events.push({action:'exit',code,time,shares,reason});
    };
    for(const b of bars(t,s,until)){
      if(!b.volume||!b.price)continue;
      opening||=b.open||b.price;
      if(t.observed&&!t.observed[code]?.includes(b.t)){
        h.mark=b.price;vol+=b.volume;amount+=average(b)*b.volume;continue;
      }
      if(pending&&b.t>sent&&b.t<=896&&b.t!==780){
        const audit:MatchEvidence={};
        const deal=fill(s,b,r,true,pending,depth,t.date,audit);
        if(deal){
          const {price,gross,cost,shares}=deal;
          h.shares-=shares;pending-=shares;account.cash=money(account.cash+gross-cost);
          events.push({...audit,action:'sell',code,time:b.t,price,cost,shares,order:sent,reason:h.shares?'分笔卖出':'完成退出'});
        }else events.push({...audit,...(t.observed&&!audit.draw&&!audit.gap?{gap:'委托后未取得有效分钟成交'}:{}),action:'miss',code,time:b.t,order:sent,reason:'卖单受阻，保留余量'});
      }
      if(!h.shares){delete account.positions[code];release=b.t;break;}
      h.mark=b.price;vol+=b.volume;amount+=average(b)*b.volume;
      const ret=100*(Math.round(b.price*100)/Math.round(h.entryPrice*100)-1);
      if(b.t===until&&until<900)heldReading={code,price:b.price,gain:ret,open:opening,mean:amount/vol,trimmed,initial:qty};
      if(pending===h.shares)continue;
      if(h.delayed||ret<=-r.hardLoss||(b.t>=571&&ret<=-r.softLoss&&b.price<opening&&b.price<amount/vol))
        sell(b.t,h.shares,h.delayed?'补卖余量':'弱势退出');
      else if(b.t>=due)sell(b.t,h.shares,h.sealed?'封板到期':'未封到期');
      else if(!trimmed&&ret>=r.trimGain&&qty>=200){sell(b.t,Math.floor(qty/200)*100,'浮盈减半');trimmed=true;}
    }
    if(until===900&&h.shares){h.delayed=true;h.mark=s.mark??h.mark;}
  }
  if(!Object.keys(account.positions).length){
    const signal=pool.signals.find(x=>x.time>=release&&x.time<=until&&x.s.code!==h?.code);
    if(signal){
      const {s,time,weight,details}=signal,code=s.code;
      events.push({action:'signal',code,time,details,reason:'回踩确认，预算 '+Math.round(100*weight)+'%，封板评分 '+details.seal!.toFixed(4)});
      if(time+1<=until){
        const series=bars(t,s,until),bar=series.find(b=>b.t===time+1&&(!t.observed||t.observed[code]?.includes(b.t)));
        const budget=money(account.cash*Math.min(weight,p.maxSinglePct/100,p.maxTotalPct/100));
        const audit:MatchEvidence={};
        const deal=bar&&fill(s,bar,r,false,budget,depth,t.date,audit);
        if(!deal)events.push({...audit,...(t.observed&&!audit.draw&&!audit.gap?{gap:'委托后未取得有效分钟成交'}:{}),action:'miss',code,time:time+1,order:time,reason:'下一分钟无可核实的成交或盘口判定未通过'});
        else{
          const {shares,price,gross,cost}=deal;
          account.cash=money(account.cash-gross-cost);
          const last=series.findLast(b=>b.t>time&&b.volume>0&&b.price>0)!.price;
          const mark=until===900?s.mark??last:last;
          account.positions[code]={date:t.date,code,shares,entryPrice:price,mark,cost:gross+cost,
            volumes:{},delayed:false,...(until===900?{sealed:mark===s.up}:{})};
          events.push({...audit,action:'buy',code,time:time+1,order:time,shares,price,cost,reason:audit.draw?.model==='depth-imbalance-v1'?'盘口模拟买入':'分钟均价估算买入'});
        }
      }
    }
  }
  if(until===900){
    account.last=t.date;
    if(h&&dividend){
      account.cash=money(account.cash+dividend);
      events.push({action:'dividend',time:900,code:h.code,reason:'登记日持仓现金分派，税前 '+dividend+' 元'});
    }
  }
  const equity=money(account.cash+Object.values(account.positions).reduce((n,p)=>n+p.shares*p.mark,0));
  if(account.cash<0||!Number.isFinite(equity))throw Error('早盘账户无法核算');
  return {account,events,counts:pool.counts,eligible:pool.eligible,equity,...(heldReading?{heldReading}:{})};
}
