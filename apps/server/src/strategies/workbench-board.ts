import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import type {StrategyBoardRow,StrategyBoardStage,StrategyWorkbenchBoard,WaveDay} from '../api/protocol.js';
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
  dates:string[],stage:StrategyBoardStage,query:string,page:number):StrategyWorkbenchBoard {
  const complete=board.coverage.status==='complete';
  const previous=complete&&prior?.coverage.status==='complete'&&prior.version===board.version?prior:undefined;
  const tracked=new Set(previous?.stocks.filter(stock=>stock.events.includes('观察')||stock.events.includes('可买入'))
    .map(stock=>stock.code));
  const positions=new Map(account?.positions.filter(position=>position.shares>0).map(position=>[position.code,position]));
  const orders=new Map(account?.pending.map(order=>[order.code,order]));
  const fills=new Map(account?.trades.filter(trade=>trade.shares>0&&trade.price!==null).map(trade=>[trade.code,trade]));
  const candidates=new Map(board.stocks.map(stock=>[stock.code,stock]));
  for(const row of [...positions.values(),...orders.values(),...fills.values()]){
    if(candidates.has(row.code))continue;
    candidates.set(row.code,{code:row.code,name:row.name,events:[],price:null,change:null,gap:null,volumeRatio:null,round:0});
  }

  const stageCounts:StrategyWorkbenchBoard['stageCounts']={watch:complete?0:null,tracking:previous?0:null,qualified:complete?0:null,
    planned:account?0:null,holding:account?0:null,risk:0,exited:account?0:null};
  const rows:StrategyBoardRow[]=[];
  for(const stock of candidates.values()){
    const position=positions.get(stock.code);
    const pending=orders.get(stock.code);
    const fill=fills.get(stock.code);
    const exit=complete&&stock.events.includes('策略退出');
    let assigned:StrategyBoardStage;
    let status:string|undefined;
    let shares=position?.shares;
    if(fill?.side==='卖出'&&!position){
      assigned='exited';status='已卖出';shares=fill.shares;
    }else if(pending?.side==='卖出'||(exit&&(position||tracked.has(stock.code)))){
      assigned='risk';status=pending?.side==='卖出'?'卖出待执行':'触发策略退出条件';
    }else if(position){
      assigned='holding';status=fill?.side==='买入'?'本日买入':position.trend||'账本持仓';
    }else if(pending?.side==='买入'){
      assigned='planned';status='买入待执行';
    }else if(complete&&stock.events.includes('可买入')&&!exit){
      assigned='qualified';
    }else if(tracked.has(stock.code)&&stock.price!==null&&!exit){
      assigned='tracking';
      status=stock.events.includes('观察')?'连续符合观察':'上一交易日入池，今日复核';
    }else if(complete&&stock.events.includes('观察')&&!exit){
      assigned='watch';
    }else continue;

    stageCounts[assigned]=(stageCounts[assigned]??0)+1;
    if(assigned!==stage||(query&&!stock.code.includes(query)&&!stock.name.toUpperCase().includes(query)))continue;
    rows.push({...stock,stage:assigned,...(status?{status}:{}),...(shares!==undefined?{shares}:{})});
  }
  return {date:board.date,dates,version:board.version,coverage:board.coverage,stageCounts,
    priorDate:previous?.date??null,accountDate:account?.date??null,total:rows.length,
    stocks:rows.slice(page*40,(page+1)*40)};
}

export function isStrategyBoardStage(value:string):value is StrategyBoardStage {
  return (stages as readonly string[]).includes(value);
}
