import {projectSelection,type SignalSource} from './selection-signals.js';
import {surpriseGate} from './surprise.js';
import type {FollowUp} from './fund-local-study.js';
import {createHash} from 'node:crypto';
import type {WaveDay,WaveStock} from '../api/protocol.js';
import {isResearchBoard} from './board-origin.js';
import type {WaveFund} from './fund.js';
import {waveEntryQualification} from './wave-parameters.js';

type Report=ReturnType<WaveFund['workbenchSelection']>;
type Entry={code:string;name:string;qualified:boolean;detail:WaveStock};
type Screen={date:string;stocks:Entry[];exits?:WaveStock[];board?:WaveDay};
export type ScreenSource=(report:Report)=>Screen|undefined;
export function publicScreen(stocks:readonly WaveStock[]){
  const entries=new Map<string,Entry>();
  const rejected=new Set<string>();
  for(const stock of stocks){
    const {code,name,events=[]}=stock;
    if(stock.evidence?.membershipResearchOnly||events.includes('策略退出')||events.includes('主升浪移出')){
      rejected.add(code);continue;
    }
    const qualified=stock.waveEntryAllowed!==false&&(events.includes('可买入')||waveEntryQualification({...stock,events}));
    if(!qualified&&!events.includes('可买入')&&!events.includes('观察')&&!stock.main&&!stock.first)continue;
    if(!qualified&&entries.get(code)?.qualified)continue;
    entries.set(code,{code,name:name||code,detail:stock,qualified});
  }
  for(const code of rejected)entries.delete(code);
  return [...entries.values()];
}

// Reuse the frame that was actually settled. Never rerun a scan on a publication timer.
export function marketScreenReader(){
  const cache=new WeakMap<WaveFund,{key:string;value:Screen}>();
  return (account:WaveFund,revision:string,read:(date:string)=>WaveDay|undefined):ScreenSource=>report=>{
    const last=report.last;
    if(!last?.date)return;
    const key=[revision,last.date,last.snapshot,report.id,report.version,report.replayThrough].join('/');
    const prior=cache.get(account);
    if(prior?.key===key)return prior.value;
    const replay=last.date===report.replayThrough;
    const saved=replay?account.strategySelectionHistory()?.read(last.date):read(last.date);
    const board=saved?.rotation&&last.rotationScreen?{...saved,...last.rotationScreen}:saved;
    if(!board||board.date!==last.date||board.coverage.status!=='complete'||isResearchBoard(board))return;
    if(!replay&&(!last.snapshot||createHash('sha256').update(JSON.stringify(board)).digest('hex')!==last.snapshot))return;
    const value={date:board.date,board,stocks:publicScreen(board.stocks),
      exits:board.stocks.filter(r=>r.events.includes('策略退出')||r.events.includes('主升浪移出'))};
    cache.set(account,{key,value});
    return value;
  };
}

// Older adapters do not provide a projection. Never treat an observation,
// a qualification tag or an order as a complete set of recorded buy checks.
function recordedBuy(stock?:WaveStock){
  const checks=stock?.entryChecks?.filter(c=>c.stage==='买入');
  return !!checks?.length&&checks.every(c=>c.passed===true);
}
export function publicSelection(report:Report,source?:ScreenSource){
  const day=report.last;
  if(!source||!day)return;
  let screen:Screen|undefined;
  try{screen=source(report);}catch{/* A missing archive must not prevent transaction delivery. */}
  // Older ledgers only persisted a subset. Never publish material from a different day.
  const entries=screen?.date===day.date?screen.stocks:publicScreen(day.evidence??[]);
  const excluded=new Set([...day.positions.filter(p=>p.shares>0),...day.pending].map(x=>x.code));
  const lastFill=new Map<string,Report['trades'][number]>();
  for(const t of report.trades)if(!lastFill.has(t.code)&&t.shares>0&&t.price!==null)lastFill.set(t.code,t);
  const plans=[];
  for(const item of entries){
    const {code,name,qualified}=item;
    const last=lastFill.get(code);
    if(!recordedBuy(item.detail)||item.detail.evidence?.mechanicalMetrics?.reviewOnly||excluded.has(code)||last?.side==='卖出'&&(last.date>=day.date||!qualified))continue;
    plans.push({code,name,category:qualified?'已达买点':'等待买点'});
  }
  const complete=!!screen&&screen.date===day.date;
  const exits=complete?screen?.exits:(day.evidence??[]).filter(r=>r.events.includes('策略退出')||r.events.includes('主升浪移出'));
  return {research:entries.map(({code,name})=>({code,name})),plans,entries,exits,complete};
}

// Current research can have a different source and time window than the settled order book.
export type Observation={codes:string[];read:()=>FollowUp[];touch?:boolean;ready?:boolean;info?:string};
export function projectWorkbench(report:Report,reader:ScreenSource,observation?:Observation,context?:SignalSource){
  const day=report.last;
  let board:WaveDay|undefined;
  const view=publicSelection(report,source=>{
    const screen=reader(source);
    if(screen?.date===source.last?.date)board=screen?.board;
    return screen;
  });
  const current=day?.positions??[],pending=day?.pending??[];
  const selection=context?context.projected??projectSelection(context,view?.entries??[],board?.stocks??day?.evidence??[],
    observation?.read()??[],pending,current):undefined;
  return {day,view,current,pending,selection};
}

// Export the same ordered rows before the workbench applies search, filters or paging.
// Keep per-check evidence, private notes and order explanations on the host.
export function marketLists(report:Report,reader:ScreenSource,observation:Observation|undefined,context:SignalSource){
  const {selection}=projectWorkbench(report,reader,observation,context);
  if(!selection)throw Error('工作台选股暂不可用');
  const stock=({code,name,date,category,price}:typeof selection.research[number])=>
    ({code,name,category,price:price??null,...(date?{date}:{})});
  return {
    research:selection.research.map(stock),
    plans:selection.plans.map(row=>({...stock(row),hits:row.proof.hits,total:row.proof.total,
      ...(row.signal?{signal:row.signal}:{}),...(row.budget!=null?{budget:row.budget}:{})})),
    ...(observation?{researchReady:observation.ready??true,touch:!!observation.touch}:{}),
  };
}

export function workbenchRows(report:Report,reader:ScreenSource,query:URLSearchParams,observation?:Observation,context?:SignalSource){
  const group=query.get('group')??'plans';
  const search=(query.get('q')??'').trim().slice(0,48).toUpperCase();
  const filter=query.get('filter')??'';
  const page=Math.max(0,Math.min(100000,Math.trunc(Number(query.get('page'))||0)));
  const limit=query.get('brief')==='1'?4:20;
  const {day,view,current,pending,selection}=projectWorkbench(report,reader,observation,context);
  const buys=pending.filter(p=>p.side==='买入');
  const sells=new Map(pending.filter(p=>p.side==='卖出').map(p=>[p.code,{...p,category:'待卖出'}]));
  const signals=(view?.exits??[]).filter(r=>!sells.has(r.code)&&current.some(p=>p.code===r.code&&p.shares>0))
    .map(r=>({name:r.name,code:r.code,category:'退出信号',signal:day?.date,reason:r.reason??'触发退出条件，尚未下单'}));
  const entries=new Map(view?.entries.map(x=>[x.code,x]));
  const plans=new Map(view?.plans.map(x=>[x.code,x]));
  const plannedBuys=buys.filter(o=>recordedBuy(entries.get(o.code)?.detail));
  const reduced=new Map<string,{code:string;name:string;date:string;reason:string;profit:number|null;basis:number;times:number;closed:boolean}>();
  for(const t of report.trades){
    if(t.price===null||t.shares<=0)continue;
    if(!reduced.has(t.code))reduced.set(t.code,{code:t.code,name:t.name,date:t.date,reason:t.reason,
      profit:0,basis:0,times:0,closed:t.side==='卖出'&&!current.some(p=>p.code===t.code)});
    const r=reduced.get(t.code)!;
    if(t.side==='卖出'){
      r.times++;r.basis+=t.soldCost??0;
      r.profit=r.profit==null||t.realizedPnl==null?null:r.profit+t.realizedPnl;
    }
  }
  const exits=[...reduced.values()].filter(r=>r.closed).map(r=>({...r,profit:r.profit===null?null:Math.round(r.profit*100)/100}));
  const qualified=(view?.plans??[]).filter(r=>r.category==='已达买点').length;
  // The prior morning's pool can contain names that have just rolled out at the close.
  const research=observation?.touch?observation.codes.length:new Set([...entries.keys(),...(observation?.codes??[])]).size;
  const counts={research,plans:plans.size+plannedBuys.length,sell:sells.size+signals.length,
    exits:exits.length,trades:report.trades.length,qualified,ordered:buys.length};
  type Item={code:string;name:string;category:string;date?:string;reason?:string|undefined};
  const candidate=(code:string,category:string):Item=>{
    const {name,detail:s}=entries.get(code)!;
    return {name,code,category,...{price:s.price,change:s.change,volumeRatio:s.volumeRatio,evidence:s.evidence,checks:s.entryChecks,events:s.events,reason:s.reason}};
  };
  let rows:Item[]=[];
  if(selection){
    counts.research=selection.research.length;
    counts.plans=selection.plans.length;
    counts.qualified=selection.plans.filter(s=>s.category==='已达买点').length;
    counts.sell=selection.sell.length;
  }
  if(selection&&(group==='research'||group==='plans'||group==='sell'||group==='holding'))rows=selection[group];
  else if(group==='research'&&observation?.touch)rows=observation.read();
  else if(group==='research'){
    const tracked=new Map(observation?.read().map(row=>[row.code,row]));
    rows=(view?.research??[]).map(({code})=>{
      const item=tracked.get(code);
      tracked.delete(code);
      if(item&&entries.get(code)?.detail.evidence?.mechanicalMetrics?.reviewOnly)return item;
      return candidate(code,plans.get(code)?.category??
        (buys.some(p=>p.code===code)?'待执行':current.some(p=>p.code===code)?'持仓跟踪':'重新观察'));
    });
    rows.push(...tracked.values());
  }
  else if(group==='plans')rows=[...plannedBuys.map(o=>({...o,category:'待执行'})),...[...plans.values()].sort((a,b)=>
    Number(b.category==='已达买点')-Number(a.category==='已达买点')).map(r=>candidate(r.code,r.category))];
  else if(group==='sell')rows=[...sells.values(),...signals];
  else if(group==='exits')rows=exits.map(r=>({...r,category:r.profit===null?'待核':r.profit>0?'盈利':r.profit<0?'亏损':'持平'}));
  else if(group==='trades')rows=report.trades.map(t=>({...t,category:t.side}));
  const filtered=rows.filter(r=>(!search||((r.name??'')+' '+r.code).toUpperCase().includes(search))&&(!filter||filter===r.category||
    filter==='未成交'&&'price' in r&&r.price===null));
  const gate=view?.complete&&entries.size?surpriseGate(entries.values().next().value?.detail.evidence?.mechanicalMetrics):'';
  return {prepared:context?.prepared,planInfo:selection?.planInfo,date:day?.date,complete:view?.complete??false,...(gate?{gate}:{}),counts,total:filtered.length,
    ...(observation?{researchReady:observation.ready??true,researchInfo:observation.info,touch:observation.touch}:{}),
    rows:filtered.slice(page*limit,(page+1)*limit)};
}
