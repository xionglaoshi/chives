import {createHash} from 'node:crypto';
import type {FundStrategy} from './catalog.js';
import type {FundDay} from './fund.js';
import type {WaveDay} from '../api/protocol.js';
import {ruleDigest} from './mechanical-strategy.js';

export type Phase='research'|'candidate'|'delivery';
export const fingerprint=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
export function strategyKey(spec:Partial<FundStrategy>){
  return ruleDigest(spec,spec.cadence??'');
}

// Follow signal cohorts forward only after the day's orders have been frozen.
// Accumulators are not exposed to the planner, scanner, or next day's ledger.
export class SignalStudy {
  private queue=new Map<number,{code:string;entry:number;label:string}[]>();
  private groups=new Map<string,{signals:number;priced:number;wins:number;sum:number}>();
  observe(i:number,board:WaveDay|undefined){
    const prices=new Map<string,number>();
    for(const s of board?.stocks??[]){
      const price=s.evidence?.adjusted;
      if(!price||!Number.isFinite(price)||price<=0)continue;
      prices.set(s.code,price);
      const kind=s.events.includes('可买入')?'可买入':s.events.includes('观察')?'仅观察':'';
      if(!kind)continue;
      for(const h of [5,20]){
        const label=kind+' · '+h+'日';
        if(!this.groups.has(label))this.groups.set(label,{signals:0,priced:0,wins:0,sum:0});
        this.groups.get(label)!.signals++;
        if(!this.queue.has(i+h))this.queue.set(i+h,[]);
        this.queue.get(i+h)!.push({label,entry:price,code:s.code});
      }
    }
    for(const {code,entry,label} of this.queue.get(i)??[]){
      const p=prices.get(code);if(!p)continue;
      const g=this.groups.get(label)!;
      g.priced++;g.sum+=p/entry-1;if(p>entry)g.wins++;
    }
    this.queue.delete(i);
  }
  results(){
    return [...this.groups].map(([label,g])=>({label,signals:g.signals,priced:g.priced,
      meanPct:g.priced?100*g.sum/g.priced:null,winPct:g.priced?100*g.wins/g.priced:null}));
  }
}

export function riskStudy(days:FundDay[]){
  let extraCost=0,empty=0;
  const profit=new Map<string,number>();
  for(const d of days){
    if(!d.positions.length)empty++;
    for(const t of d.trades){
      if(!t.shares||!t.price)continue;
      extraCost+=t.cost;
      const gross=t.matching?.gross??t.shares*t.price;
      profit.set(t.code,(profit.get(t.code)??0)+(t.side==='买入'?-gross:gross)-t.cost);
    }
  }
  for(const p of days.at(-1)?.positions??[])profit.set(p.code,(profit.get(p.code)??0)+p.shares*p.close);
  const gain=(days.at(-1)?.equity??1e6)-1e6;
  const best=Math.max(0,...profit.values());
  const segments:number[]=[];
  if(days.length>=61)for(let i=0;i<3;i++){
    const start=days[Math.floor((days.length-1)*i/3)]!.equity;
    const end=days[Math.floor((days.length-1)*(i+1)/3)]!.equity;
    if(start&&end!==null)segments.push(100*(end/start-1));
  }
  return {segments,extraCostPct:extraCost/1e4,withoutBestPct:(gain-best)/1e4,empty,
    doubledCostPct:(gain-extraCost)/1e4};
}
