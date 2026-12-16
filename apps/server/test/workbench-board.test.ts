import { expect,it } from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {WaveDay,WaveStock} from '../src/api/protocol.js';
import {strategyBoardDates,strategyWorkbenchBoard} from '../src/strategies/workbench-board.js';
import type {WaveFund} from '../src/strategies/fund.js';

function stock(id:number,events:string[]=[]):WaveStock {
  return {code:`60000${id}.SH`,name:'样本'+id,round:0,events,price:12,change:.01,gap:null,volumeRatio:2};
}
function snapshot(date:string,stocks:WaveStock[],status='complete'):WaveDay {
  return {date,version:'test-v1',generated:date,stocks,picks:[],coverage:{valid:7,expected:7,status}};
}
const board=snapshot('2026-12-09',[
  stock(1,['观察']),stock(2),stock(3,['观察','可买入']),stock(4,['观察','可买入']),
  stock(5,['观察','可买入']),stock(6,['策略退出']),stock(7,['策略退出']),stock(8,['策略退出']),
]);
const prior=snapshot('2026-12-08',[stock(2,['观察']),stock(6,['观察'])]);
const account:NonNullable<ReturnType<WaveFund['strategyBoardAccount']>>={
  date:'2026-12-10',
  pending:[{code:stock(4).code,name:'样本4',side:'买入',reason:'分配完成',signal:board.date}],
  positions:[{code:stock(5).code,name:'样本5',shares:300,cost:3600,close:12,factor:1,bought:'2026-12-10',trend:'建仓'}],
  trades:[
    {code:stock(5).code,name:'样本5',side:'买入',reason:'买入',signal:board.date,date:'2026-12-10',at:'2026-12-10T01:31:00Z',price:12,shares:300,cost:1,status:'已成交'},
    {code:stock(7).code,name:'样本7',side:'卖出',reason:'退出',signal:board.date,date:'2026-12-10',at:'2026-12-10T01:31:00Z',price:12,shares:200,cost:1,status:'已成交'},
    {code:stock(8).code,name:'样本8',side:'卖出',reason:'退出',signal:board.date,date:'2026-12-10',at:'2026-12-10T01:31:00Z',price:null,shares:0,cost:0,status:'未成交'},
  ],
};

it('gives each security at most one stage, using verified orders and fills above pure signals',()=>{
  const render=(stage:Parameters<typeof strategyWorkbenchBoard>[4],q='')=>strategyWorkbenchBoard(board,prior,account,[],stage,q,0);
  expect(render('watch').stageCounts).toEqual({watch:1,tracking:1,qualified:1,planned:1,holding:1,risk:1,exited:1});
  expect(render('tracking').stocks[0]).toMatchObject({code:stock(2).code,status:'上一交易日入池，今日复核'});
  expect(render('planned').stocks[0]?.code).toBe(stock(4).code);
  expect(render('holding').stocks[0]).toMatchObject({status:'本日买入',shares:300});
  expect(render('exited').stocks.map(row=>row.code)).toEqual([stock(7).code]);
  expect(render('qualified','NOTHING')).toMatchObject({total:0,stageCounts:{qualified:1}});
});

it('does not turn incomplete data into zero qualifying counts or consume a different strategy version',()=>{
  const incomplete=snapshot(board.date,board.stocks,'missing');
  const result=strategyWorkbenchBoard(incomplete,{...prior,version:'old'},undefined,[],'tracking','',0);
  expect(result).toMatchObject({total:0,priorDate:null,accountDate:null,
    stageCounts:{watch:null,tracking:null,qualified:null,planned:null,holding:null,exited:null}});
  const mismatch=strategyWorkbenchBoard(board,{...prior,version:'old'},undefined,[],'tracking','',0);
  expect(mismatch.priorDate).toBeNull();
});

it('keeps the latest selectable daily close on the last day with bars',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-board-dates-'));
  const path=join(dir,'daily.sqlite');
  try{
    const db=new DatabaseSync(path);
    try{
      db.exec(`CREATE TABLE calendar(date TEXT PRIMARY KEY); CREATE TABLE bars(date TEXT);
        INSERT INTO calendar VALUES ('2026-12-08'),('2026-12-09'),('2026-12-10'),('2026-12-11');
        INSERT INTO bars VALUES ('2026-12-08'),('2026-12-09'),('2026-12-11');`);
    }finally{db.close();}
    expect(strategyBoardDates(path,'2026-12-10')).toEqual(['2026-12-09','2026-12-08']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
