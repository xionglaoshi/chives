import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import type {StrategyBoardRow,StrategyBoardStage,StrategyWorkbenchBoard,WaveDay} from '../api/protocol.js';
import {annualWatchStart,type SelectionHistory} from './selection-history.js';
import type {WaveFund} from './fund.js';

type Account=ReturnType<WaveFund['strategyBoardAccount']>;
const stages=['watch','tracking','qualified','planned','holding','risk','exited'] as const;

export function strategyBoardDates(daily:string,through:string){
  if(!existsSync(daily))return [];
  const db=new DatabaseSync(daily,{readOnly:true});
  try{
    return (db.prepare(`SELECT date FROM calendar WHERE date<=? AND
      EXISTS(SELECT 1 FROM bars WHERE bars.date=calendar.date)
      ORDER BY date DESC LIMIT 40`).all(through) as {date:string}[]).map(row=>row.date);
  }finally{db.close();}
}
export function strategyWorkbenchBoard(board:WaveDay,prior:WaveDay|undefined,account:Account,
  dates:string[],stage:StrategyBoardStage,query:string,page:number,
  options:{daily?:string;history?:SelectionHistory|undefined;annual?:boolean;archived?:boolean;issue?:string|undefined}={}):StrategyWorkbenchBoard {
  const complete=board.coverage.status==='complete';
  const previous=complete&&prior?.coverage.status==='complete'&&prior.version===board.version?prior:undefined;
  const tracked=new Set(previous?.stocks.filter(stock=>stock.events.includes('观察')||stock.events.includes('可买入'))
    .map(stock=>stock.code));
  const positions=new Map(account?.positions.filter(position=>position.shares>0).map(position=>[position.code,position]));
  const orders=new Map(account?.pending.map(order=>[order.code,order]));
  const fills=new Map(account?.trades.filter(trade=>trade.shares>0&&trade.price!==null).map(trade=>[trade.code,trade]));
  const exits=new Map(account?.exits?.map(t=>[t.code,t]));
  for(const t of fills.values()){
    if(t.side==='买入')exits.delete(t.code);
    else if(!positions.has(t.code))exits.set(t.code,t);
  }
  const candidates=new Map(board.stocks.map(stock=>[stock.code,stock]));
  const observed=new Map<string,{date:string;stock:WaveDay['stocks'][number]}>();
  if(options.annual){
    // Annual signals expire for trading immediately. Keep the current filing cycle visible for review only.
    const history=options.history,start=annualWatchStart(board.date);
    if(history)for(const date of history.dates){
      if(date>=board.date||date<start||date<(account?.since??'')||!history.hasSignals(date))continue;
      const prior=history.read(date);
      if(prior?.coverage.status!=='complete')continue;
      for(const stock of prior.stocks){
        if(!observed.has(stock.code))observed.set(stock.code,{date,stock});
      }
    }
    for(const item of account?.annual??[])observed.set(item.stock.code,item);
    for(const {stock} of observed.values()){
      if(stock.events.includes('策略退出')||!stock.events.some(e=>e==='观察'||e==='可买入'))continue;
      if(!candidates.has(stock.code))candidates.set(stock.code,{code:stock.code,name:stock.name,events:[],
        round:0,price:null,change:null,gap:null,volumeRatio:null});
    }
  }
  for(const row of [...positions.values(),...orders.values(),...fills.values(),...exits.values()]){
    if(candidates.has(row.code))continue;
    candidates.set(row.code,{code:row.code,name:row.name,events:[],price:null,change:null,gap:null,volumeRatio:null,round:0});
  }

  const stageCounts:StrategyWorkbenchBoard['stageCounts']={watch:complete?0:null,tracking:previous?0:null,qualified:complete?0:null,
    planned:account?0:null,holding:account?0:null,risk:0,exited:account?0:null};
  const rows:StrategyBoardRow[]=[];
  let carried=0;
  for(const stock of candidates.values()){
    const position=positions.get(stock.code);
    const pending=orders.get(stock.code);
    const fill=fills.get(stock.code);
    const exit=complete&&stock.events.includes('策略退出');
    let assigned:StrategyBoardStage;
    let status:string|undefined;
    let shares=position?.shares;
    const sale=exits.get(stock.code);
    const old=observed.get(stock.code);
    let historyDate:string|undefined;
    let extra:Partial<StrategyBoardRow>={};
    if(pending?.side==='卖出'||(exit&&position)){
      assigned='risk';status=pending?.side==='卖出'?'卖出待执行':'触发策略退出条件';
    }else if(position){
      assigned='holding';status=fill?.side==='买入'?'本日买入':position.trend||'账本持仓';
    }else if(pending?.side==='买入'){
      assigned='planned';status='买入待执行';
    }else if(sale&&(sale.date>=board.date||!complete||!stock.events.includes('可买入'))){
      assigned='exited';status='已卖出';shares=sale.shares;historyDate=sale.date;
      extra={reason:sale.reason,exitPrice:sale.price!,historyStage:'exited',events:[]};
    }else if(exit&&tracked.has(stock.code)){
      assigned='risk';status='触发策略退出条件';
    }else if(complete&&stock.evidence?.mechanicalMetrics?.reviewOnly&&!exit){
      assigned='tracking';status=stock.reason??'财务改善 · 仅观察';
    }else if(complete&&stock.events.includes('可买入')&&!exit){
      assigned='qualified';
    }else if(tracked.has(stock.code)&&stock.price!==null&&!exit){
      assigned='tracking';
      status=stock.events.includes('观察')?'连续符合观察':'上一交易日入池，今日复核';
    }else if(complete&&stock.events.includes('观察')&&!exit){
      assigned='watch';
    }else if(old&&!exit&&old.stock.events.some(e=>e==='观察'||e==='可买入')&&!old.stock.events.includes('策略退出')){
      const qualified=old.stock.events.includes('可买入');
      const waiting=old.stock.evidence?.mechanicalMetrics?.turn===1;
      assigned=qualified||waiting?'tracking':'watch';
      status=qualified?'曾入围 · 待复核':waiting?'财务改善 · 等待价格复核':'曾入观察 · 待复核';
      historyDate=old.date;
      extra={events:[],historyStage:qualified?'qualified':'watch',...(old.stock.evidence?{evidence:old.stock.evidence}:{})};
      carried++;
    }else continue;

    stageCounts[assigned]=(stageCounts[assigned]??0)+1;
    if(assigned!==stage||(query&&!stock.code.includes(query)&&!stock.name.toUpperCase().includes(query)))continue;
    if(historyDate){
      extra.historyDate=historyDate;
      extra.historySource=account?.replayThrough&&historyDate<=account.replayThrough?'历史模拟':'模拟经营';
    }
    rows.push({...stock,...extra,stage:assigned,...(status?{status}:{}),...(shares!==undefined?{shares}:{})});
  }
  if(stage==='exited')rows.sort((a,b)=>(b.historyDate??'').localeCompare(a.historyDate??'')||a.code.localeCompare(b.code));
  if(carried&&(stage==='watch'||stage==='tracking'))rows.sort((a,b)=>Number(!!a.historyDate)-Number(!!b.historyDate)||
    (b.historyDate??'').localeCompare(a.historyDate??'')||(b.evidence?.fscore??0)-(a.evidence?.fscore??0)||a.code.localeCompare(b.code));
  const stocks=rows.slice(page*40,(page+1)*40);
  // Old evidence is never a quote. Read only the displayed page at the selected close.
  if(options.daily&&stocks.some(s=>s.price===null)&&existsSync(options.daily)){
    const db=new DatabaseSync(options.daily,{readOnly:true});
    try{
      const closing=db.prepare('SELECT close FROM bars WHERE date=? AND code=? AND close>0');
      for(const row of stocks)if(row.price===null){
        const price=closing.get(board.date,row.code)?.close;
        if(typeof price==='number')row.price=price;
      }
    }finally{db.close();}
  }
  return {date:board.date,dates,version:board.version,coverage:board.coverage,stageCounts,
    ...(account?.replayThrough?{replayThrough:account.replayThrough}:{}),...(options.archived?{replayDate:true}:{}),
    ...(options.history?{replaySignals:options.history.signalDates(board.date)}:{}),
    ...(options.issue?{historyIssue:options.issue}:{}),...(carried?{carried}:{}),
    priorDate:previous?.date??null,accountDate:account?.date??null,total:rows.length,
    stocks};
}

export function isStrategyBoardStage(value:string):value is StrategyBoardStage {
  return (stages as readonly string[]).includes(value);
}
