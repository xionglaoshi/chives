import {DatabaseSync} from 'node:sqlite';
import type {FundStrategy} from './catalog.js';
import type {FundDay,Position} from './fund.js';
import {lot,type Tick} from './fund-execution.js';

type Policy=NonNullable<FundStrategy['turnaround']>;
export type Protection={entry:number;reference:number;armed:boolean;tight:boolean;fraction:number;priorIndex:number};
const average=(bars:number[])=>bars.reduce((a,b)=>a+b,0)/bars.length;
export function exitTurnaround(rule:Policy,state:Protection,c:number,high:number,mean120:number|undefined,age:number,index?:number){
  if(c>=state.entry*(1+rule.armPct/100))state.armed=true;
  if(state.armed&&c>=state.reference)state.tight=true;
  const threshold=state.tight?rule.protectedPct:rule.pullPct;
  if(c>=rule.multiple*state.reference)return '估值兑现 · 达到比较价 '+rule.multiple+' 倍';
  if(state.armed&&high>0&&c<=high*(1-threshold/100)+1e-9)return '高位回落 · 20 日高点回落 '+threshold+'%';
  if(age>=rule.weakDays&&mean120&&c<mean120&&index&&state.priorIndex>0&&c/state.entry<=1-rule.lossPct/100&&
     c/state.entry-index/state.priorIndex<=-rule.lagPct/100)return '长期落后 · 亏损、跑输沪深 300 且跌破 120 日线';
}
export function marketDefense(rule:Policy,prior:number,closes:number[],dd:number){
  if(closes.length!==60||!closes.every(x=>x>0))return prior;
  const index=closes.at(-1)!;
  if(index>=average(closes))return 0;
  if(index<=Math.max(...closes)*(1-rule.indexPct/100))return 2;
  return prior||(dd>=rule.warningPct/100?1:0);
}
function reduceBy(p:Position,ratio:number){
  const step=lot(p.code)?.step??100;
  return Math.min(p.shares,Math.ceil(p.shares*ratio/step)*step);
}
export function openingTrim(day:FundDay,prior:string,ticks:Tick[]){
  const prices=new Map(ticks.map(t=>[t.code,t.price]));
  if(day.positions.some(p=>!(Number(prices.get(p.code))>0)))return;
  const nav=day.positions.reduce((a,p)=>a+p.shares*prices.get(p.code)!,day.cash);
  for(const p of day.positions){
    const value=p.shares*prices.get(p.code)!;
    if(value<=nav*.28||day.pending.some(x=>x.code===p.code&&x.side==='卖出'&&!x.reduce))continue;
    const amount=reduceBy(p,1-nav*.24/value);
    const existing=day.pending.find(o=>o.code===p.code);
    if(existing?.reduce&&existing.reduce>=amount)continue;
    if(existing)day.pending.splice(day.pending.indexOf(existing),1);
    day.pending.push({code:p.code,name:p.name,signal:prior,side:'卖出',reason:'仓位上限 · 开盘超过 28%，减至约 24%',reduce:amount});
  }
}
export function settleTurnaround(day:FundDay,history:FundDay[],calendar:readonly string[],daily:string,rule:Policy,allowRestore:boolean){
  const previous=history.at(-1);
  const closes=[...history.slice(-59),day].map(x=>x.benchmark??0);
  const top=history.reduce((v,d)=>Math.max(v,d.equity??0),1e6);
  const defend=day.defense=marketDefense(rule,previous?.defense??0,closes,day.equity?1-day.equity/top:0);
  // Recompute partial targets once per close. Full exits survive missing quotes.
  day.pending=day.pending.filter(o=>!o.reduce&&!o.restore);
  if(!day.benchmark||day.gaps.length){
    day.pending=day.pending.filter(o=>o.side==='卖出');
    day.review.push('估值或指数缺失，暂停新增风险');
  }
  for(const o of day.pending)if(o.side==='买入'&&o.budget){
    const metrics=o.evidence?.mechanicalMetrics;
    const frac=defend===2?.5:defend===1&&metrics?.below60?rule.retainPct/100:1;
    o.budget=Math.floor(o.budget*frac*100)/100;o.fraction=frac;
  }
  day.review.push(['年度翻转 · 常规持有','净值预警 · 仅降低弱势股仓位','指数防御 · 目标减半'][defend]!);
  if(!day.positions.length)return;
  const db=new DatabaseSync(daily,{readOnly:true});
  try{
    const select=db.prepare('SELECT date,close*adj_factor c,high*adj_factor h FROM bars WHERE code=? AND date<=? AND volume>0 ORDER BY date DESC LIMIT 120');
    for(const p of day.positions){
      if(day.pending.some(x=>x.code===p.code))continue;
      const bars=select.all(p.code,day.date) as {date:string;c:number;h:number}[];
      if(bars[0]?.date!==day.date||!(p.factor>0))continue;
      const reference=p.entry?.mechanicalMetrics?.reference;
      if(!p.protection){
        if(!reference||!p.entryPrice){day.review.push(p.name+' 缺少初始估值证据');continue;}
        p.protection={entry:p.entryPrice*p.factor,reference,armed:false,tight:false,
          fraction:day.trades.find(t=>t.code===p.code&&t.shares>0)?.fraction??1,priorIndex:previous?.benchmark??0};
      }
      const state=p.protection,close=bars[0].c;
      const first=calendar.indexOf(p.bought),today=calendar.indexOf(day.date);
      const start=calendar[Math.max(0,today-19)]!;
      const high=Math.max(...bars.filter(b=>b.date>=p.bought&&b.date>=start).map(b=>b.date===p.bought?b.c:b.h));
      const reason=exitTurnaround(rule,state,close,high,bars.length>=120?average(bars.map(x=>x.c)):undefined,
        first<0?0:today-first+1,day.benchmark);
      const base={code:p.code,name:p.name,signal:day.date};
      if(reason){day.pending.push({...base,side:'卖出',reason});p.trend='待退出';continue;}
      const weak=bars.length>=60&&close<average(bars.slice(0,60).map(x=>x.c));
      const target=defend===2?.5:defend===1&&(state.fraction<1||weak)?rule.retainPct/100:1;
      if(target<state.fraction){
        day.pending.push({...base,side:'卖出',reason:'大盘减仓',fraction:target,reduce:reduceBy(p,1-target/state.fraction)});
      }else if(allowRestore&&target>state.fraction&&day.equity&&day.benchmark){
        const value=p.shares*p.close;
        const budget=Math.floor(Math.min(value*(target/state.fraction-1),day.equity*.28-value,day.cash)*100)/100;
        if(budget>0)day.pending.unshift({...base,side:'买入',reason:'大盘恢复',restore:true,fraction:target,budget,
          ...(p.entry?{evidence:p.entry}:{})});
      }
    }
  }finally{db.close();}
}
