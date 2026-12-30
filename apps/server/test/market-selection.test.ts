import {it,expect} from 'vitest';
import type {WaveStock,WaveDay} from '../src/api/protocol.js';
import type {WaveFund} from '../src/strategies/fund.js';
import {createHash} from 'node:crypto';
import {publicScreen,publicSelection,workbenchRows,marketScreenReader} from '../src/strategies/market-selection.js';

const date='2026-12-28';
const stock=(code:string,events=['观察']):WaveStock=>({code,name:'股票'+code,events,price:10,change:.05,
  volumeRatio:1.4,round:1,gap:null,reason:'本机细节'});
const entries=publicScreen([stock('A'),stock('A',['可买入']),stock('B'),stock('C'),stock('D'),stock('E'),stock('F'),
  {...stock('G'),evidence:{membershipResearchOnly:true}},stock('H',['观察','策略退出']),stock('I'),stock('I',['主升浪移出'])]);
const source=()=>({date,stocks:entries});
const report={last:{date,positions:[{code:'D',shares:100}],pending:[{code:'C',name:'股票C',side:'买入'},{code:'D',side:'卖出'}],evidence:[]},
  trades:[{date,code:'B',side:'卖出',price:12,shares:100,realizedPnl:198,soldCost:1000},
  {date:'2026-12-25',code:'A',side:'卖出',price:12,shares:100,realizedPnl:198,soldCost:1000},
  {date:'2026-12-25',code:'E',side:'卖出',price:12,shares:100}]} as unknown as ReturnType<WaveFund['report']>;
it('separates waiting, qualified, real orders, holdings and sold securities, dropping private fields',()=>{
  const s=publicSelection(report,source)!;
  expect(s.research.map(s=>s.code)).toEqual(['A','B','C','D','E','F']);
  expect(s.plans).toEqual([]);
  const checked={...stock('A',['可买入']),entryChecks:[{stage:'买入' as const,label:'价格',actual:2,threshold:1,passed:true}]};
  expect(publicSelection(report,()=>({date,stocks:publicScreen([checked])}))?.plans)
    .toEqual([{code:'A',name:'股票A',category:'已达买点'}]);
  expect(JSON.stringify([s.plans,s.research])).not.toContain('本机细节');
  expect(publicSelection(report,()=>({...source(),date:'2025-12-28'}))?.plans).toEqual([]);
  const rows=(query:string)=>workbenchRows(report,source,new URLSearchParams(query));
  expect(rows('group=plans').counts).toMatchObject({plans:0,qualified:0,research:6,sell:1,exits:3,trades:3,ordered:1});
  expect(rows('group=exits&filter=盈利').total).toBe(2);
  expect(rows('group=plans&filter=等待买点').rows.map(r=>r.code)).toEqual([]);
  expect(rows('group=research&brief=1').rows).toHaveLength(4);
  expect(rows('group=trades&q=E').total).toBe(1);
});
it('requires the exact settled snapshot, retries on incomplete frames and reuses a verified frame',()=>{
  const board={date,coverage:{status:'complete'},stocks:[stock('A')]} as WaveDay;
  const usable={...report,last:{...report.last!,snapshot:createHash('sha256').update(JSON.stringify(board)).digest('hex')}};
  let n=0;
  const read=marketScreenReader()({} as WaveFund,'key',()=>++n===1?{...board,stocks:[]}:board);
  expect(read(usable)).toBeUndefined();
  expect(read(usable)?.stocks).toHaveLength(1);
  expect(read(usable)?.stocks).toHaveLength(1);
  expect(read(usable)?.board).toBe(board);
  expect(n).toBe(2);
});

it('surfaces a held stock with a fresh exit signal before the next sell order, without doubling pending exits',()=>{
  const s=workbenchRows({...report,last:{...report.last!,positions:[...report.last!.positions,{...report.last!.positions[0]!,code:'F',shares:100}]}},
    ()=>({...source(),exits:[stock('D',['策略退出']),stock('F',['策略退出'])]}),new URLSearchParams('group=sell'));
  expect(s.counts.sell).toBe(2);
  expect(s.rows.map(r=>r.category)).toEqual(['待卖出','退出信号']);
});

it('shows all touched stocks independently of the morning snapshot and keeps trading filters separate',async()=>{
  const {touchObservation}=await import('../src/strategies/limit-observation.js');
  const days=['2026-12-25',date];
  const first={code:'600001.SH',name:'甲',dates:days,limit:11,close:10.4,sealed:false,main:true};
  const extra={...first,code:'300002.SZ',name:'乙',dates:[date],main:false};
  const watch=touchObservation({missing:[],stocks:[extra,first]},days,undefined);
  const ledger={...report,last:{...report.last!,positions:[],pending:[],evidence:[]},trades:[]};
  const get=(q:string)=>workbenchRows(ledger,()=>undefined,new URLSearchParams(q),watch);
  expect(get('group=plans&brief=1')).toMatchObject({complete:false,researchReady:true,counts:{research:2,plans:0,qualified:0},rows:[]});
  const list=get('group=research');
  expect(list.rows.map(r=>r.code)).toEqual([first.code,extra.code]);
  expect(list.rows[0]?.reason).toContain('盘中触板后回落');
  expect(get('group=research&filter=范围外&q=乙').total).toBe(1);
  expect(get('group=research&filter=主板观察').total).toBe(1);
  const rolled=workbenchRows(report,source,new URLSearchParams('group=research'),watch);
  expect(rolled.rows.map(r=>r.code)).toEqual([first.code,extra.code]);
  expect(rolled.counts.plans).toBe(0);
  const partial=touchObservation({missing:[days[0]!],stocks:[extra]},days,undefined);
  expect(workbenchRows(ledger,()=>undefined,new URLSearchParams('group=research'),partial))
    .toMatchObject({researchReady:false,counts:{research:1},total:1});
});
