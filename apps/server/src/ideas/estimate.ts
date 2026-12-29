import {z} from 'zod';
import {executionPolicy} from '../api/execution.js';
import {paperPath,volumeDraw,type DrawReceipt} from '../strategies/liquidity-dice.js';
import {fees,lot} from '../strategies/fund-execution.js';
import {fixedAllocations,type Allocation} from '../strategies/fund-decisions.js';
import {room,withinLimits} from '../strategies/fund-limits.js';
import type {Position} from '../strategies/fund.js';

export const assumptions=z.strictObject({
  fixedAllocationPct:z.number(),maxSinglePct:z.number(),maxTotalPct:z.number(),maxPositions:z.number(),
  exitDays:z.number().int().min(2).max(120),slippage:z.number().int().min(0).max(200)
}).refine(({exitDays,slippage,...policy})=>executionPolicy.safeParse(policy).success);
export type Bar={warm:number[];date:string;code:string;open:number|null;close:number|null;factor:number|null;
  volume?:number|null;flat:boolean;base:{limit?:number|null;passed:boolean|null}[];filters:{value:number|null;passed:boolean|null}[]};
type RoundTrip={signal:string;bought:string;entry:number;entryCost:number;adjustment:number;
 exitSignal:string;exitClose:number;exitMean:number;grossChange:number;net:number};
type Step={draw?:DrawReceipt;signal?:string;budget?:number;adjustment?:number;roundTrip?:RoundTrip;date:string;code:string;action:string;reason:string;price?:number;shares?:number;cost?:number};
const cent=(v:number)=>Math.round(v*100)/100;

export function estimate(rows:Bar[],params:z.infer<typeof assumptions>,filtered:boolean){
  const {exitDays,slippage,...policy}=params;
  const guard={policy,blocked:[]};
  const byDay=new Map<string,Map<string,Bar>>();
  for(const b of rows){
    if(!byDay.has(b.date))byDay.set(b.date,new Map());
    byDay.get(b.date)!.set(b.code,b);
  }
  // Isolated daily estimate only. Never consult the execution day's final
  // turnover at its open. The previous session supplies a 1% capacity proxy.
  const priorVolume=new Map<string,number>();
  const risk=(date:string,code:string,sell:boolean,shares:number)=>{
    const volume=priorVolume.get(code);
    if(!volume)return {};
    const draw=volumeDraw(code,date+'T09:30:00+08:00',sell,shares,shares,Math.floor(volume/100),paperPath);
    return {draw};
  };
  const history=new Map<string,number[]>();
  const trades:Step[]=[];
  const curve:{date:string;equity:number;cash:number;positions:number}[]=[];
  let cash=1_000_000,peak=cash,drawdown=0,totalFees=0,turnover=0,empty=0,missing=0;
  let holdings:Position[]=[];
  let buys:Allocation=[];
  const exits=new Map<string,{exitSignal:string;exitClose:number;exitMean:number}>();
  const entries=new Map<string,Pick<RoundTrip,'signal'|'bought'|'entry'|'entryCost'|'adjustment'>>();
  let signal='';
  for(const [date,bars] of [...byDay].sort(([a],[b])=>a.localeCompare(b))){
    for(const h of holdings){
      const b=bars.get(h.code);
      if(!b?.open||!b.factor)return {complete:false,stopped:date+' '+h.code+' 缺持仓报价',curve,trades};
      if(h.factor!==b.factor){
        // Keep share counts and book the adjustment as a proxy cash distribution.
        const delta=cent(h.shares*b.open*(b.factor/h.factor-1));
        cash=cent(cash+delta);
        const entry=entries.get(h.code)!;
        entry.adjustment=cent(entry.adjustment+delta);
        trades.push({date,code:h.code,adjustment:delta,action:'复权估算',reason:'用开盘价折算因子变动，现金调整 '+delta+' 元，非实际分红记录'});
        h.factor=b.factor;
      }
      h.close=b.open;
    }
    for(const [code,exit] of exits){
      const b=bars.get(code)!;
      const h=holdings.find(x=>x.code===code)!;
      if(b.flat||!b.open){trades.push({date,code,action:'待卖',reason:'无可验证价格区间，顺延'});continue;}
      const receipt=risk(date,code,true,h.shares);
      if(receipt.draw&&!receipt.draw.filled){trades.push({...receipt,date,code,action:'待卖',reason:'前日成交容量估算未通过'});continue;}
      const price=cent(b.open*(1-slippage/10000)),gross=cent(price*h.shares),cost=fees(gross,true);
      cash=cent(cash+gross-cost);totalFees+=cost;turnover+=gross;
      const entry=entries.get(code)!;
      const grossChange=cent(gross-cent(entry.entry*h.shares));
      const net=cent(grossChange+entry.adjustment-entry.entryCost-cost);
      entries.delete(code);
      trades.push({...receipt,date,code,action:'卖出',price,shares:h.shares,cost,roundTrip:{...entry,...exit,grossChange,net},reason:'此前收盘跌破均线'});
      holdings=holdings.filter(x=>x.code!==code);
      exits.delete(code);
    }
    for(const {code,budget} of buys){
      const b=bars.get(code),unit=lot(code);
      const limit=room(guard,cash,holdings,[],code);
      const skip=(reason:string)=>trades.push({date,code,action:'未买',signal,budget,reason});
      if(!b?.open||!b.factor||b.flat||!unit){skip('报价缺失、单一价格或未知交易单位');continue;}
      if(!limit.budget){skip(limit.reason);continue;}
      const price=cent(b.open*(1+slippage/10000)),available=Math.min(cash,budget,limit.budget);
      let shares=Math.min(unit.max,Math.floor(available/price/unit.step)*unit.step);
      while(shares>=unit.min){
        const gross=cent(price*shares),cost=fees(gross,false);
        const pos:Position={code,name:code,shares,cost:gross+cost,close:price,factor:b.factor,bought:date,trend:''};
        if(cent(gross+cost)<=available&&withinLimits(policy,cent(cash-gross-cost),[...holdings,pos])){
          const receipt=risk(date,code,false,shares);
          if(receipt.draw&&!receipt.draw.filled){
            trades.push({...receipt,date,code,action:'未买',signal,budget,reason:'前日成交容量估算未通过'});break;
          }
          cash=cent(cash-gross-cost);holdings.push(pos);totalFees+=cost;turnover+=gross;
          entries.set(code,{signal,bought:date,entry:price,entryCost:cost,adjustment:0});
          trades.push({...receipt,date,code,action:'买入',signal,budget,reason:'上次收盘入选，按开盘价和滑点估算',price,shares,cost});break;
        }
        shares-=unit.step;
      }
      if(shares<unit.min)skip('计入费用和交易单位后无合规数量');
    }
    priorVolume.clear();
    for(const row of bars.values())if(row.volume&&Number.isFinite(row.volume)&&row.volume>0)priorVolume.set(row.code,row.volume);
    const eligible:Bar[]=[];
    for(const b of bars.values()){
      const {code,close,factor}=b;
      if(!close||!factor){history.delete(code);missing++;continue;}
      const prices=history.get(code)??b.warm.slice(1-exitDays);
      prices.push(close*factor);if(prices.length>exitDays)prices.shift();
      history.set(code,prices);
      const held=holdings.find(h=>h.code===code);
      if(held){
        held.close=close;
        if(prices.length===exitDays&&close*factor<prices.reduce((a,v)=>a+v,0)/exitDays){
          if(!exits.has(code))trades.push({date,code,action:'退出信号',reason:'收盘跌破 '+exitDays+' 日均线'});
          if(!exits.has(code))exits.set(code,{exitSignal:date,exitClose:close,exitMean:prices.reduce((a,v)=>a+v,0)/exitDays/factor});
        }
      }else if(b.base.every(v=>v.passed)){
        // Both accounts rank by the same metric, just as fund_mechanical.evaluate
        // requires a finite rank even when the buy threshold is disabled.
        if(!Number.isFinite(b.filters[0]?.value)){
          trades.push({date,code,action:'拒买',budget:0,reason:'缺少排序指标，无法分配预算'});
        }else if(!filtered||b.filters.every(v=>v.passed))eligible.push(b);
      }
    }
    eligible.sort((a,b)=>(b.filters[0]?.value??-Infinity)-(a.filters[0]?.value??-Infinity)||a.code.localeCompare(b.code));
    const plans=fixedAllocations(guard,cash,holdings,[],eligible.map(({code})=>({code})));
    for(const p of plans)trades.push({date,code:p.code,action:p.budget?'入选':'拒买',reason:p.reason+' · 预算 '+p.budget});
    signal=date;
    buys=plans.filter(p=>p.budget>0);
    const equity=cent(cash+holdings.reduce((n,h)=>n+h.close*h.shares,0));
    if(!holdings.length)empty++;
    peak=Math.max(peak,equity);drawdown=Math.max(drawdown,1-equity/peak);
    curve.push({date,equity,cash,positions:holdings.length});
  }
  const equity=curve.at(-1)?.equity;
  return {complete:equity!==undefined,curve,trades,drawdown,fees:cent(totalFees),empty,missing,
    turnover:cent(turnover),equity,returnPct:equity===undefined?null:(equity/1e6-1)*100};
}

// Buy and hold the initial equal-weight basket. Never drop a missing constituent.
export function basket(rows:Bar[]){
 const days=[...new Set(rows.map(r=>r.date))].sort();
 const start=new Map(rows.filter(r=>r.date===days[0]).map(r=>[r.code,Number(r.close)*Number(r.factor)]));
 const totals=new Map<string,number>();
 for(const row of rows){
   if(!row.close||!row.factor||!start.get(row.code))return null;
   totals.set(row.date,(totals.get(row.date)??0)+row.close*row.factor/start.get(row.code)!);
 }
 if(rows.length!==start.size*days.length||!start.size)return null;
 return days.map(date=>({date,equity:cent(1e6*totals.get(date)!/start.size)}));
}
