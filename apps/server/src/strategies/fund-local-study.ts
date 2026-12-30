import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import type {WaveStock} from '../api/protocol.js';
import type {FundStrategy} from './catalog.js';

const line=z.string().trim().min(1).max(340);
const watch=z.strictObject({code:z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/),name:line,score:z.number().int().min(0).max(9),
  previous:z.number().nullable().optional(),period:line.optional(),known:line.optional(),
  checks:z.record(z.string(),z.boolean().nullable()).optional(),
  priorRoa:z.number().nullable().optional(),roa:z.number().nullable().optional(),
  cfoTtm:z.number().nullable().optional(),profitTtm:z.number().nullable().optional(),
  pct:z.number().positive().max(1),pb:z.number().positive()});
const study=z.strictObject({
  accountId:z.string().uuid(),version:line,asOf:z.iso.date(),title:line,summary:line,
  rows:z.array(z.tuple([line,line,line])).min(1).max(50),
  earnings:z.strictObject({date:z.iso.date(),snapshot:line,stocks:z.record(z.string(),z.strictObject({
    event:z.number().int(),profit:z.number().positive(),prior:z.number().positive(),half:z.number().positive()}))}).optional(),
  watch:z.strictObject({date:z.iso.date(),stocks:z.array(watch).max(6000)}).optional(),
});
type Study=z.infer<typeof study>;
export type Earnings=NonNullable<Study['earnings']>;
type Watch=NonNullable<Study['watch']>;
type Identity={id:string|undefined;version:string};
const cache=new Map<string,{stamp:string;value:Study}>();

// Private, advisory only. Neither public archives nor order generation read this file.
export function localStudy(root:string,active:Identity,asOf:string){
  if(!active.id||!z.string().uuid().safeParse(active.id).success)return;
  const dir=join(root,'fund-research-notes'),path=join(dir,active.id+'.json');
  try{
    const stat=lstatSync(path);
    if(!stat.isFile()||stat.size>1024*1024||!lstatSync(dir).isDirectory())return;
    const stamp=[stat.ino,stat.size,stat.ctimeMs,stat.mtimeMs].join('/');
    const prior=cache.get(path);
    const value=prior?.stamp===stamp?prior.value:study.parse(JSON.parse(readFileSync(path,'utf8')));
    if(value.accountId!==active.id||value.version!==active.version||value.asOf>asOf||value.watch&&value.watch.date>value.asOf||value.earnings&&value.earnings.date>value.asOf)return;
    if(cache.size>64)cache.clear();
    cache.set(path,{stamp,value});
    return value;
  }catch{return;}
}

const frames=new WeakMap<WaveStock[],Watch>();
export function annualSnapshot(date:string,stocks:WaveStock[]):Watch{
  const cached=frames.get(stocks);
  if(cached?.date===date)return cached;
  const snapshot={date,stocks:stocks.flatMap(x=>{
    const e=x.evidence,m=e?.mechanicalMetrics;
    if(!m?.turn||!e?.fscore||!e.pbSectorPct||!m.pb||!x.events.some(v=>v==='观察'||v==='可买入'))return [];
    return [{code:x.code,name:x.name,score:e.fscore,pct:e.pbSectorPct,pb:m.pb,previous:e.previousFscore,period:e.reportPeriod,known:e.knownAt,
      checks:e.fscoreChecks,priorRoa:e.priorRoa,roa:e.roa,cfoTtm:e.cfoTtm,profitTtm:e.profitTtm}];
  })};
  frames.set(stocks,snapshot);
  return snapshot;
}

type Policy=NonNullable<FundStrategy['turnaround']>;
export type FollowUp={code:string;name:string;date:string;category:string;reason:string;price:number|null;evidence:WaveStock['evidence']};
const followCache=new WeakMap<Watch,{key:string;rows:FollowUp[]}>();
export function followPrices(daily:string,frame:Watch|undefined,end:string,policy:Policy,min:number,refresh=false){
  if(!frame||frame.date>end||Date.parse(end)-Date.parse(frame.date)>45*86400000)return [];
  const prior=followCache.get(frame);
  const key=[daily,end,min,policy.pbPct,policy.discountPct,policy.momentumPct].join('/');
  if(!refresh&&prior?.key===key)return prior.rows;
  let db:DatabaseSync|undefined;
  try{
    db=new DatabaseSync(daily,{readOnly:true});
    const select=db.prepare('SELECT date,close,close*adj_factor px FROM bars WHERE code=? AND date<=? AND volume>0 ORDER BY date DESC LIMIT 252');
    const rows:FollowUp[]=[];
    for(const {name,code,score,pb,pct,previous,period,known,checks,priorRoa,roa,cfoTtm,profitTtm} of frame.stocks){
      if(score<min)continue;
      const bars=select.all(code,end) as {date:string;close:number;px:number}[];
      const close=bars[0]?.date===end?bars[0]:undefined;
      const fresh=close&&close.px>0&&bars.length===252&&bars.every(b=>b.px>0);
      const draw=fresh?1-close.px/Math.max(...bars.map(b=>b.px)):0;
      const prior=bars.find(b=>b.date===frame.date&&frame.date<end);
      const since=prior&&close&&prior.px>0?close.px/prior.px-1:undefined;
      const discounted=fresh&&draw>=policy.discountPct/100;
      const lag=fresh&&100*(close.px/bars[60]!.px-1)<=policy.momentumPct;
      const category=pct>policy.pbPct/100?'等待估值':!fresh?'价格待核':discounted&&lag?'价格复核':'等待回落';
      const reason=frame.date+' 年报复核 '+score+' 分，市净率处于行业前 '+(pct*100).toFixed(1)+'%（从低到高）。'+
        (fresh?end+' 较高点回落 '+(100*draw).toFixed(1)+'%，近 60 日涨跌 '+(100*(close.px/bars[60]!.px-1)).toFixed(1)+'%。':'当日或历史价格不足。')+
        '估值分位按复核日保留，仅跟踪，不会用旧年报重复下单。';
      rows.push({code,name,date:frame.date,category,reason,price:close?.close??null,
        evidence:{fscore:score,pbSectorPct:pct,...(previous!=null?{previousFscore:previous}:{}),
          ...(period?{reportPeriod:period}:{}),...(known?{knownAt:known}:{}),...(checks?{fscoreChecks:checks}:{}),
          ...(priorRoa!=null?{priorRoa}:{}),...(roa!=null?{roa}:{}),...(cfoTtm!=null?{cfoTtm}:{}),
          ...(profitTtm!=null?{profitTtm}:{}),mechanicalMetrics:{pb,turn:1,reviewOnly:1,
          ...(fresh?{dd252:draw,return60:close.px/bars[60]!.px-1}:{}),...(since!=null?{sinceScreen:since}:{})}}});
    }
    rows.sort((a,b)=>Number(b.category==='价格复核')-Number(a.category==='价格复核')||
      a.evidence!.pbSectorPct!-b.evidence!.pbSectorPct!||a.code.localeCompare(b.code));
    if(rows.every(row=>row.price!=null))followCache.set(frame,{key,rows});
    return rows;
  }catch{
    // The verified annual list is still valid if the daily price store is being replaced.
    return frame.stocks.filter(x=>x.score>=min).map(({name,code,score,pct,pb})=>({
      code,name,date:frame.date,category:pct>policy.pbPct/100?'等待估值':'价格待核',price:null,
      reason:frame.date+' 年报复核 '+score+' 分，暂缺最新价格，仅跟踪。',
      evidence:{fscore:score,pbSectorPct:pct,mechanicalMetrics:{pb,reviewOnly:1}},
    }));
  }finally{db?.close();}
}
