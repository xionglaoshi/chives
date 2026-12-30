import type {WaveDay} from '../api/protocol.js';
import type {FundDay} from './fund.js';
import {lot} from './fund-execution.js';

type Metrics=NonNullable<NonNullable<WaveDay['stocks'][number]['evidence']>['mechanicalMetrics']>;
export function surpriseGate(env:Metrics|undefined){
  if(env?.w17_ready!==1||env.regime==null)return '';
  return [env.regime===0?'市场恐慌':env.regime===1?'市场防御':'',env.cold?'长期偏冷':''].filter(Boolean).join('、');
}
export function settleSurprise(day:FundDay,history:FundDay[],calendar:readonly string[],board:WaveDay,eligible:boolean){
  const stocks=new Map(board.stocks.map(s=>[s.code,s]));
  const eq=day.equity??0;
  const dd=1-eq/history.reduce((a,b)=>Math.max(a,b.equity??0),1e6);
  const today=calendar.indexOf(day.date);
  const env=board.stocks.find(s=>s.evidence?.mechanicalMetrics?.w17_ready===1)?.evidence?.mechanicalMetrics;
  if(!env||!eq||day.gaps.length){
    day.pending=day.pending.filter(o=>o.side==='卖出'&&o.reason!=='策略退出');
    day.review.push('W17 缺少市场、财务或估值数据，暂停买入。');
    return;
  }
  const r=env.regime??1;
  if(r<2||env.cold){
    const blocked=board.stocks.filter(x=>x.evidence?.mechanicalMetrics?.blockedBreakout===1);
    const why=surpriseGate(env)||'市场状态待核';
    day.review.push(why+'，暂停新开仓。今日首次突破 '+blocked.length+' 只'+
      (blocked.length?'，仅观察 '+blocked.slice(0,5).map(x=>x.name).join('、')+(blocked.length>5?'等':''):'')+'。');
  }
  const cool=r<2&&dd>=.09?8:Math.max(0,(history.at(-1)?.defense??0)-1);
  day.defense=cool;
  const mult=r<2||env.cold||!eligible?0:(cool?.5:1)*(dd>=.12&&r<3?.4:1);
  const used=new Set(history.slice(-60).flatMap(d=>d.positions.map(p=>p.code+':'+p.entry?.mechanicalMetrics?.event_day)));
  day.pending=day.pending.filter(o=>{
    if(o.side==='卖出')return true;
    const m=o.evidence?.mechanicalMetrics;
    if(!mult||!o.budget||!m?.event_day||used.has(o.code+':'+m.event_day))return false;
    o.budget=Math.min(o.budget,eq*.17*mult);
    return o.budget>=1000;
  });
  let free=day.cash-day.pending.reduce((n,o)=>n+(o.budget??0),0);
  for(const p of day.positions){
    if(day.pending.some(o=>o.code===p.code))continue;
    const stock=stocks.get(p.code),m=stock?.evidence?.mechanicalMetrics;
    const px=p.close*p.factor,target=p.entry?.target,entry=(p.entryPrice??0)*(p.entry?.factor??0);
    if(!m||!target||!entry||!px)continue;
    const state=p.protection??={entry,reference:target,armed:false,tight:false,fraction:1,priorIndex:day.benchmark??1};
    const age=today-calendar.indexOf(p.bought);
    const peak=Math.max(px,...history.slice(-190).filter(d=>d.date>=p.bought).map(d=>{
      const v=d.positions.find(v=>v.code===p.code);return v?v.close*v.factor:0;
    }));
    const fall=1-px/peak,initial=p.shares/state.fraction;
    let fraction=state.fraction,reason='';
    function trim(to:number,why:string){if(to<fraction){fraction=to;reason=why;}}
    if(r===0||stock?.events.includes('策略退出')||px<=entry*.88||age>=190)trim(0,'恐慌、负面预告、止损或到期');
    if(p.shares*p.close>eq*.29)trim(eq*.235/p.close/initial,'仓位上限');
    if(r===1)trim(px<(m.ma60??0)&&px<entry?0:Math.min(1,eq*.17/p.close/initial)*(dd>=.10?.125:.25),'防御减仓');
    if(peak>=entry*1.2&&fall>=.15*(r===3?1.35:r<2?.8:1)&&px<(m.avg??0))
      trim(fall>=.24||px<(m.ma60??0)||r<2?0:.5,'利润保护');
    if(px>=target&&(r<3||age>=180))trim(.75,'估值兑现');
    if(px>=target*1.25&&r<3)trim(.4,'估值上沿');
    const base={code:p.code,name:p.name,signal:day.date};
    if(reason){
      const step=lot(p.code)?.step??100;
      const reduce=Math.floor((p.shares-initial*fraction+1e-6)/step)*step;
      if(!fraction||reduce>0)day.pending.push({...base,side:'卖出',reason,...(fraction?{reduce,fraction}:{})});
    }else if(mult===1&&fraction<1&&age<180&&px<target*.9&&px>(m.avg??Infinity)&&px>(m.prev??Infinity)&&p.shares*p.close<eq*.17*.75){
      const last=history.slice(-20).reverse().find(d=>d.trades.some(t=>t.code===p.code&&t.shares>0));
      const budget=Math.min(free,eq*.17-p.shares*p.close,(initial-p.shares)*p.close);
      if(last&&last.date>=p.bought&&today-calendar.indexOf(last.date)>=3&&last.trades.some(t=>t.code===p.code&&t.reason==='防御减仓')&&budget>=1000){
        day.pending.push({...base,side:'买入',restore:true,budget,reason:'风险解除回补',fraction:1});free-=budget;
      }
    }
  }
}
