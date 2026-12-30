import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import type {FundDay,WaveFund} from '../src/strategies/fund.js';
import type {WaveDay,WaveStock} from '../src/api/protocol.js';
import {gapNotice,replayGap,requireCurrentWindow} from '../src/strategies/fund-continuity.js';
import {localStudy,annualSnapshot,followPrices} from '../src/strategies/fund-local-study.js';
import {publicScreen,publicSelection,workbenchRows} from '../src/strategies/market-selection.js';
import {settleSurprise} from '../src/strategies/surprise.js';
import {minuteCoverage} from '../src/strategies/minute-tape.js';

const cal=['2026-12-25','2026-12-28','2026-12-29','2026-12-30'];
const until=cal[3]!;
it('counts only the unobserved trading sessions, excluding both settled endpoints',()=>{
  expect(replayGap(cal,cal[0],until,cal[2])).toEqual({from:cal[1],to:cal[1],count:1,resume:cal[2]});
  expect(replayGap(cal,cal[0],cal[1]!,cal[1])).toBeUndefined();
  expect(gapNotice(replayGap(cal,cal[0],until))).toContain('3 个交易日');
  expect(replayGap(cal,undefined,until)).toBeUndefined();
  expect(replayGap(cal,until,until)).toBeUndefined();
});
it('never accepts a stale replay after original data have advanced or gone missing',()=>{
  expect(()=>requireCurrentWindow(cal[0]!,cal[0]!,until)).not.toThrow();
  for(const end of ['',cal[2]!,'2027-01-04'])expect(()=>requireCurrentWindow(cal[0]!,end,until)).toThrow('重新模拟');
});
it('separates estimated or absent tail sessions and advances when an original partition is present',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-coverage-'));
  try{
    function save(original:boolean){
      const days=cal.slice(0,3).map((date,i)=>({date,sha:'a'.repeat(64),estimated:i===2&&!original,rows:1,stocks:1}));
      writeFileSync(join(dir,'2026-12.json'),JSON.stringify({days}));
      for(const day of days)writeFileSync(join(dir,day.date+'.bin.gz'),'');
    }
    save(false);
    expect(minuteCoverage(dir,cal,until)).toMatchObject({tail:2,estimated:1,unavailable:1,through:cal[1]});
    save(true);
    expect(minuteCoverage(dir,cal,until)).toMatchObject({tail:1,estimated:0,unavailable:1,through:cal[2]});
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('accepts a local comparison for only its account, strategy version and date',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-notes-'));
  const id=randomUUID(),version='v1';
  try{
    mkdirSync(join(dir,'fund-research-notes'));
    const p=join(dir,'fund-research-notes',id+'.json');
    const data={accountId:id,version,asOf:until,title:'未采用',summary:'仅研究',rows:[['原版','稳定','对照']]};
    writeFileSync(p,JSON.stringify(data));
    expect(localStudy(dir,{id,version},until)).toEqual(data);
    expect(localStudy(dir,{id,version:'v2'},until)).toBeUndefined();
    expect(localStudy(dir,{id,version},cal[0]!)).toBeUndefined();
    expect(localStudy(dir,{id:'../'+id,version},until)).toBeUndefined();
    writeFileSync(p,JSON.stringify({...data,accountId:randomUUID()}));
    expect(localStudy(dir,{id,version},until)).toBeUndefined();
    writeFileSync(p,'{');
    expect(localStudy(dir,{id,version},until)).toBeUndefined();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
const stock:WaveStock={code:'600001.SH',name:'样本',events:['观察'],round:1,price:10,change:0,gap:null,volumeRatio:null,
  waveEntryAllowed:false,evidence:{fscore:8,pbSectorPct:.2,mechanicalMetrics:{turn:1,pb:1.1,reviewOnly:1}}};
it('reviews prices after valuation drops without turning the watchlist into planned orders',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-watch-'));
  try{
    const file=join(dir,'bars.sqlite');
    const db=new DatabaseSync(file);
    db.exec('CREATE TABLE bars(code TEXT,date TEXT,volume INTEGER,close REAL,adj_factor REAL); BEGIN');
    const add=db.prepare('INSERT INTO bars VALUES(?,?,1,?,1)');
    for(let i=0;i<252;i++)add.run(stock.code,new Date(Date.parse(until)-i*86400000).toISOString().slice(0,10),i===0?8:10);
    add.run(stock.code,'2026-12-31',12);db.exec('COMMIT');db.close();
    const watch=annualSnapshot(cal[0]!,[stock]);
    const rule={pbPct:25,discountPct:15,momentumPct:0} as Parameters<typeof followPrices>[3];
    expect(followPrices(file,watch,'2026-12-20',rule,8)).toHaveLength(0);
    expect(followPrices(file,watch,'2027-03-01',rule,8)).toHaveLength(0);
    const rows=followPrices(file,watch,until,rule,8);
    expect(rows[0]).toMatchObject({category:'价格复核',price:8});
    const report={last:{date:until,positions:[],pending:[],evidence:[]},trades:[]} as unknown as ReturnType<WaveFund['workbenchSelection']>;
    const source=()=>({date:until,stocks:publicScreen([stock])});
    expect(publicSelection(report,source)?.plans).toEqual([]);
    let calls=0;
    const pool={codes:[stock.code],read:()=>{calls++;return rows;}};
    expect(workbenchRows(report,source,new URLSearchParams('group=plans'),pool).counts).toMatchObject({plans:0,research:1});
    expect(calls).toBe(0);
    const sample=workbenchRows(report,()=>({date:until,stocks:[]}),new URLSearchParams('group=research'),pool);
    expect(sample.rows).toHaveLength(1);expect(calls).toBe(1);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('records only fresh breakouts blocked by market defense, preserving exits',()=>{
  const day={date:until,equity:1e6,cash:1e6,positions:[],gaps:[],review:[],pending:[{side:'买入'},{side:'卖出'}]} as unknown as FundDay;
  const board={stocks:[{...stock,evidence:{mechanicalMetrics:{w17_ready:1,regime:1,cold:1,blockedBreakout:1}}},{...stock,code:'600002.SH'}]} as WaveDay;
  settleSurprise(day,[],cal,board,true);
  expect(day.pending).toEqual([{side:'卖出'}]);
  const report={last:{date:until,positions:[],pending:[],evidence:[]},trades:[]} as unknown as ReturnType<WaveFund['workbenchSelection']>;
  expect(workbenchRows(report,()=>({date:until,stocks:publicScreen(board.stocks)}),new URLSearchParams()).gate).toBe('市场防御、长期偏冷');
  expect(day.review.join('')).toContain('市场防御、长期偏冷，暂停新开仓。今日首次突破 1 只');
});

it('keeps the financial watch when the price store is unavailable or the trading snapshot is partial',()=>{
  const frame=annualSnapshot(cal[0]!,[{...stock,events:['可买入']}]);
  const rule={pbPct:25,discountPct:15,momentumPct:0} as Parameters<typeof followPrices>[3];
  const rows=followPrices(join(tmpdir(),randomUUID()),frame,until,rule,8);
  expect(rows).toEqual([expect.objectContaining({code:stock.code,category:'价格待核',price:null})]);
  const report={last:{date:until,positions:[],pending:[],evidence:[]},trades:[]} as unknown as ReturnType<WaveFund['workbenchSelection']>;
  expect(workbenchRows(report,()=>undefined,new URLSearchParams('group=research'),{codes:[stock.code],read:()=>rows}))
    .toMatchObject({complete:false,researchReady:true,total:1,counts:{research:1,plans:0,ordered:0}});
});
