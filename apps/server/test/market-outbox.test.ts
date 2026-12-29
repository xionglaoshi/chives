import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WaveFund} from '../src/strategies/fund.js';
import {MarketSync} from '../src/market-sync.js';
import {packageFixture} from './hub-fixture.js';

it('preserves adjacent commits across restart and isolates bad acknowledgements and capture errors',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-outbox-'));
  const hub='http://127.0.0.1:1';
  const received:Array<{seq:number;bot:string;state:{status:string};package?:unknown}>=[];
  let offline=true,wrong=true,broken=false;
  vi.stubGlobal('fetch',async(url:string,options:{body:string})=>{
    if(offline)throw Error('offline');
    if(url.endsWith('/devices'))return Response.json({registered:true});
    const row=JSON.parse(options.body);
    received.push(row);
    return Response.json({ack:wrong&&row.bot==='wave_fund'?999:row.seq});
  });
  const accounts=['wave_fund','other_fund'].map(id=>new WaveFund('',dir,id,'zhushenglang'));
  const pkg=packageFixture();
  const sources=(only?:string)=>accounts.flatMap((account,index)=>{
    const id=index?'other_fund':'wave_fund';
    if(only&&only!==id)return [];
    return [{account,model:'test',fund:{identity:{id,name:'模拟盘',ownerId:sync.uid},revisions:{active:()=>{
      if(broken&&index)throw Error('bad revision');
      return pkg;
    }}}}];
  });
  const open=():MarketSync=>new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],hub);
  let sync:MarketSync=open();
  try{
    const at=new Date();
    for(const account of accounts)account.change('clone',at);
    sync.capture();
    accounts[0]!.change('pause',at);
    accounts[0]!.change('resume',at);
    expect(sync.status().pending).toBe(4);
    await sync.flush();
    await sync.close();
    sync=open();
    offline=false;
    sync.capture();
    await sync.flush();
    expect(received.map(x=>x.bot)).toEqual(['wave_fund','other_fund']);
    expect(sync.status().pending).toBe(3);
    expect(sync.status().problem).toContain('wave_fund');
    wrong=false;
    broken=true;
    sync.capture();
    await sync.flush();
    expect(sync.status().pending).toBe(0);
    expect(sync.status().problem).toContain('other_fund');
    expect(received.slice(2).map(x=>[x.seq,x.state.status,!!x.package])).toEqual([
      [1,'running',true],[2,'paused',false],[3,'running',false]]);
    broken=false;
    sync.capture();
    expect(sync.status().problem).toBe('');
  }finally{
    await sync.close();
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each([false,true])('rotates ledgers during replay (new bots during first request: %s)',async(late)=>{
  const dir=mkdtempSync(join(tmpdir(),'market-fair-'));
  const hub='http://127.0.0.1:1';
  const pkg=packageFixture();
  let offline=true;
  const received:Array<{bot:string;seq:number;state:{model:string;modelTokens:number;research:{code:string}[];trades:{shares:number}[]}}>=[];
  vi.stubGlobal('fetch',async(url:string,opts:{body:string})=>{
    if(offline)throw Error('offline');
    if(url.endsWith('/devices'))return Response.json({registered:true});
    const row=JSON.parse(opts.body);
    received.push(row);
    if(late&&received.length===1){
      await Promise.resolve();
      queue('fresh_fund',2);
      queue('new_fund',1);
    }
    return Response.json({ack:row.seq});
  });
  const counts=new Map<string,number>();
  const sources=()=>Array.from(counts,([id,n])=>({
    model:'model-'+id,modelTokens:n*10,
    fund:{identity:{id,name:id,ownerId:sync.uid},revisions:{active:()=>pkg}},
    account:{report:()=>({initial:100000,status:'running',curve:[],
      last:{cash:100000-n,equity:100000,positions:[],evidence:[{code:'stock-'+n}]},
      trades:Array.from({length:n},(_,i)=>({shares:(n-i)*100,price:10}))})},
  }));
  const open=():MarketSync=>new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],hub);
  let sync=open();
  function queue(id:string,count:number){
    for(let n=1;n<=count;n++){counts.set(id,n);sync.capture(id);}
  }
  try{
    queue('slow_fund',18);
    if(!late){
      queue('fresh_fund',2);
      queue('new_fund',1);
    }
    await sync.flush();
    expect(sync.status().pending).toBe(late?18:21);
    await sync.close();
    sync=open();
    offline=false;
    await sync.flush();
    expect(received.slice(0,3).map(r=>r.bot)).toEqual([...counts.keys()]);
    expect(received).toHaveLength(21);
    for(const [bot,count] of counts){
      const rows=received.filter(r=>r.bot===bot);
      expect(rows.map(r=>r.seq)).toEqual(Array.from({length:count},(_,i)=>i+1));
      for(const {seq,state} of rows){
        expect(state.model).toBe('model-'+bot);
        expect(state.modelTokens).toBe(seq*10);
        expect(state.research[0]?.code).toBe('stock-'+seq);
        expect(state.trades.map(t=>t.shares)).toEqual(Array.from({length:seq},(_,i)=>(i+1)*100));
      }
    }
    expect(sync.status().pending).toBe(0);
  }finally{
    await sync.close();
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('compresses a long ledger while keeping retry payloads identical after decoding',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-gzip-'));
  const pkg=packageFixture();
  const trades=Array.from({length:12000},(_,i)=>({code:'600519.SH',name:'贵州茅台',shares:i+1,price:1000,
    date:'2025-04-03',side:'买入',cost:1,at:'09:31:00'}));
  const src=()=>[{model:'demo',fund:{identity:{id:'wave_fund',name:'模拟盘',ownerId:sync.uid},
    revisions:{active:()=>pkg}},account:{report:()=>({initial:10000,status:'running',curve:[],trades})}}];
  let sync:MarketSync=new MarketSync(dir,src as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
  const bodies:string[]=[];
  vi.stubGlobal('fetch',async(url:string,opts:{body:Uint8Array;headers:Record<string,string>})=>{
    if(url.endsWith('/devices'))return Response.json({registered:true});
    expect(opts.headers['Content-Encoding']).toBe('gzip');
    expect(opts.body.length).toBeLessThan(1500000);
    bodies.push(gunzipSync(opts.body).toString());
    if(bodies.length===1)throw Error('lost ACK');
    return Response.json({ack:1});
  });
  try{
    sync.capture();
    await sync.flush();
    expect(sync.status().pending).toBe(1);
    const db=new DatabaseSync(join(dir,'secrets','market','outbox.sqlite'),{readOnly:true});
    try{
      const row=db.prepare('SELECT payload FROM pending').get()!;
      expect(row.payload).toBeInstanceOf(Uint8Array);
      const compressed=row.payload as Uint8Array;
      expect(compressed.length).toBeLessThan(Buffer.byteLength(bodies[0]!)/10);
      expect(gunzipSync(compressed).toString()).toEqual(bodies[0]);
    }finally{db.close();}
    await sync.close();
    sync=new MarketSync(dir,src as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
    await sync.flush();
    expect(sync.status().pending).toBe(0);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(Buffer.byteLength(bodies[0]!)).toBeGreaterThan(1500000);
    expect(JSON.parse(bodies[0]!).state.trades).toEqual([...trades].reverse());
  }finally{
    await sync.close();
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['timeout','500','invalid JSON'])('continues other bots after an isolated %s and replays in order',async fault=>{
  const dir=mkdtempSync(join(tmpdir(),'market-isolate-'));
  const pkg=packageFixture();
  const accounts=['alpha','beta','gamma','delta','epsilon','zeta'].map(id=>({id,account:new WaveFund('',dir,id,'zhushenglang')}));
  const seen:string[]=[];
  let failures=new Set(['alpha']),globalLimit=false;
  vi.stubGlobal('fetch',async(url:string,options:{body:string})=>{
    if(url.endsWith('/devices'))return Response.json({registered:true});
    const {bot,seq}=JSON.parse(options.body);
    seen.push(bot+seq);
    if(globalLimit)return new Response(null,{status:429});
    if(failures.has(bot)){
      if(fault==='timeout')throw new Error('private transport details');
      if(fault==='invalid JSON')return new Response('invalid JSON');
      return new Response(null,{status:500});
    }
    return Response.json({ack:seq});
  });
  const sources=(only?:string)=>accounts.filter(x=>!only||x.id===only).map(({account,id})=>({
    account,model:'test',fund:{identity:{id,name:id,ownerId:sync.uid},revisions:{active:()=>pkg}},
  }));
  const open=():MarketSync=>new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
  let sync:MarketSync=open();
  try{
    const at=new Date();
    for(const {account} of accounts)account.change('clone',at);
    sync.capture();
    accounts[0]!.account.change('pause',at);
    await sync.flush();
    expect(seen.splice(0)).toEqual(['alpha1','beta1','gamma1','delta1','epsilon1','zeta1']);
    expect(sync.status().pending).toBe(2);
    expect(sync.status().problem).toContain('alpha');
    expect(sync.status().problem).not.toContain('private transport details');
    await sync.close();
    sync=open();
    failures.clear();
    await sync.flush();
    expect(seen.splice(0)).toEqual(['alpha1','alpha2']);
    expect(sync.status().pending).toBe(0);
    sync.capture();
    failures=new Set(['alpha','beta','gamma','delta','epsilon','zeta']);
    for(const {account} of accounts.slice(1))account.change('pause',at);
    accounts[0]!.account.change('resume',at);
    await sync.flush();
    const first=seen.splice(0);
    expect(first).toHaveLength(2);
    await sync.flush();
    expect(seen).toHaveLength(2);
    await sync.flush();
    expect(seen).toHaveLength(4);
    expect(new Set([...first,...seen.splice(0)])).toEqual(new Set(['alpha3','beta2','gamma2','delta2','epsilon2','zeta2']));
    expect(sync.status().pending).toBe(6);
    globalLimit=true;
    await sync.flush();
    expect(seen.splice(0)).toHaveLength(1);
    expect(sync.status().problem).toContain('429');
    globalLimit=false;
    failures.clear();
    await sync.flush();
    expect(sync.status()).toMatchObject({pending:0,problem:''});
  }finally{
    await sync.close();
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('rechecks an idle publisher after migration but never registers an anonymous reader',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-recheck-'));
  const account=new WaveFund('',dir,'wave_fund','zhushenglang');
  let publish=false,revoked=false;
  const requests:string[]=[];
  vi.stubGlobal('fetch',async(url:string)=>{
    requests.push(new URL(url).pathname);
    if(revoked)return Response.json({error:'unauthorized'},{status:403});
    return Response.json(url.endsWith('/devices')?{registered:true}:{ack:1});
  });
  const pkg=packageFixture();
  const sources=()=>publish?[{account,model:'test',fund:{
    identity:{id:'wave_fund',name:'测试',ownerId:sync.uid},revisions:{active:()=>pkg},
  }}]:[];
  const sync=new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
  try{
    await sync.flush(true);
    expect(requests).toEqual([]);
    account.change('clone',new Date());
    publish=true;
    sync.capture();
    await sync.flush();
    expect(requests.splice(0)).toEqual(['/v1/devices','/v1/events']);
    revoked=true;
    sync.capture();
    await sync.flush();
    expect(requests).toEqual([]);
    await sync.flush(true);
    expect(requests.splice(0)).toEqual(['/v1/devices']);
    expect(sync.status()).toMatchObject({pending:0,problem:expect.stringContaining('旧机')});
    revoked=false;
    await sync.flush(true);
    expect(requests).toEqual(['/v1/devices']);
    expect(sync.status()).toMatchObject({pending:0,problem:''});
  }finally{
    await sync.close();
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('staggers bulky research while another Bot can send its trade immediately',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-bulk-'));
  const hub='http://127.0.0.1:1';
  const sync=new MarketSync(dir,()=>[],hub);
  const db=new DatabaseSync(join(dir,'secrets','market','outbox.sqlite'));
  const seen:string[]=[];
  const stamped:number[]=[];
  vi.stubGlobal('fetch',async(url:string,options:{body:string|Uint8Array})=>{
    if(url.endsWith('/devices'))return Response.json({registered:true});
    const item=JSON.parse(typeof options.body==='string'?options.body:gunzipSync(options.body).toString('utf8'));
    seen.push(item.bot);
    stamped.push(performance.now());
    return Response.json({ack:item.seq});
  });
  try{
    const put=db.prepare('INSERT INTO pending VALUES(?,?,?)');
    put.run('bulky_fund',1,JSON.stringify({uid:sync.uid,bot:'bulky_fund',seq:1,state:{
      research:Array.from({length:2000},(_,i)=>({code:'s'+i,name:'研究样本'.repeat(6)})),trades:[]
    }}));
    put.run('trade_fund',1,JSON.stringify({uid:sync.uid,bot:'trade_fund',seq:1,state:{
      research:[],trades:[{code:'s1',name:'样本',price:10,shares:100,side:'买入',date:'2026-12-24',at:'10:00',cost:0}]
    }}));
    const started=performance.now();
    await sync.flush();
    expect(seen).toEqual(['trade_fund']);
    expect(sync.status().pending).toBe(1);
    await vi.waitFor(()=>{
      expect(seen).toEqual(['trade_fund','bulky_fund']);
      expect(sync.status().pending).toBe(0);
    },{timeout:10_000,interval:25});
    expect(stamped[1]!-started).toBeGreaterThanOrEqual(950);
    expect(stamped[1]!-started).toBeLessThan(9000);
  }finally{
    db.close();
    await sync.close();
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
},12_000);

it('sends daily and manual full packages once, shares concurrent clicks and keeps unacknowledged uploads pending',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-archive-'));
  const events:{seq:number;package?:unknown}[]=[];
  let offline=false;
  vi.stubGlobal('fetch',async(url:string,options:{body:string})=>{
    if(offline)throw Error('offline');
    if(url.endsWith('/devices'))return Response.json({registered:true});
    const row=JSON.parse(options.body);
    events.push(row);
    return Response.json({ack:row.seq});
  });
  const pkg=packageFixture(),id='wave_fund',account=new WaveFund('',dir,id,'zhushenglang');
  const sources=()=>[{account,model:'test',fund:{identity:{id,name:'测试',ownerId:sync.uid},revisions:{active:()=>pkg}}}];
  const open=():MarketSync=>new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
  let sync=open();
  try{
    account.change('clone',new Date());
    sync.sync();await sync.flush(true);
    await sync.close();
    sync=open();sync.sync();await sync.flush(true);
    expect(events).toHaveLength(1);
    const a=sync.upload(id),b=sync.upload(id);
    expect(a).toBe(b);
    expect(await a).toMatchObject({ack:2,requested:2});
    expect(events.map(e=>!!e.package)).toEqual([true,true]);
    offline=true;
    expect(await sync.upload(id)).toMatchObject({ack:2,requested:3});
    offline=false;
    await sync.flush(true);
    expect(sync.archiveStatus(id)).toMatchObject({ack:3,requested:3});
    expect(events[2]?.package).toBeTruthy();
    sync.sync();await sync.flush(true);
    expect(events).toHaveLength(3);
  }finally{
    await sync.close();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});
  }
});
