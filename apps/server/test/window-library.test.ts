import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {windowLibrary,needsDepth} from '../src/strategies/window-library.js';
import {repoRoot} from './support.js';

it('pins a monthly pack, excludes changed inputs and does not fetch again for another Bot',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-windows-'));
 const daily=join(dir,'daily.sqlite'),db=new DatabaseSync(daily);
 db.exec("create table bars(code,date,open,close,volume,adj_factor);insert into bars values ('600000.SH','2026-12-07',10,10,10000,1),('600000.SH','2026-12-08',10,11,10000,1)");
 const pack=Buffer.alloc(24);
 createHash('sha256').update('2026-12-08|600000.SH|1000').digest().copy(pack,0,0,16);
 pack.writeInt32LE(5000,16);pack.writeUInt32LE(1000,20);
 const index=Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:'2026-12-08',months:{'2026-12':{bytes:24,sha256:createHash('sha256').update(pack).digest('hex')}}}));
 const calls:string[]=[];
 const library=()=>windowLibrary(repoRoot,daily,dir,new AbortController().signal,'standard',async name=>{
   calls.push(name);return name==='index.json'?index:pack;
 });
 async function run(){
   const client=library();
   try{return (await client.load('2026-12-08',['600000.SH','600001.SH'])).bars;}
   finally{client.close();}
 }
 try{
   expect(await run()).toMatchObject([{code:'600000.SH',impactPpm:5000,price:10}]);
   expect(await run()).toHaveLength(1);
   expect(calls).toEqual(['index.json','2026-12.bin']);
   db.exec("update bars set close=5 where date='2026-12-08'");
   expect(await run()).toHaveLength(1);
   db.exec("update bars set open=11 where date='2026-12-08'");
   expect(await run()).toEqual([]);
   const probe=library();
   try{
     const result=await probe.load('2026-12-08',['600000.SH','600001.SH','600001.SH']);
     expect(result.bars).toEqual([]);
     expect(probe.stats.missing).toBe(2);
     expect(probe.stats.missingByReason).toEqual({'月包未匹配日线开盘价':1,'缺当日日线':1});
     expect(probe.stats.missingSamples[0]).toEqual({day:'2026-12-08',code:'600000.SH',reason:'月包未匹配日线开盘价'});
     await probe.load('2026-12-08',Array.from({length:501},(_,i)=>String(601000+i)+'.SH'));
     expect(probe.stats.missing).toBe(503);
     expect(probe.stats.missingSamples).toHaveLength(500);
   }finally{probe.close();}
   writeFileSync(join(dir,'2026-12.bin'),'corrupt');
   await run();expect(calls).toHaveLength(3);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
it('keeps microstructure strategies on order books',()=>{
 const strategy={title:'趋势',rules:'日线选股',principle:'量价',summary:'按周换仓'};
 expect(needsDepth(strategy)).toBe(false);
 expect(needsDepth({...strategy,rules:'集合竞价观察封单'})).toBe(true);
});
it('rejects stale or missing months before a model call and shares the index across concurrent trials',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-preflight-'));
 const calls:string[]=[];
 const client=()=>windowLibrary(repoRoot,'unused',dir,new AbortController().signal,'standard',async file=>{
   calls.push(file);
   return Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:'2026-12-08',months:{'2026-12':{bytes:24,sha256:'a'.repeat(64)}}}));
 },'2026-12-08');
 try{
   await Promise.all([client(),client()].map(c=>c.preflight(['2026-12-08'])));
   await expect(client().preflight(['2026-11-30','2026-12-08'])).rejects.toThrow('2026-11');
   await expect(client().preflight(['2026-12-09'])).rejects.toThrow('2026-12-09');
   expect(calls).toEqual(['index.json']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('requires a verified pre-open distribution and an agreeing adjustment ratio',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-ex-date-'));
 const daily=join(dir,'bars.sqlite'),db=new DatabaseSync(daily);
 const day='2026-12-08',code='600000.SH';
 db.exec("CREATE TABLE bars(code,date,open,close,volume,adj_factor); INSERT INTO bars values ('600000.SH','2026-12-07',10,10,10000,.99),('600000.SH','2026-12-08',9.9,11,10000,1)");
 const pack=Buffer.alloc(24);
 createHash('sha256').update(day+'|'+code+'|990').digest().copy(pack,0,0,16);
 pack.writeUInt32LE(1000,20);
 const index=Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:day,months:{'2026-12':{bytes:24,sha256:createHash('sha256').update(pack).digest('hex')}}}));
 let knownAt=day+'T09:31:00+08:00';
 const lib=windowLibrary(repoRoot,daily,dir,new AbortController().signal,'standard',async f=>f==='index.json'?index:pack,day,
  ()=>({issues:[],actions:[{code,id:code+'@'+day,knownAt,exDate:day,recordDate:'2026-12-07',paymentDate:day,
    type:'cash-dividend',cashPerShare:.1,source:'fixture',revision:'a'.repeat(64)}]}));
 try{
  expect((await lib.load(day,[code])).bars).toEqual([]);
  knownAt='2026-12-06T09:00:00+08:00';
  expect((await lib.load(day,[code])).bars[0]?.prev_close).toBe(9.9);
  db.exec("update bars set adj_factor=.91 where date='2026-12-07'");
  expect((await lib.load(day,[code])).bars).toEqual([]);
 }finally{lib.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

it('shares one anonymous distribution pack between creation trials and rejects tampering',async()=>{
 const {gzipSync}=await import('node:zlib');
 const dir=mkdtempSync(join(tmpdir(),'chives-actions-pack-')),calls:string[]=[];
 const day='2024-10-16',code='601098.SH';
 const action={code,id:code+'@'+day,recordDate:'2024-10-15',exDate:day,paymentDate:day,cashPerShare:.1,
  knownAt:'2024-10-09T15:59:59.000Z',type:'cash-dividend',revision:'a'.repeat(64),
  source:'https://static.cninfo.com.cn/finalpage/2024-10-09/1221341868.PDF'};
 const data=gzipSync(JSON.stringify({schema:'chives-distributions-v1',missing:[],through:day,actions:[action],reviews:[]}));
 const index=Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:day,months:{'2024-10':{bytes:24,sha256:'a'.repeat(64)}},
   distributions:{bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')}}));
 const client=()=>windowLibrary(repoRoot,'unused',dir,new AbortController().signal,'standard',async file=>{
  calls.push(file);return file==='index.json'?index:data;
 },day,()=>({actions:[],issues:[]}));
 try{
  for(let i=0;i<2;i++){
   const c=client();await c.preflight([day]);
   expect(c.corporateActions(day,new Date(day+'T09:30:00+08:00'),[code]).actions).toEqual([action]);
   c.close();
  }
  expect(calls).toEqual(['index.json','distributions.json.gz']);
  writeFileSync(join(dir,'distributions.json.gz'),'broken');data.fill(0);
  await expect(client().preflight([day])).rejects.toThrow('校验失败');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('pins opening costs to the session and never applies later book samples retroactively',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-profile-'));
 try{
  for(const [scenario,before,after] of [['ideal',3,3],['standard',5,14],['conservative',10,22],['severe',20,33]] as const){
   const reader=windowLibrary(repoRoot,'unused',dir,new AbortController().signal,scenario);
   expect((await reader.load('2026-12-24',[])).policy.slipBps).toBe(before);
   expect((await reader.load('2026-12-25',[])).policy.slipBps).toBe(after);
   reader.close();
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('blocks unknown risk, protects ST sell prices and refuses ST buys',async()=>{
 const {gzipSync}=await import('node:zlib');
 const {matchWindow,lot}=await import('../src/strategies/fund-execution.js');
 const dir=mkdtempSync(join(tmpdir(),'chives-st-')),daily=join(dir,'daily.sqlite');
 const db=new DatabaseSync(daily),code='605336.SH';
 const dates=['2026-07-02','2026-07-03','2026-07-06'];
 db.exec("create table bars(code,date,open,close,volume,adj_factor)");
 for(const d of ['2026-07-01',...dates])db.prepare('insert into bars values (?,?,10,10,10000,1)').run(code,d);
 const risk=gzipSync(JSON.stringify({schema:'opening-risk-v1',dates,states:{[code]:'022'}}));
 const data=Buffer.concat(dates.map(d=>{
  const b=Buffer.alloc(24);
  createHash('sha256').update(d+'|'+code+'|1000').digest().copy(b,0,0,16);
  b.writeUInt32LE(10000,20);return b;
 }).sort(Buffer.compare));
 const item=(b:Buffer)=>({bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')});
 const index=Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:dates[2],months:{'2026-07':item(data)},openingRisk:item(risk)}));
 const client=windowLibrary(repoRoot,daily,dir,new AbortController().signal,'standard',async f=>f==='index.json'?index:f==='opening-risk.json.gz'?risk:data);
 try{
  await expect(client.preflight(dates,'2026-07-01')).rejects.toThrow('2026-07-01');
  await expect(client.prepareDistributions(dates[2]!,dates[0],['2026-07-04'])).rejects.toThrow('2026-07-04');
  await client.preflight(dates);
  expect(client.sessionRisk('2020-01-01')).toBeUndefined();
  expect(client.sessionRisk(dates[0]!)).toEqual({day:dates[0],sha256:item(risk).sha256,states:{[code]:'0'}});
  expect(client.sessionRisk(dates[1]!)?.states).toEqual({[code]:'2'});
  expect((await client.load(dates[0]!,[code])).bars).toHaveLength(0);
  expect(client.stats.missingByReason).toEqual({'未核实开盘风险状态':1});
  const {bars,policy}=await client.load(dates[1]!,[code]);
  expect(bars[0]).toMatchObject({riskWarning:true,limit_down:9.5,limit_up:10.5});
  expect(matchWindow(bars[0]!,policy,lot(code)!,false,0,10000,0)).toHaveProperty('failure');
  expect(matchWindow(bars[0]!,policy,lot(code)!,true,100,0,100)).toHaveProperty('fill');
  expect((await client.load(dates[2]!,[code])).bars[0]).toMatchObject({limit_down:9,limit_up:11});
 }finally{client.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

it('refreshes a lagging distribution cutoff without waiting for cache expiry',async()=>{
 const {gzipSync}=await import('node:zlib');
 const dir=mkdtempSync(join(tmpdir(),'chives-cutoff-')),calls:string[]=[];
 const day='2024-10-16',prior='2024-10-15';
 let cutoff=prior;
 const blob=gzipSync(JSON.stringify({schema:'chives-distributions-v1',through:day,actions:[],reviews:[],missing:[]}));
 const run=async()=>{
  const client=windowLibrary(repoRoot,'unused',dir,new AbortController().signal,'standard',async file=>{
   calls.push(file);
   return file==='index.json'?Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:day,
    months:{'2024-10':{bytes:24,sha256:'a'.repeat(64)}},
    distributions:{from:prior,through:cutoff,bytes:blob.length,sha256:createHash('sha256').update(blob).digest('hex')}})):blob;
  },day,()=>({actions:[],issues:[]}));
  try{
   if(cutoff===day)await expect(client.preflight([day],'2024-10-14')).rejects.toThrow(prior);
   await client.preflight([day]);
  }finally{client.close();}
 };
 try{
  await expect(run()).rejects.toThrow(prior);
  expect(calls).toEqual(['index.json']);
  cutoff=day;
  await run();await run();
  expect(calls).toEqual(['index.json','index.json','distributions.json.gz']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('checks even the last trial month before planning and reuses only valid files on retry',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'trial-preflight-'));
  const dates=['2026-11-27','2026-11-30','2026-12-01'];
  const data=Buffer.alloc(24,3);
  const meta={bytes:24,sha256:createHash('sha256').update(data).digest('hex')};
  const index=Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:dates[2],
    months:{'2026-11':meta,'2026-12':meta}}));
  const calls:string[]=[];
  let broken=true;
  const client=()=>windowLibrary(repoRoot,'unused',dir,new AbortController().signal,'standard',async file=>{
    calls.push(file);
    if(file==='index.json')return index;
    return broken&&file==='2026-12.bin'?Buffer.alloc(24,9):data;
  });
  try{
    await expect(client().prepareTrial(dates)).rejects.toThrow('月包未就绪 2026-12');
    expect(calls).toEqual(['index.json','2026-11.bin','2026-12.bin']);
    broken=false;
    await client().prepareTrial(dates);
    expect(calls.slice(3)).toEqual(['2026-12.bin']);
    await client().prepareTrial(dates);
    expect(calls).toHaveLength(4);
    writeFileSync(join(dir,'2026-11.bin'),Buffer.alloc(24));
    await client().prepareTrial(dates);
    expect(calls.slice(4)).toEqual(['2026-11.bin']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('binds notice corrections to the effective session and preserves explicit conflicts',async()=>{
 const {gzipSync}=await import('node:zlib');
 for(const flag of ['0','1','2']){
  const dir=mkdtempSync(join(tmpdir(),'chives-notice-'));
  const dates=['2026-12-08','2026-12-09','2026-12-10'],code='603778.SH';
  const risk=gzipSync(JSON.stringify({schema:'opening-risk-v1',dates,states:{[code]:'0'+flag+'2','600000.SH':'000'}}));
  const data=Buffer.alloc(24);
  const item=(b:Buffer)=>({bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')});
  const index=Buffer.from(JSON.stringify({schema:'opening-impact-v1',through:dates[2],months:{'2026-12':item(data)},openingRisk:item(risk)}));
  const client=windowLibrary(repoRoot,join(dir,'daily.sqlite'),dir,new AbortController().signal,'standard',async f=>f==='index.json'?index:f==='opening-risk.json.gz'?risk:data);
  try{
   await client.preflight(dates);
   expect(client.sessionRisk(dates[0]!)).toMatchObject({sha256:item(risk).sha256,states:{[code]:'0'}});
   expect(client.sessionRisk(dates[2]!)?.sha256).toBe(item(risk).sha256);
   const revised=client.sessionRisk(dates[1]!)!;
   expect(revised.states).toEqual({[code]:flag==='1'?'0':'2','600000.SH':'0'});
   expect(revised.sha256).not.toBe(item(risk).sha256);
   expect(revised).toHaveProperty('parentSha256',item(risk).sha256);
  }finally{client.close();rmSync(dir,{recursive:true,force:true});}
 }
});
