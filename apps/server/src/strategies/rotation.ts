import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {ExecutionPolicy} from '../api/execution.js';
import type {WaveDay, WaveStock} from '../api/protocol.js';
import type {FundDay} from './fund.js';
import type {FundDecision,Allocation} from './fund-decisions.js';
import {room} from './fund-limits.js';
import {sessionCode} from './security-transition.js';

type Sector={name:string;alert:string;price:number;above:boolean;weak:boolean;fading:boolean;
  rising:boolean;excess:number|null;share:number|null;ratio:number|null;picks:string[]};
type Equity={name:string;sector:string;price:number;change:number|null;safe:boolean;lead:number|null;quality:number|null;
  disclosure:number;flow:number|null;percentile:number|null;change5:number|null;flowExit:boolean};
export type RotationFrame={day:string;market:number;market5:number;complete:boolean;count:number;missing:string[];
  riskHash:string;factorDay:string;financingDay:string|null;sectors:Record<string,Sector>;stocks:Record<string,Equity>};
type Slot={code:string;weight:number;sub:boolean;filled:boolean};
type Episode={source:string;signal:string;guard:number;age:number;base:number;index:number;peak:number;peakRatio:number;
  started:boolean;confirmed:boolean;second:number;weak:boolean;streak:number;target:number;
  slots:Slot[];retired:string[];result:number;traded:boolean;exit:string};
export type RotationState={episodes:Record<string,Episode>;high:number;losses:number;observed:boolean};
type Sell={code:string;name:string;reason:string;reduce?:number};
type Plan={state:RotationState;stocks:WaveStock[];buys:Allocation;sells:Sell[];notes:string[]};
const cents=(n:number)=>Math.round(n*100);
const sum=(values:number[])=>values.reduce((s,x)=>s+x,0);

export function rotationBoard(day:string,f:RotationFrame,asOf?:Date,risk?:{day:string;sha256:string;parentSha256?:string;states:Record<string,string>}):WaveDay{
  const generated=asOf?.toISOString()??new Date().toISOString();
  if(day!==f.day||!(f.market>0)||!Number.isFinite(f.market5)||f.factorDay>day||f.financingDay&&f.financingDay>=day||
     !f.count||f.count<.95*(f.count+f.missing.length)||f.complete&&Object.keys(f.sectors).length!==31)
    throw Error(day+' 行业轮动时点或覆盖异常');
  if(asOf&&(!risk||risk.day!==day||!f.riskHash||(risk.parentSha256??risk.sha256)!==f.riskHash))
    throw Error(day+' 融资轮动开盘风险来源不一致');
  const stocks:WaveStock[]=[];
  const seen=new Set<string>();
  for(const [key,row] of Object.entries(f.sectors)){
    if(!(row.price>0)||row.picks.length&&(!f.complete||row.picks.length<3||row.picks.length>6||!f.financingDay))
      throw Error(day+' 轮动行业组合不完整');
    for(const [i,code] of row.picks.entries()){
      const x=f.stocks[code];
      if(!x?.safe||!(x.price>0)||x.sector!==key||seen.has(code)||!Number.isFinite(x.lead)||!(x.flow!>0)||
        !(x.percentile!>=.7)||risk&&risk.states[code]!=='1'||i>=2&&(!(x.quality!>=.6)||!x.disclosure||x.disclosure>=+day.replaceAll('-','')))
        throw Error(day+' '+code+' 轮动入选证据不完整');
      seen.add(code);
      stocks.push({...stockRow(f,key,code,i,generated),events:[]});
    }
  }
  const coverage={status:'complete',valid:f.count,expected:f.count,originalCoverage:{expected:f.count+f.missing.length,valid:f.count},
    unavailable:Object.fromEntries(f.missing.map(c=>[c,'开盘风险待核'])),industryComplete:f.complete,
    ...(asOf?{researchOnly:true,researchAsOf:generated,openingRiskSha256:risk!.sha256}:{})};
  return {date:day,version:'rotation-v1',generated,rotation:f,coverage,stocks,picks:[]};
}
function stockRow(f:RotationFrame,key:string,code:string,index:number,knownAt:string):WaveStock{
  const x=f.stocks[code]!,g=f.sectors[key];
  const role=index<2?'龙头':'绩优';
  const reason=(g?.name??key)+' · '+role+' · 融资观察日 '+(f.financingDay??'缺数据')+
    '，五日融资净增占成交额 '+(x.flow===null?'待核':(x.flow*100).toFixed(3)+'%')+
    '，自身分位 '+(x.percentile===null?'待核':(x.percentile*100).toFixed(1)+'%')+
    '，三项排除检查'+(x.safe?'通过':'未通过或资料不足');
  return {code,name:x.name,round:1,price:x.price,change:x.change,gap:null,volumeRatio:null,category:role,
    reason,events:['观察'],entryChecks:[
      {stage:'观察',label:'三个不买条件全部排除',passed:x.safe,actual:+x.safe,threshold:1,operator:'eq'},
      {stage:'买入',label:'滞后五日融资强度',passed:x.flow===null?null:x.flow>0,actual:x.flow,operator:'gt',threshold:0},
      {stage:'买入',label:'融资强度分位',passed:x.percentile===null?null:x.percentile>=.7,actual:x.percentile,operator:'gte',threshold:.7}],
    evidence:{knownAt,sector:key,source:'申万一级行业 · 沪深300价格指数 · 沪深融资余额 · 已披露财报',
      mechanicalMetrics:{flow:x.flow,percentile:x.percentile,ratio:g?.ratio??null,excess:g?.excess??null,
        lead:x.lead,quality:x.quality,disclosure:x.disclosure||null,change5:x.change5}}};
}

// Reserve half the constrained budget proportionally, then distribute the rest by strength.
// A weak group surrenders only the shortfall and at most half its target.
export function rotationWeights(requests:{key:string;demand:number;score:number}[],cap:number){
  const total=sum(requests.map(x=>x.demand));
  const weak=sum(requests.filter(x=>x.score===.5).map(x=>x.demand));
  const cut=weak?Math.min(.5,Math.max(0,total-cap)/weak):0;
  const rows=requests.map(x=>({...x,demand:x.demand*(x.score===.5?1-cut:1)}));
  const need=sum(rows.map(x=>x.demand));
  const result:Record<string,number>={};
  for(const r of rows)result[r.key]=need<=cap?r.demand:cap*.5*r.demand/need;
  let rest=cap-sum(Object.values(result));
  for(let k=0;k<=rows.length&&rest>1e-10;k++){
    const active=rows.filter(x=>x.demand-result[x.key]!>1e-10);
    if(!active.length)break;
    const denominator=sum(active.map(x=>x.score*x.demand));
    for(const x of active)result[x.key]=Math.min(x.demand,result[x.key]!+rest*x.score*x.demand/denominator);
    rest=cap-sum(Object.values(result));
  }
  return result;
}

function observe(e:Episode,g:Sector|undefined,f:RotationFrame){
  if(e.base)e.age++;
  if(!f.complete||!g){e.streak=0;return false;}
  if(!e.base){
    e.base=e.peak=g.price;e.index=f.market;e.peakRatio=1;
    return false;
  }
  if(e.confirmed&&!e.second)e.second=g.price;
  const move=(g.price/e.base-1)*100,ex=move-(f.market/e.index-1)*100;
  const ratio=(g.price/e.base)/(f.market/e.index);
  e.peak=Math.max(e.peak,g.price);e.peakRatio=Math.max(e.peakRatio,ratio);
  const up=move>=5&&ex>=3;
  e.started||=up;e.streak=move<=-1&&ex<=-1?e.streak+1:0;
  if(move<=-6)e.exit='行业初价保护';
  else if(e.second&&(g.price/e.base+2*g.price/e.second)/3<=.94)e.exit='行业加仓保护';
  else if(f.market5<=-6&&move<=-3)e.exit='市场与行业共跌';
  else if(e.peak>=e.base*1.25&&g.price<=e.peak*.85)e.exit='行业盈利回吐';
  else if(!e.started&&e.streak>=3)e.exit='试仓连续三日双弱';
  else if(e.started&&g.fading&&g.price<=e.peak*.92&&ratio<=e.peakRatio*.96)e.exit='行业上涨动力消失';
  if(e.exit)return false;
  if(g.weak)e.weak=true;
  if(g.above&&g.rising&&g.excess!>=1)e.weak=false;
  if(!e.confirmed&&e.age<=40&&up&&f.market5> -6){e.confirmed=true;e.weak=false;return true;}
  return false;
}
function slots(codes:string[]):Slot[]{
  const fraction=codes.length===3?.675:.60;
  return codes.map((code,i)=>({code,sub:false,filled:false,weight:i<2?fraction/2:(1-fraction)/(codes.length-2)}));
}
function fresh(signal:string,source:string,guard:number):Episode{
  return {signal,source,guard,age:0,base:0,index:0,peak:0,peakRatio:1,started:false,confirmed:false,second:0,
    weak:false,streak:0,target:0,slots:[],retired:[],result:0,traded:false,exit:''};
}

// Only previous state, this session's credited fills/positions and the as-of frame may influence orders.
export function rotationClose(prior:RotationState|undefined,day:FundDay,board:WaveDay,p:ExecutionPolicy,eligible:boolean):Plan{
  const f=board.rotation;
  if(!f||day.date!==f.day)throw Error('轮动缺少当日截面');
  const held=new Map(day.positions.map(x=>[x.code,x]));
  const nav=day.cash+sum(day.positions.map(x=>x.shares*x.close));
  const state:RotationState=structuredClone(prior??{episodes:{},high:nav,losses:0,observed:false});
  const notes:string[]=f.complete?[]:['行业成交额或收盘缺失，暂停新增及确认，继续复核个股风险。'];
  state.high=Math.max(state.high,nav);state.observed=f.complete;
  const book=state.episodes;
  const forced=new Map<string,string>(),added=new Set<string>(),claimed=new Set<string>();
  const carried=new Set(day.pending.filter(o=>o.side==='卖出'&&o.signal<day.date).map(o=>o.code));
  const alerts=new Set<string>();
  let adjust=false;
  for(const [key,e] of Object.entries(book)){
    for(const slot of e.slots){
      slot.code=sessionCode(slot.code,day.date);
      for(const t of day.trades)if(t.code===slot.code&&t.shares>0){
        if(t.side==='买入'){slot.filled=true;e.traded=true;}
        else {e.result+=t.realizedPnl??0;if(!held.has(t.code))adjust=true;}
      }
      if(held.has(slot.code))slot.filled=true;
    }
    if(e.exit||e.traded&&e.slots.every(s=>s.filled&&!held.has(s.code))){
      if(!e.slots.some(s=>held.has(s.code))){
        if(e.traded)state.losses=e.result<0?state.losses+1:0;
        delete book[key];adjust=true;continue;
      }
    }
    for(const s of e.slots)claimed.add(s.code);
    if(!e.exit&&observe(e,f.sectors[key],f)){added.add(key);adjust=true;}
    if(e.exit){
      for(const s of e.slots)if(held.has(s.code))forced.set(s.code,e.exit);
      adjust=true;
    }
  }
  if(f.complete&&f.market5> -6)for(const [key,g] of Object.entries(f.sectors)){
    if(!g.alert||book[key])continue;
    const guard=state.losses>=2||nav<=state.high*.94?.25:1;
    book[key]=fresh(day.date,g.alert,guard);
    alerts.add(key);
    notes.push(g.name+' · '+g.alert+'，试仓预算 '+(guard*10)+'%');
  }
  const choices=new Map<string,string[]>(),active:{key:string;demand:number;score:number}[]=[];
  for(const [key,e] of Object.entries(book)){
    if(e.exit)continue;
    const g=f.sectors[key];
    const strong=!!(f.complete&&g?.above&&g.excess!>0&&f.market5> -6);
    const basket=g?.picks??[];
    choices.set(key,basket);
    if(!e.slots.length&&g&&basket.length&&(alerts.has(key)||added.has(key)||strong&&e.base&&g.price>e.base)
        &&basket.every(code=>!claimed.has(code)&&!held.has(code))){
      e.slots=slots(basket);adjust=true;
      for(const s of e.slots)claimed.add(s.code);
    }
    if(!e.slots.length)continue;
    if(e.confirmed&&strong&&e.slots.some(s=>held.has(s.code))){
      for(const [i,s] of e.slots.entries()){
        if(!s.filled||held.has(s.code))continue;
        const replacement=(i<2?basket.slice(0,2):basket.slice(2)).find(code=>
          !claimed.has(code)&&!held.has(code)&&!e.retired.includes(code));
        if(!replacement)continue;
        e.retired.push(s.code);
        s.code=replacement;s.sub=true;s.filled=false;claimed.add(replacement);adjust=true;
      }
    }
    for(const s of e.slots){
      const h=held.get(s.code),x=f.stocks[s.code];
      if(!h||forced.has(s.code))continue;
      if(h.close*h.shares<=h.cost*(s.sub?.92:.85))forced.set(s.code,s.sub?'补位成本保护':'个股成本保护');
      else if(x?.flowExit)forced.set(s.code,'个股融资流出且五日下跌');
    }
    if(e.slots.some(s=>!forced.has(s.code)&&(!s.filled||held.has(s.code)))){
      active.push({key,demand:(e.confirmed?.3:.1)*e.guard,score:e.weak?.5:
        e.confirmed&&g?.rising&&g.excess!>2?1.5:1});
    }
  }
  const targets=rotationWeights(active,p.maxTotalPct/100);
  adjust||=active.some(({key})=>Math.abs(targets[key]!-book[key]!.target)>=.02);
  const sells:Sell[]=[],buys:Allocation=[],rows=new Map<string,WaveStock>();
  const reserved:(Allocation[number]&{sector:string})[]=[];
  for(const [key,e] of Object.entries(book)){
    const g=f.sectors[key];
    const target=targets[key]??0;
    const candidates=choices.get(key)??[];
    if(adjust&&f.complete)e.target=target;
    for(const [i,code] of candidates.entries()){
      if(claimed.has(code)||!f.stocks[code])continue;
      const item=stockRow(f,key,code,i,board.generated);
      item.reason=e.source+' · '+item.reason+'。等待行业确认、空缺或再平衡条件。';
      rows.set(code,item);
    }
    for(const [i,s] of e.slots.entries()){
      const {code}=s,h=held.get(code),x=f.stocks[code];
      if(!h&&s.filled)continue;
      const reason=forced.get(code);
      const item=x?stockRow(f,key,code,i,board.generated):undefined;
      if(item){
        rows.set(code,item);
        item.reason=e.source+' · '+item.reason+'。'+(e.confirmed?'已确认':'试仓观察')+'，行业目标 '+(e.target*100).toFixed(2)+'%。';
        if(h)item.events=[];
      }
      if(h&&reason){
        if(!carried.has(code))sells.push({code,name:h.name,reason});
        if(item){item.events=['策略退出'];item.reason=reason+'。'+item.reason;}
        continue;
      }
      if(!adjust||!eligible||!f.complete||!g||!item||!x||carried.has(code)||!target||e.exit)continue;
      const goal=target*s.weight*(s.sub?.5:1)*nav;
      const delta=goal-(h?h.close*h.shares:0);
      if(h&&delta< -nav*.003){
        const reduce=Math.min(h.shares,Math.floor(-delta/h.close/100)*100);
        if(reduce>0)sells.push({code,name:h.name,reduce,reason:'行业让出预算'});
        continue;
      }
      if(delta<=(h?nav*.003:0)||!x.safe||x.sector!==key||!h&&(!(x.flow!>0)||!(x.percentile!>=.7))||
          !alerts.has(key)&&!added.has(key)&&(e.weak||f.market5<=-6||!e.base||g.price<e.base))continue;
      const limit=room({policy:p,blocked:[]},day.cash,day.positions,reserved,code,key,!!h);
      const budget=Math.min(cents(limit.budget),Math.floor(delta*100))/100;
      if(!(budget>0))continue;
      const why=(s.sub?'同角色半额补位':e.confirmed?'确认后配置':'行业试仓')+' · '+g.name+
        '，目标占组合 '+(goal/nav*100).toFixed(2)+'%';
      item.events=['可买入'];item.reason=why+'。'+item.reason;
      if(h)item.entryChecks=item.entryChecks!.slice(0,1);
      const order={code,budget,reason:why};
      buys.push(order);reserved.push({...order,sector:key});
    }
  }
  const ready=new Set(buys.map(o=>o.code));
  for(const row of rows.values()){
    const passed=ready.has(row.code);
    row.entryChecks!.push({stage:'买入',label:'行业配置与预算触发',operator:'eq',passed,actual:+passed,threshold:1});
  }
  return {state,stocks:[...rows.values()],buys,sells,notes};
}

export function rotationDecision(plan:Plan,day:FundDay,snapshot:string,version:string,at:string,p:ExecutionPolicy,target?:string):FundDecision{
  const id=createHash('sha256').update(JSON.stringify([version,day.date,snapshot,plan.buys,plan.sells])).digest('hex');
  const codes=plan.buys.map(x=>x.code);
  const input={date:day.date,cash:day.cash,positions:structuredClone(day.positions),candidates:plan.stocks.filter(s=>codes.includes(s.code)),
    batch:{index:1,total:1},reserved:[]};
  return {id,phase:'close',signalDate:day.date,...(target?{targetDay:target}:{}),controls:{policy:p,blocked:[]},
    initialCash:day.cash,plannedCash:sum(plan.buys.map(x=>cents(x.budget)))/100,version,snapshot,candidateCodes:codes,
    completedAt:at,outcome:'complete',batches:[{input,startedAt:at,completedAt:at,proposed:plan.buys,accepted:plan.buys}]};
}

export function verifyRotation(previous:RotationState|undefined,day:FundDay,board:WaveDay,p:ExecutionPolicy){
  const plan=rotationClose(previous,day,board,p,true),d=day.decision;
  const orders=day.pending.filter(o=>o.signal===day.date);
  if(!isDeepStrictEqual(plan.state,day.rotation)||!isDeepStrictEqual(plan.stocks,board.stocks)||
     plan.buys.length+plan.sells.length!==orders.length||plan.buys.length!==Number(d?.candidateCodes.length??0))return false;
  if(plan.buys.length&&(!d||d.snapshot!==day.snapshot||!isDeepStrictEqual(d,rotationDecision(plan,day,day.snapshot,d.version,d.completedAt,p,d.targetDay))))return false;
  return plan.buys.every(x=>orders.some(o=>o.code===x.code&&o.side==='买入'&&o.budget===x.budget&&o.decisionId===d?.id&&
    !!o.increase===day.positions.some(h=>h.code===x.code)))&&plan.sells.every(x=>orders.some(o=>
      o.code===x.code&&o.side==='卖出'&&o.reduce===x.reduce&&o.reason===x.reason));
}
