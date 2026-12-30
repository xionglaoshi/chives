import {DatabaseSync} from 'node:sqlite';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import type {WaveDay} from '../api/protocol.js';
import type {Seat} from '../api/meeting.js';
import type {Evidence} from './journal.js';

export const requestSchema=z.object({
 tool:z.enum(['market_breadth','daily_window','wave_detail','drawdown','volume_profile','breakout_history','compare']),
 code:z.string(),peer:z.string().optional(),sessions:z.number().int().min(3).max(60)
});
export type Query=z.infer<typeof requestSchema>;
export const researchTools=requestSchema.shape.tool.options;
type Bar={date:string;open:number;close:number;high:number;low:number;volume:number;adj_factor:number};
const pct=(x:number)=>Math.round((x-1)*10000)/100;
export class ResearchTools{
 readonly daily:DatabaseSync;
 constructor(readonly cache:string,readonly enabled:(group:string,id:string)=>boolean=()=>true,daily=join(cache,'marketdata','daily.sqlite')){
  if(!enabled('databases','daily.sqlite'))throw Error('日线数据库已停用');
  this.daily=new DatabaseSync(daily,{readOnly:true});
 }
 available(owner:Seat){
  return researchTools.filter(id=>this.enabled('tools',id)&&(id!=='market_breadth'||owner!=='mmo')&&(id!=='wave_detail'||owner!=='mmo'&&this.enabled('strategies','zhushenglang')&&this.enabled('mcp','strategy')));
 }
 close(){this.daily.close();}
 private completedDay(now:Date){
  // Conservative simulation cutoff: only use completed sessions after the evening data load.
  const cutoff=new Date(+now-10*3600000).toISOString().slice(0,10);
  const day=this.daily.prepare('SELECT max(date) d FROM calendar WHERE date<=?').get(cutoff)?.d;
  if(typeof day!=='string')throw Error('缺交易日');
  return day;
 }
 snapshot(now:Date,monitored?:{code:string;name:string}[],advisor=false){
  const day=this.completedDay(now);
  if(monitored&&!advisor){
   const stocks=monitored.flatMap(({code,name})=>{
    const row=this.daily.prepare('SELECT close FROM bars WHERE code=? AND date=?').get(code,day);
    return Number(row?.close)>0?[{code,name,close:Number(row?.close),events:[] as string[],selected:false,stage:'技术监测',round:null}]:[];
   });
   const fact:Evidence={source:'daily.sqlite/bars',subject:'持仓与自选技术监测',occurred:day+'T15:00:00+08:00',visible:now.toISOString(),text:JSON.stringify({day,stocks:stocks.length})};
   return {day,stocks,fact};
  }
  const waveEnabled=this.enabled('strategies','zhushenglang')&&this.enabled('mcp','strategy');
  const path=join(this.cache,'surge-picks',day+'.json');
  const board=waveEnabled&&existsSync(path)?JSON.parse(readFileSync(path,'utf8')) as WaveDay:undefined;
  const valid=board?.date===day&&board.coverage.status==='complete'&&board.coverage.expected>0&&board.coverage.valid/board.coverage.expected>=.95;
  if(!advisor&&!valid)throw Error('缺少通过覆盖检查的策略快照 '+day);
  const wave=valid?board.stocks.filter(s=>s.price&&s.price>0).map(s=>({
   code:s.code,name:s.name,close:s.price,events:s.events,selected:board.picks.includes(s.code),
   stage:s.category??s.first?.status??'池内',round:s.round
  })):[];
  const market=advisor?this.daily.prepare('SELECT code,close FROM bars WHERE date=? AND close>0 ORDER BY amount DESC LIMIT 180')
    .all(day).map(row=>({code:String(row.code),name:String(row.code),close:Number(row.close),
      events:[] as string[],selected:false,stage:'市场观察',round:null})):[];
  const personal=advisor?(monitored??[]).flatMap(({code,name})=>{
   const row=this.daily.prepare('SELECT close FROM bars WHERE code=? AND date=?').get(code,day);
   return Number(row?.close)>0?[{code,name,close:Number(row?.close),events:[] as string[],selected:false,stage:'市场观察',round:null}]:[];
  }):[];
  const stocks=[...new Map([...market,...personal,...wave].map(s=>[s.code,s])).values()];
  const visible=new Date(day+'T18:00:00+08:00').toISOString();
  const fact:Evidence={source:valid?'surge-picks/'+day+'.json':'daily.sqlite/bars',subject:valid?'主升浪与日线':'市场日线',
    occurred:new Date(day+'T15:00:00+08:00').toISOString(),visible,
    text:JSON.stringify({day,coverage:valid?board.coverage:null,picks:valid?board.picks:[],stocks:stocks.length})};
  return {day,stocks,fact};
 }
 private bars(code:string,day:string,n:number){
  const rows=this.daily.prepare('SELECT date,open,high,low,close,volume,adj_factor FROM bars WHERE code=? AND date<=? ORDER BY date DESC LIMIT ?').all(code,day,n).reverse() as unknown as Bar[];
  if(rows.length<3||rows.at(-1)?.date!==day||rows.some(b=>!(b.close>0&&b.adj_factor>0)))throw Error('日线缺失 '+code);
  return rows;
 }
 run(owner:Seat,raw:unknown,now:Date,monitored?:{code:string;name:string}[]){
  const q=requestSchema.parse(raw);
  const {day,stocks}=this.snapshot(now,owner==='mmo'||owner==='advisor'?monitored??[]:undefined,owner==='advisor');
  if(!this.available(owner).includes(q.tool)||!stocks.some(s=>s.code===q.code))throw Error('岗位或标的超出研究范围');
  return this.calculate(q,day,stocks);
 }
 // Explicit symbol queries use public daily bars only. They must never import
 // another Bot's watchlist or require the suggestion engine's rotating shortlist.
 query(raw:unknown,now:Date){
  const q=requestSchema.parse(raw);
  if(!this.enabled('tools',q.tool))throw Error('研究工具已关闭');
  if(q.tool==='wave_detail'){
   if(!this.enabled('strategies','zhushenglang')||!this.enabled('mcp','strategy'))throw Error('主升浪策略未启用');
   const {day,stocks}=this.snapshot(now,undefined,true);
   return this.calculate(q,day,stocks);
  }
  return this.calculate(q,this.completedDay(now));
 }
 private calculate(q:Query,day:string,stocks?:ReturnType<ResearchTools['snapshot']>['stocks']){
  const bars=this.bars(q.code,day,q.sessions);
  const adjusted=(b:Bar)=>b.close*b.adj_factor;
  const prices=bars.map(adjusted);
  const last=bars.at(-1)!;
  const base={code:q.code,asOf:day,start:bars[0]!.date,sessions:bars.length,close:last.close,returnPct:pct(adjusted(last)/prices[0]!)};
  const calculate=()=>{
   switch(q.tool){
    case 'market_breadth':{
     const date=bars[0]!.date;
     const groups=this.daily.prepare(`SELECT substr(b.code,-2) exchange,count(*) samples,
       sum(b.close*b.adj_factor>a.close*a.adj_factor) advances,
       sum(b.close*b.adj_factor<a.close*a.adj_factor) declines,
       round(avg((b.close*b.adj_factor/(a.close*a.adj_factor)-1)*100),3) equalWeightPct,
       round(sum(b.amount)/100000000,2) turnoverYiYuan
       FROM bars b JOIN bars a ON a.code=b.code AND a.date=?
       WHERE b.date=? AND a.close>0 AND b.close>0 AND a.adj_factor>0 AND b.adj_factor>0
       GROUP BY substr(b.code,-2) ORDER BY exchange`).all(date,day);
     return {...base,groups,scope:'起止日均有有效行情的证券，按交易所分组，涨跌按复权收盘计算，成交额仅为末日。个股仅作对照，不代表宏观因果。'};
    }
    case 'wave_detail':{
     const stock=stocks?.find(s=>s.code===q.code&&s.stage!=='市场观察');
     if(!stock)throw Error('该证券没有当日策略快照');
     return {...base,stock};
    }
    case 'daily_window':return {...base,rawBars:bars.slice(-5)};
    case 'volume_profile':{
     const mean=bars.slice(0,-1).reduce((v,b)=>v+b.volume,0)/(bars.length-1);
     return {...base,volume:last.volume,priorMean:Math.round(mean),multiple:mean?+(last.volume/mean).toFixed(3):null};
    }
    case 'drawdown':{
     let peak=0,worst=0;
     for(const price of prices){peak=Math.max(peak,price);worst=Math.min(worst,pct(price/peak));}
     return {...base,maxDrawdownPct:worst,currentDrawdownPct:pct(adjusted(last)/peak)};
    }
    case 'breakout_history':{
     const returns:number[]=[];
     for(let i=5;i<prices.length-1;i++)if(prices[i]!>Math.max(...prices.slice(i-5,i)))returns.push(pct(prices[i+1]!/prices[i]!));
     return {...base,rule:'收盘突破前五根日线收盘最高值后下一根收盘收益，未计成本，非策略回测',samples:returns.length,
      positive:returns.filter(r=>r>0).length,meanPct:returns.length?+(returns.reduce((a,b)=>a+b,0)/returns.length).toFixed(3):null};
    }
    case 'compare':{
     if(!q.peer||q.peer===q.code||stocks&&!stocks.some(s=>s.code===q.peer))throw Error('需要另一只可比较的标的');
     const other=this.bars(q.peer,day,q.sessions);
     const pairs=bars.flatMap(b=>{const peer=other.find(p=>p.date===b.date);return peer?[{b,peer}]:[];});
     if(pairs.length<3)throw Error('共同交易日不足');
     return {...base,start:pairs[0]!.b.date,sessions:pairs.length,returnPct:pct(adjusted(last)/adjusted(pairs[0]!.b)),
      peer:q.peer,peerReturnPct:pct(adjusted(other.at(-1)!)/adjusted(pairs[0]!.peer))};
    }
   }
  };
  return {query:q,source:q.tool==='wave_detail'?['daily.sqlite/bars','surge-picks/'+day+'.json']:['daily.sqlite/bars'],result:calculate()};
 }
}
