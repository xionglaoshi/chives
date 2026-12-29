import {describe,it,expect} from 'vitest';
import {decide,drawEvent,liquidityDraw,paperPath,volumeDraw} from '../src/strategies/liquidity-dice.js';
import {execute,type FundDay} from '../src/strategies/fund.js';
import {lot,matchOpening,type Tick} from '../src/strategies/fund-execution.js';
import {fill,type MatchEvidence} from '../src/strategies/minute-engine.js';
import {view} from '../src/strategies/minute-books.js';
import {overnightExample} from '../src/api/intraday.js';

const code='600001.SH',date='2025-01-03',prior='2025-01-02';
function quote(sell=false,bid=4000,ask=1000){
 const price=sell?9:11;
 return {code,price,limit_up:11,limit_down:9,prev_close:10,volume_shares:100000,quote_time:date+'T09:31:03+08:00',
   order_book:{bids:bid?[{price,shares:bid}]:[],asks:ask?[{price,shares:ask}]:[]}};
}
const order=(q:Tick,sell=false,path=0)=>matchOpening(q,lot(code)!,sell,1000,20000,1000,undefined,{...paperPath,path});
describe('reproducible fills',()=>{
 it('keeps the opt-in assumption distinct from observed queues and zero capacity',()=>{
   const at=date+'T09:32:00+08:00';
   const assumed=(capacity:number,path=0)=>volumeDraw(code,at,false,2000,100,capacity,{...paperPath,path},80);
   expect(assumed(100)).toMatchObject({model:'unknown-80-v1',probability:.8});
   expect(assumed(0)).toMatchObject({filled:false,probability:0});
   expect(Array.from({length:4096},(_,i)=>assumed(100,i)).filter(v=>v.filled).length/4096).toBeCloseTo(.8,1);
   expect(volumeDraw(code,at,false,2000,100,100,paperPath).probability).toBe(.05);
   expect(order(quote(false,4000,0))).toMatchObject({draw:{probability:0,filled:false}});
 });
 it('uses one random event per quote, side and replica',()=>{
   expect(()=>decide('i',NaN)).toThrow();
   expect(()=>decide('i',1.01)).toThrow();
   expect(()=>drawEvent('i',{seed:' ',path:0})).toThrow();
   expect(()=>drawEvent('i',{seed:'p',path:-1})).toThrow();
   expect(decide('i',0).filled).toBe(false);
   expect(decide('i',1).filled).toBe(true);
   expect(decide('i',.5).draw).toBe(decide('i',.1).draw);
   expect(decide('i',.5).draw).not.toBe(decide('j',.5).draw);
 });
 it.each([false,true])('converges to 1/N, with no retry lottery. Sell=%s',sell=>{
   const q=sell?quote(true,1000,4000):quote();
   const count=10000;
   let accepted=0;
   for(let i=0;i<count;i++){
     const a=liquidityDraw(q,q.order_book,sell,1000,1000,{...paperPath,path:i});
     if(a.filled)accepted++;
   }
   expect(Math.abs(accepted/count-.25)).toBeLessThan(.02);
   let both=new Set<boolean>();
   for(let i=0;i<32;i++){
     const hit=order(q,sell,i);
     expect(hit).toEqual(order(q,sell,i));
     const receipt='fill' in hit?hit.fill.draw!:hit.draw!;
     expect(receipt).toMatchObject({probability:.25,limit:true,filled:'fill' in hit});
     if('fill' in hit){expect(hit.fill.shares).toBe(1000);expect(hit.fill.averagePrice).toBe(q.price);}
     both.add(receipt.filled);
   }
   expect(both.size).toBe(2);
 });
 it('excludes absent, crossed, out-of-range and empty books and respects order size',()=>{
   expect(order(quote(false,4000,0))).toMatchObject({draw:{probability:0,filled:false}});
   expect(order(quote(true,0,4000),true)).toMatchObject({draw:{probability:0,filled:false}});
   const {order_book,...empty}=quote();
   expect(order(empty)).not.toHaveProperty('fill');
   expect(order(quote(false,0,200))).toMatchObject({fill:{shares:200,draw:{probability:1}}});
   expect(order({...empty,order_book:{bids:order_book.bids,asks:[{price:10,shares:100}]}})).not.toHaveProperty('fill');
   expect(order({...empty,order_book:{bids:order_book.bids,asks:[{price:11.01,shares:100}]}})).not.toHaveProperty('fill');
   const regular={...quote(),price:10,order_book:{asks:[{price:10,shares:100}],bids:[{price:9.99,shares:4000}]}};
   const a=order(regular),b=order({...regular,quote_time:'2025-01-03T01:31:03.000Z'});
   expect(a).toEqual(b);
   const draw='fill' in a?a.fill.draw!:a.draw!;
   expect(draw.limit).toBe(false);expect(draw.probability).toBeGreaterThan(0);expect(draw.probability).toBeLessThan(1);
 });
 it('paper trading retains failed sales, respects T+1, and cannot replay the same market event for a different roll',()=>{
   const q=quote(true,100,900000);
   const day={date,cash:0,pending:[{code,name:'样本',signal:prior,side:'卖出',reason:'到期'}],
     positions:[{code,shares:100,bought:prior,close:10,cost:1000}],trades:[],gaps:[]} as unknown as FundDay;
   const tick=()=>execute(day,prior,[q],new Date(q.quote_time),true);
   tick();tick();
   expect(day.trades[0]?.draw).toMatchObject({filled:false});
   expect(day.trades[0]?.draw).toEqual(day.trades[1]?.draw);
   expect(day.cash).toBe(0);expect(day.pending).toHaveLength(1);
   day.positions[0]!.bought=date;
   tick();expect(day.trades.at(-1)?.draw).toBeUndefined();
 });
 it('uses a later-in-the-minute limit touch only to bound volume, never to veto the earlier book',()=>{
   const s={code,prev:10,up:11,lo:9,total:1e8,floating:5e7,adv:50000,age:1,hit:1,eligible:true,off:0,count:1,mark:null};
   const b={t:572,price:11,high:11,low:10.85,open:10.86,amount:109500,volume:10000};
   const tick={...quote(),price:10.86,order_book:{bids:[{price:10.85,shares:200}],asks:[{price:10.87,shares:2000}]}};
   const books=new Map([[code+'@572',tick]]);
   const proof:MatchEvidence={};
   expect(fill(s,b,overnightExample,false,20000,view(books,paperPath,false),date,proof)).toMatchObject({shares:500,price:10.87});
   expect(proof.draw).toMatchObject({limit:false,probability:1,filled:true});
   for(const ts of ['09:31:00','09:32:01']){
     tick.quote_time=date+'T'+ts+'+08:00';
     expect(fill(s,b,overnightExample,false,20000,books,date)).toBeUndefined();
   }
   expect(fill(s,b,overnightExample,false,20000,view(books,paperPath,false,571),date)).toBeUndefined();
 });
});

it('looks up the next observable book once, rejects stale data, and persists only the requested symbols',async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const {archivedQuotes,captureNext,neededQuotes}=await import('../src/strategies/shadow-quotes.js');
 const dir=mkdtempSync(join(tmpdir(),'shadow-books-'));
 try{
   const q=quote(),now=()=>new Date(date+'T09:31:05+08:00');
   const codes=neededQuotes([{code,time:571,action:'signal',reason:'test'}],571);
   let calls=0;
   const gateway={baseUrl:'http://127.0.0.1',fetchImpl:async()=>{
     calls++;
     return Response.json({status:'ok',as_of:q.quote_time,data:{quotes:[q,{...q,code:'600002.SH'},
       {...q,quote_time:date+'T09:31:00+08:00'}]}});
   }};
   expect(await captureNext(dir,date,571,codes,gateway,now)).toBe(1);
   expect(await captureNext(dir,date,571,codes,gateway,now)).toBe(0);
   expect(calls).toBe(1);
   expect(archivedQuotes(dir,date,571).size).toBe(0);
   const observed=archivedQuotes(dir,date,572);
   expect(observed.size).toBe(1);expect(observed.get(code+'@572')).toEqual(q);
   await expect(captureNext(dir,date,572,codes,gateway,now)).rejects.toThrow('追补');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('never treats a mismatched last trade and opposing quote as a fill',()=>{
  const q={...quote(),order_book:{bids:[],asks:[{price:10,shares:10000}]}};
  expect(order(q)).toMatchObject({failure:'对手盘与行情偏差超过保护范围',evidenceGap:true});
});
