import { mkdtempSync,rmSync,utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect,it } from 'vitest';
import { closingBreadth } from '../src/dashboard/compass-breadth.js';
import { MarketCompass } from '../src/dashboard/compass.js';
import { marketObservation } from '../src/events/observations.js';

const day='2026-12-09',prior='2026-12-08';
const stamp=day+'T15:00:00+08:00';
const closed=new Date(day+'T17:00:00+08:00');
function withBars(){
  const dir=mkdtempSync(join(tmpdir(),'chives-compass-')), file=join(dir,'daily.sqlite');
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE securities(code TEXT,board TEXT,list_date TEXT,delist_date TEXT);
    CREATE TABLE meta(key TEXT,value TEXT);
    CREATE TABLE bars(code TEXT,date TEXT,close REAL,volume INTEGER,adj_factor REAL,PRIMARY KEY(code,date));
    INSERT INTO securities VALUES ('a','sh_main',NULL,NULL),('b','sz_main',NULL,NULL),
      ('c','star',NULL,NULL),('d','fund',NULL,NULL),('z','sh_main','2026-12-10',NULL),
      ('f','sh_main',NULL,'2026-12-09');
    INSERT INTO meta VALUES ('last_update_date','2026-12-09');
    INSERT INTO bars VALUES ('a','2026-12-07',100,10,1),('a','2026-12-08',5,0,1),('a','2026-12-09',51,10,2),
      ('b','2026-12-08',10,10,1),('b','2026-12-09',9,10,1),('c','2026-12-08',7,10,1),('c','2026-12-09',7,10,1),
      ('f','2026-12-08',10,10,1),('f','2026-12-09',99,10,1);`);
  db.close();
  const available=new Date(day+'T16:00:00+08:00');
  utimesSync(file,available,available);
  return {file,cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

it('uses only an available closed snapshot and copes with reopening and stock splits',()=>{
  const archive=withBars();
  try {
    expect(closingBreadth(archive.file,day,closed)).toMatchObject({expected:3,covered:3,up:1,down:1,flat:1,upRatio:.5});
    expect(closingBreadth(archive.file,day,new Date(day+'T15:15:00+08:00'))).toBeUndefined();
    expect(closingBreadth(archive.file,prior,closed)).toBeUndefined();
    const db=new DatabaseSync(archive.file);
    db.exec("INSERT INTO securities VALUES ('g','sz_main',NULL,NULL)");db.close();
    utimesSync(archive.file,closed,closed);
    expect(closingBreadth(archive.file,day,closed)).toBeUndefined();
  } finally {archive.cleanup();}
});

it('reports a partial Compass, serves the close fallback and shares the exact benchmark',async()=>{
  const archive=withBars();
  const calls:Array<Record<string,string>>=[];
  const gateway={baseUrl:'http://gateway',fetchImpl:(async(_url,init)=>{
    calls.push(JSON.parse(String(init?.body)).args);
    return Response.json({status:'partial',data:{bars:[{time:day,close:3995.848},
      {time:'2026-12-10',close:10},{time:prior,close:1},{time:prior,close:2}]}});
  }) as typeof fetch};
  const get=(async (url)=>{
    const path=String(url);
    if(path.endsWith('/health'))return Response.json({ok:true,sources:{breadth:{ok:false,last_error:'缺少涨跌家数'}}});
    if(path.includes('/sectors'))return Response.json({ok:true,as_of:stamp,source:'gateway.market_sectors',
      taxonomy:'gateway_industry',fallback:true,rows:[{name:'样例行业',change_pct:1.34}]});
    return Response.json({ok:true,breadth:{up:1,down:0,flat:0,as_of:stamp},regime:{label:'risk_off'},indexes:
      ['000001.SH','399001.SZ','000985.SH','000852.SH','399006.SZ'].map((code,index)=>({code,name:code,
        price:10,change_pct:-index,amount_yuan:300,as_of:stamp}))});
  }) as typeof fetch;
  const compass=new MarketCompass('http://compass',gateway,archive.file,()=>closed,get);
  try {
    const [state,again]=await Promise.all([compass.refresh({at:closed,session:'closed',closedDay:day}),
      compass.benchmark(day,'2026-12-10',day)]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({code:'H00985',end:day});
    expect(again).toEqual([{date:day,close:3995.848}]);
    expect(state.breadth).toMatchObject({up:1,down:1,flat:1});
    expect(state.sentiment?.label).toBe('neutral');
    expect(state.style).toEqual({smallMinusLarge:-1,growthMinusLarge:-2});
    expect(state.status.inputs).toMatchObject({indexes:{state:'ready'},breadth:{state:'fallback'},
      sentiment:{state:'fallback'},industry:{state:'fallback'},benchmark:{state:'ready'}});
    expect(state.amountYuan).toBe(600);
    expect(marketObservation(state,closed).map(event=>event.kind)).toEqual(['data.missing','market.overview']);
    expect(await compass.benchmark(prior,day,day)).toEqual(again);
    const live=await compass.refresh({at:new Date(day+'T10:00:00+08:00'),session:'trading',closedDay:prior});
    expect(live.breadth).toBeNull();
    expect(live.status.inputs.indexes.state).toBe('missing');
    expect(marketObservation(live,new Date(day+'T10:00:00+08:00')).map(event=>event.kind)).toEqual(['data.missing']);
  } finally {archive.cleanup();}
});

it('retains the previous trading close overnight when Compass is still starting',async()=>{
  const archive=withBars();
  const now=()=>new Date('2026-12-10T00:10:00+08:00');
  const direct=(async (_url,init)=>{
    const {tool}=JSON.parse(String(init?.body));
    if(tool==='market_bars')return Response.json({status:'ok',data:{bars:[{time:day,close:10}]}});
    return Response.json({status:'ok',data:{quotes:['000001.SH','399001.SZ','000985.SH','000852.SH','399006.SZ']
      .map(code=>({code,name:code,price:10,amount_yuan:200,change_pct:1,quote_time:stamp}))}});
  }) as typeof fetch;
  const unreachable=(async ()=>{throw Error('connection refused');}) as typeof fetch;
  try{
    const compass=new MarketCompass('http://compass',{baseUrl:'http://gateway',fetchImpl:direct},archive.file,now,unreachable);
    const close=await compass.refresh({at:now(),session:'pre_open',closedDay:day});
    expect(close.status).toMatchObject({day,session:'pre_open',inputs:{indexes:{state:'fallback'},breadth:{state:'fallback'},
      activity:{state:'fallback'},style:{state:'fallback'},industry:{state:'missing'}}});
    expect(close.amountYuan).toBe(400);
    expect(marketObservation(close,now()).map(event=>event.kind)).toEqual(['data.missing','market.overview']);
    const next=await compass.refresh({at:new Date('2026-12-10T09:30:12+08:00'),session:'trading',closedDay:day});
    expect(next.status.inputs.indexes.state).toBe('missing');
  }finally{archive.cleanup();}
});

it('keeps the morning close over lunch and revalidates stored data at session changes',async()=>{
  const archive=withBars();
  const afternoon=new Date(day+'T13:00:30+08:00');
  const lunch=new Date(day+'T12:20:00+08:00');
  const morning=day+'T11:30:00+08:00';
  let listedQuotes=false;
  const get=(async (url)=>{
    const path=String(url);
    if(path.endsWith('/health'))return Response.json({ok:true});
    if(path.includes('/sectors'))return Response.json({ok:true,rows:[]});
    return Response.json({ok:true,breadth:{up:100,down:140,flat:0,up_ratio:100/240,limit_down:3,
      ...(listedQuotes?{source:'gateway.market_overview.listed_quotes',as_of:day+'T12:19:30+08:00'}:{as_of:morning})},regime:{label:'neutral'},indexes:
      ['000001.SH','399001.SZ','000985.SH','000852.SH','399006.SZ'].map(code=>({code,name:code,
        price:10,change_pct:-1,amount_yuan:300,as_of:morning,stale:true}))});
  }) as typeof fetch;
  const gateway={baseUrl:'http://gateway',fetchImpl:(async(_url,init)=>{
    const call=JSON.parse(String(init?.body));
    const bars=[{time:call.args.end,close:3995}];
    return Response.json({status:'ok',data:call.tool==='market_bars'?{bars}:{quotes:[]}});
  }) as typeof fetch};
  const compass=new MarketCompass('http://compass',gateway,archive.file,()=>lunch,get);
  try{
    await compass.refresh({at:lunch,session:'lunch_break',closedDay:prior});
    const noon=compass.snapshot({at:lunch,session:'lunch_break',closedDay:prior});
    expect(noon).toMatchObject({status:{day,inputs:{indexes:{state:'ready'},breadth:{state:'ready'}}},
      breadth:{up:100,down:140},limits:{down:3},benchmark:{date:prior,close:3995}});
    listedQuotes=true;
    const fallback=await compass.refresh({at:lunch,session:'lunch_break',closedDay:prior});
    expect(fallback).toMatchObject({status:{inputs:{breadth:{state:'fallback',source:'沪深在市 A 股逐股报价'}}},
      breadth:{up:100,down:140},limits:{down:null}});
    const noIndexes={...fallback,indexes:[],status:{...fallback.status,inputs:{...fallback.status.inputs,
      indexes:{...fallback.status.inputs.indexes,state:'missing' as const,asOf:null}}}};
    expect(marketObservation(noIndexes,lunch)).toMatchObject([
      {kind:'data.missing'},
      {kind:'market.overview',occurredAt:fallback.status.inputs.breadth.asOf,
        payload:{indexes:[],breadth:{up:100,down:140}}},
    ]);
    expect(compass.snapshot({at:lunch,session:'lunch_break',closedDay:prior})?.breadth).toMatchObject({up:100});
    const later=compass.snapshot({at:afternoon,session:'trading',closedDay:prior});
    expect(later).toMatchObject({status:{day,session:'trading',inputs:{indexes:{state:'stale'},breadth:{state:'stale'}}},
      indexes:[],breadth:null,limits:{down:null},amountYuan:null,benchmark:{date:prior}});
    expect(marketObservation(later!,afternoon).map(event=>event.kind)).toEqual(['data.missing']);
    const close=await compass.refresh({at:closed,session:'closed',closedDay:day});
    expect(close.status.inputs.indexes.state).toBe('stale');
    expect(close.status.inputs.breadth.state).toBe('fallback');
    expect(close.limits.down).toBeNull();
  }finally{archive.cleanup();}
});

it('shares CSI All Share prices across workbenches, freezes lunch and rejects the morning after reopening',async()=>{
  let at=new Date(day+'T11:58:30+08:00'),requests=0;
  let quote_time=day+'T11:58:00+08:00',stale=false;
  const compass=new MarketCompass('',{baseUrl:'http://gateway',fetchImpl:async(_url,init)=>{
    requests++;
    expect(JSON.parse(String(init?.body))).toEqual({tool:'market_quote',args:{codes:['000985.SH']}});
    return Response.json({status:'ok',stale,data:{quotes:[{code:'000985.SH',name:'中证全指',price:4003.67,quote_time}]}});
  }},'',()=>at);
  const lunch=()=>compass.intradayPriceIndex({at,session:'lunch_break',closedDay:prior},day,day+'T11:30:12+08:00');
  const results=await Promise.all(Array.from({length:20},lunch));
  expect(requests).toBe(1);
  for(const row of results)expect(row).toMatchObject({code:'000985.SH',date:day,price:4003.67,asOf:day+'T03:30:00.000Z'});
  at=new Date(day+'T13:00:15+08:00');
  const update=()=>compass.intradayPriceIndex({at,session:'trading',closedDay:prior},day,at.toISOString());
  expect(await update()).toBeUndefined();
  at=new Date(day+'T13:00:30+08:00');
  quote_time=at.toISOString();
  expect(await update()).toMatchObject({date:day,asOf:quote_time});
  expect(await compass.intradayPriceIndex({at,session:'trading',closedDay:prior},day,day+'T11:30:00+08:00')).toBeUndefined();
  for(const invalid of [prior+'T15:00:00+08:00',day+'T15:00:00+08:00',day+'T13:00:30+08:00']){
    at=new Date(+at+180_000);quote_time=invalid;
    expect(await update()).toBeUndefined();
  }
  at=new Date(+at+20_000);quote_time=at.toISOString();stale=true;
  expect(await update()).toBeUndefined();
});

it('keeps trading and performance independent on identical dates in either request order',async()=>{
  for(const tradeFirst of [false,true]){
    const codes:string[]=[];
    const compass=new MarketCompass('',{baseUrl:'http://gateway',fetchImpl:async(_url,init)=>{
      const {code}=JSON.parse(String(init?.body)).args;
      codes.push(code);
      return Response.json({status:'ok',data:{code,bars:[{time:day,close:code==='H00985'?110:90}]}});
    }},'',()=>closed);
    const signal=()=>compass.strategyClose(day,day);
    const perf=()=>compass.benchmark(day,day,day);
    const [a,b]=tradeFirst?[signal,perf]:[perf,signal];
    await Promise.all([a(),b()]);
    expect(await signal()).toEqual([{date:day,close:90}]);
    expect(await perf()).toEqual([{date:day,close:110}]);
    expect(codes.sort()).toEqual(['000300.SH','H00985']);
  }
});
