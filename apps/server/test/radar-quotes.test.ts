import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { captureOpeningEvidence, readOpeningEvidence } from '../src/strategies/opening-evidence.js';
import { collectQuoteScopes, RadarQuotes, type RadarQuote } from '../src/watches/quotes.js';

const code='600519.SH',second='000001.SZ';
const row=(symbol:string,time:string,price=10):RadarQuote=>({code:symbol,quote_time:time,price,
  prev_close:9,change_pct:null,volume_ratio:null,volume_shares:500_000,limit_up:11,limit_down:8});

it('merges roles and quote requests while retaining each scope',async()=>{
  const now=()=>new Date('2026-12-10T10:00:00+08:00');
  const batches:string[][]=[];
  const radar=new RadarQuotes(async codes=>{
    batches.push(codes);
    return {data:{quotes:codes.map(symbol=>row(symbol,now().toISOString()))}};
  },now);
  const groups={condition:[code],held:[second],followed:[code,'invalid'],order:[code],candidate:[second]};
  expect([...collectQuoteScopes(groups)]).toEqual([
    [code,new Set(['order','condition','followed'])],[second,new Set(['held','candidate'])],
  ]);
  const [one,two]=await Promise.all([radar.get([code,code]),radar.get([second,code])]);
  expect(batches).toEqual([[code,second]]);
  expect(one[0]).toBe(two[1]);
  expect(await radar.observe(groups)).toMatchObject({tracked:2,fresh:2,
    scopes:{condition:1,held:1,followed:1,order:1,candidate:1,'fund-holding':0}});
  expect(await radar.observe(groups,false)).toMatchObject({tracked:2,fresh:null});
  expect(batches).toHaveLength(1);
});

it('rejects stale, future and auction quotes for trading and retries failed requests',async()=>{
  let time=Date.parse('2026-12-10T09:30:01+08:00'),calls=0;
  const radar=new RadarQuotes(async()=>{
    calls++;
    const stamp=new Date(time).toISOString();
    if(calls===2)return {stale:true,data:{quotes:[row(code,stamp)]}};
    if(calls===3)throw Error('temporarily offline');
    const returned=calls===1?time-2000:calls===4?time+1000:time;
    return {data:{quotes:[row(code,new Date(returned).toISOString())]}};
  },()=>new Date(time));
  expect(await radar.get([code])).toHaveLength(1);
  for(let tries=0;tries<3;tries++)expect(await radar.get([code],'trade')).toEqual([]);
  expect(await radar.get([code],'trade')).toMatchObject([{quote_time:new Date(time).toISOString()}]);
  time+=61_000;
  expect(await radar.get([code],'trade')).toMatchObject([{quote_time:new Date(time).toISOString()}]);
  expect(calls).toBe(6);
});

it('keeps a provider slot available for opening orders during a wide observation sweep',async()=>{
  const now=()=>new Date('2026-12-10T09:30:05+08:00');
  const calls:Array<{codes:string[];finish:()=>void}>=[];
  const radar=new RadarQuotes(codes=>new Promise(resolve=>calls.push({codes,
    finish:()=>resolve({data:{quotes:codes.map(symbol=>row(symbol,now().toISOString()))}}),
  })),now);
  const large=radar.get(Array.from({length:80},(_,index)=>`601${String(index).padStart(3,'0')}.SH`));
  await Promise.resolve();
  expect(calls.map(call=>call.codes.length)).toEqual([20,20,20]);
  const order=radar.get([code],'trade');
  await Promise.resolve();
  expect(calls[3]!.codes).toEqual([code]);
  calls[3]!.finish();
  expect(await order).toHaveLength(1);
  calls.slice(0,3).forEach(call=>call.finish());
  await Promise.resolve();
  await Promise.resolve();
  calls[4]!.finish();
  expect(await large).toHaveLength(80);
});

it('returns completed opening quote batches within the budget while other orders and marks still wait',async()=>{
  vi.useFakeTimers();
  try{
    const now=()=>new Date('2026-12-10T09:30:05+08:00');
    const calls:Array<{codes:string[];finish:()=>void}>=[];
    const radar=new RadarQuotes(codes=>new Promise(resolve=>calls.push({codes,
      finish:()=>resolve({data:{quotes:codes.map(symbol=>row(symbol,now().toISOString()))}}),
    })),now);
    const orders=Array.from({length:21},(_,i)=>`600${String(i).padStart(3,'0')}.SH`);
    const quotes=radar.getOpening(orders,[second],500);
    await Promise.resolve();
    expect(calls.map(call=>call.codes)).toEqual([orders.slice(0,20),orders.slice(20),[second]]);
    calls[0]!.finish();
    await vi.advanceTimersByTimeAsync(500);
    expect((await quotes).map(quote=>quote.code)).toEqual(orders.slice(0,20));
    calls[1]!.finish();
    expect((await radar.getOpening(orders.slice(20),[second],500)).map(quote=>quote.code)).toEqual(orders.slice(20));
    calls[2]!.finish();
    expect(await radar.get([second])).toHaveLength(1);
  }finally{vi.useRealTimers();}
});

it('archives newly received candidate quotes during the opening window without fetching twice for orders',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-opening-radar-'));
  const day='2026-12-10';
  let clock=Date.parse(day+'T09:30:05+08:00'),requests=0;
  const quote={...row(code,new Date(clock-1000).toISOString()),
    order_book:{bids:[{price:9.99,shares:2000}],asks:[{price:10.01,shares:2000}]}};
  const radar=new RadarQuotes(async()=>({
    data:{quotes:[requests++===0?quote:{...quote,quote_time:new Date(clock).toISOString()},
      row(second,new Date(clock+10_000).toISOString())]},
  }),()=>new Date(clock),(at,quotes)=>captureOpeningEvidence(directory,at,'测试数据站',quotes));
  try{
    expect(await radar.observe({candidate:[code,second]})).toMatchObject({tracked:2,fresh:1});
    expect(await radar.get([code],'trade')).toEqual([quote]);
    expect(requests).toBe(1);
    expect(readOpeningEvidence(directory,day)).toEqual([{source:'测试数据站',at:new Date(clock).toISOString(),quotes:[quote]}]);
    clock=Date.parse(day+'T09:35:00+08:00');
    expect(await radar.get([code],'trade')).toHaveLength(1);
    expect(readOpeningEvidence(directory,day)).toHaveLength(1);
  }finally{rmSync(directory,{recursive:true,force:true});}
});

it('rejects contradictory opening prints in a batch and across restart until a new exchange timestamp',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-opening-conflict-'));
  const day='2026-12-10';
  let clock=Date.parse(day+'T09:30:20+08:00');
  const stamp=new Date(clock-1000).toISOString();
  const depth={bids:[{price:9.99,shares:2000}],asks:[{price:10.01,shares:2000}]};
  const original={...row(code,stamp),order_book:depth};
  const contradiction={...original,order_book:{...depth,asks:[{price:10.01,shares:1000}]}};
  let replies=[original,contradiction,row(second,stamp)];
  const start=()=>new RadarQuotes(async()=>({data:{quotes:replies}}),()=>new Date(clock),
    (at,quotes)=>captureOpeningEvidence(directory,at,'测试数据站',quotes),
    date=>readOpeningEvidence(directory,date)?.flatMap(record=>record.quotes));
  try{
    const first=start();
    expect((await first.get([code,second],'trade')).map(quote=>quote.code)).toEqual([second]);
    expect(readOpeningEvidence(directory,day)?.[0]?.quotes).toEqual(replies);
    replies=[original];
    clock+=1000;
    expect(await first.get([code],'trade')).toEqual([]);
    const restarted=start();
    clock+=1000;
    expect(await restarted.get([code],'trade')).toEqual([]);
    replies=[{...original,quote_time:new Date(clock).toISOString()}];
    expect(await restarted.get([code],'trade')).toEqual(replies);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
