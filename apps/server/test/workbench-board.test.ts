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

import {annualWatchStart,SelectionHistory,selectionFrame,studySelections,saveSelectionHistory,readSelectionHistory} from '../src/strategies/selection-history.js';
import type {FundDay} from '../src/strategies/fund.js';
import type {FundStudy} from '../src/bots/fund-study.js';

it('keeps reviewed annual observations out of orders, current buy signals and future dates',()=>{
  const frames=[
    snapshot('2025-04-30',[stock(9,['观察'])]),
    snapshot('2026-04-30',[stock(1,['观察']),stock(2,['观察','可买入']),stock(7,['观察'])]),
    snapshot('2026-06-30',[stock(8,['观察'])],'missing'),
    snapshot('2026-12-11',[stock(3,['观察','可买入'])])
  ].map(selectionFrame);
  const history=new SelectionHistory(frames);
  const archived={...account,replayThrough:'2026-12-10',positions:[],pending:[],trades:[],exits:[account.trades[1]!]};
  const render=(stage:Parameters<typeof strategyWorkbenchBoard>[4],annual=true)=>
    strategyWorkbenchBoard(snapshot('2026-12-10',[]),undefined,archived,history.dates,stage,'',0,{history,annual});
  const r=render('watch');
  expect(r.stageCounts).toMatchObject({watch:1,tracking:1,qualified:0,holding:0,exited:1,planned:0});
  expect(r.replaySignals).toEqual({'2025-04-30':1,'2026-04-30':3});
  expect(r.stocks[0]).toMatchObject({code:stock(1).code,historyDate:'2026-04-30',historyStage:'watch',price:null,events:[]});
  expect(render('tracking').stocks[0]).toMatchObject({code:stock(2).code,historyStage:'qualified',historySource:'历史模拟',events:[]});
  expect(render('exited').stocks[0]).toMatchObject({code:stock(7).code,historyDate:'2026-12-10',exitPrice:12});
  expect(render('watch',false).stocks).toEqual([]);
  expect(render('qualified').stocks).toEqual([]);
  expect(history.read('2026-04-30')!.stocks[1]!.events).toContain('可买入');
  const afterChange=strategyWorkbenchBoard(snapshot('2026-12-10',[]),undefined,{...archived,since:'2026-05-01'},[], 'watch','',0,{history,annual:true});
  expect(afterChange.carried).toBeUndefined();
});

it('keeps a full exit until a new trade and does not count partial sales as exits',()=>{
  const sell=account.trades[1]!;
  const reentry={...account.trades[0]!,code:sell.code};
  const open={...account.positions[0]!,code:sell.code};
  for(const trade of [sell,reentry]){
    const current={...account,positions:[open],pending:[],trades:[trade],exits:[sell]};
    const r=strategyWorkbenchBoard(snapshot('2026-12-10',[]),undefined,current,[],'holding','',0);
    expect(r.stageCounts).toMatchObject({holding:1,exited:0});
  }
  const r=strategyWorkbenchBoard(snapshot('2026-12-11',[],'missing'),undefined,
    {...account,trades:[],exits:[sell]},[],'exited',sell.code,0);
  expect(r.stageCounts.qualified).toBeNull();
  expect(r.stocks[0]).toMatchObject({exitPrice:12,historySource:'模拟经营',historyDate:'2026-12-10'});
});

it('binds the study archive to its account, dates and verified ending, without overwriting it',()=>{
  const root=mkdtempSync(join(tmpdir(),'selection-proof-'));
  try{
    const date='2026-12-09',end='2026-12-10';
    const study={primary:'base',dates:[date,end],symbols:[[stock(1).code,'样本1']],qualified:[[0,0,8,5,.1,.3,-.12]]} as FundStudy;
    const frames=studySelections(study);
    const ledger=[{date},{date:end}] as FundDay[];
    expect(()=>saveSelectionHistory(root,'a',ledger.slice(1),frames)).toThrow();
    saveSelectionHistory(root,'a',ledger,frames);
    expect(()=>saveSelectionHistory(root,'a',ledger,frames)).toThrow();
    expect(()=>readSelectionHistory(root,'b',ledger,end)).toThrow();
    expect(()=>readSelectionHistory(root,'a',ledger.map(row=>({...row,cash:35})),end)).toThrow();
    const history=readSelectionHistory(root,'a',ledger,end)!;
    expect(history.read(end)?.stocks).toEqual([]);
    expect(history.read(date)?.stocks[0]).toMatchObject({events:['观察','可买入'],evidence:{fscore:8}});
    expect(()=>studySelections(study,new Map([[date,[{...stock(2),evidence:{knownAt:end}}]]]))).toThrow();
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('retains a filing across New Year but not beyond a year, without reviving a buy',()=>{
  expect(annualWatchStart('2024-02-29')).toBe('2023-02-28');
  const history=new SelectionHistory([selectionFrame(snapshot('2026-05-29',[stock(1,['观察','可买入'])]))]);
  const read=(asOf:string)=>strategyWorkbenchBoard(snapshot(asOf,[]),undefined,undefined,[],'tracking','',0,{annual:true,history});
  expect(read('2027-01-04')).toMatchObject({total:1,stageCounts:{qualified:0}});
  expect(read('2027-05-29').stocks).toHaveLength(1);
  expect(read('2027-05-30').stocks).toEqual([]);
  expect(history.read('2026-05-29')?.stocks[0]?.events).toContain('可买入');
});
