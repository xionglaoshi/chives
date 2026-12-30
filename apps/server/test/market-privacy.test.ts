import {expect,it} from 'vitest';
import {gzipSync} from 'node:zlib';
import {packageFixture} from './hub-fixture.js';
import {checkPublicRules} from '../src/market-sync.js';

it('rejects personal paths and credential assignments in nested strategy fields',()=>{
  for(const guide of ["D:\\研究\\私人.csv", "\\\\network\\users\\table.csv", "/home/交易员/secret", "/Users/交易员/secret", "~/Documents/notes", "file:///tmp/draft.txt", "%USERPROFILE%\\投资\\选股.xlsx", "access_token = test-only", "api-key: example-only", "Bearer\nabcdefghijklmno"])
    expect(()=>checkPublicRules({strategy:{notes:[{guide}]}})).toThrow(/私人路径/);
  for(const key of ["apiKey", "access_token", "refreshToken", "client_secret", "privateKey", "x-api-key", "password", "credentials"])
    expect(()=>checkPublicRules({strategy:{[key]:'example-only'}})).toThrow(/私人路径/);
  expect(()=>checkPublicRules({guide:'https://example.org/guide 价格/收益，市盈率 10:1。',modelTokens:123})).not.toThrow();
});

import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {vi} from 'vitest';
import {MarketSync} from '../src/market-sync.js';

it('quarantines an old unsafe revision before transport without stalling a different Bot',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-private-'));
  const sync=new MarketSync(dir,()=>[],'http://127.0.0.1:1');
  const posted:string[]=[];
  vi.stubGlobal('fetch',async(url:string,init:{body:string})=>{
    if(url.endsWith('/devices'))return Response.json({registered:true});
    posted.push(init.body);
    return Response.json({ack:1});
  });
  try{
    const db=new DatabaseSync(join(dir,'secrets','market','outbox.sqlite'));
    try{
      const insert=db.prepare('INSERT INTO pending(bot,seq,payload) VALUES(?,?,?)');
      insert.run('private_bot',1,JSON.stringify({package:{guide:'D:\\研究\\草稿.txt'}}));
      insert.run('private_bot',2,'{"bot":"later"}');
      for(const [i,extra] of [
        {state:{research:[{code:'600519.SH',name:'token=fixture'}]}},
        {state:{positions:[{name:'/Users/test/confidential'}]}},
        {state:{modelUsage:[{model:'demo',conversation:'personal'}]}},
        {state:{curve:[{date:'2026-01-01',equity:1,personalHoldings:[]}]}},
        {state:{trades:[{code:'600519.SH',memo:'personal'}]}},
        {state:{name:'demo',holdings:[]}},
        {state:{model:'apiKey=fixture'}},
        {state:{cash:{memo:'private'}}},
        {personal:'private'},
      ].entries())insert.run('blocked_'+i,1,JSON.stringify(extra));
      insert.run('other',1,gzipSync('{"bot":"token=fixture","bot":"other"}'));
    }finally{db.close();}
    await sync.flush();
    expect(posted).toEqual(['{"bot":"other"}']);
    expect(sync.status().pending).toBe(11);
    expect(sync.status().problem).toContain('隐私检查');
  }finally{
    await sync.close();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});
  }
});

it('projects model usage and equity history and rejects sensitive research before queueing',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-projection-'));
  const received:string[]=[];
  vi.stubGlobal('fetch',async(url:string,opts:{body:string})=>{
    if(url.endsWith('/devices'))return Response.json({registered:true});
    received.push(opts.body);
    return Response.json({ack:1});
  });
  const pkg=packageFixture();
  const sources=()=>['public_bot','unsafe_bot'].map(id=>({
    model:'demo',modelTokens:42,
    modelUsage:[{model:'demo',calls:1,measured:1,tokens:42,prompt:'private-marker'}],
    fund:{identity:{id,name:id,ownerId:sync.uid},revisions:{active:()=>pkg}},
    account:{report:()=>({initial:1000,status:'running',trades:[],
      curve:[{date:'2026-01-05',equity:1000,personalHoldings:'private-marker'}],
      last:{cash:1000,equity:1000,positions:[],evidence:[{code:'600519.SH',
        name:id==='unsafe_bot'?'password=private-marker':'贵州茅台',notes:'private-marker'}]}})},
  }));
  const sync:MarketSync=new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
  try{
    sync.capture();
    await sync.flush();
    expect(received).toHaveLength(1);
    expect(received[0]).not.toContain('private-marker');
    expect(JSON.parse(received[0]!)).toMatchObject({bot:'public_bot',state:{
      modelUsage:[{model:'demo',calls:1,measured:1,tokens:42}],
      curve:[{date:'2026-01-05',equity:1000}],research:[{code:'600519.SH',name:'贵州茅台'}]}});
    expect(sync.status().pending).toBe(0);
    expect(sync.status().problem).toContain('unsafe_bot');
  }finally{
    await sync.close();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});
  }
});

it('publishes the actual workbench lists, separates live exposure and excludes receivables from stock value',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-workbench-'));
  const sent:string[]=[];
  vi.stubGlobal('fetch',async(url:string,opts:{body:string})=>{
    if(url.endsWith('/devices'))return Response.json({registered:true});
    sent.push(opts.body);
    return Response.json({ack:1});
  });
  const date='2026-01-06',generated=date+'T02:00:00.000Z';
  const positions=[{code:'600001.SH',name:'样本',shares:10,cost:50,close:10}];
  const account={currentResearch:{stocks:[{code:'000001.SZ',name:'旧观察'}]},report:()=>({
    initial:1000,status:'running',liveAsOf:generated,trades:[],curve:[{date:'2026-01-05',equity:1000}],
    last:{date,generated,cash:890,equity:1000,positions,pending:[]}})};
  const revisions={active:()=>packageFixture(),history:()=>[]};
  const sources=()=>[{model:'demo',account,fund:{identity:{id:'demo',name:'样例',ownerId:sync.uid},revisions},
    prepare:async()=>({codes:[],read:()=>[]}),workbench:()=>({
      overview:{daily:0,ytd:0,last:{positions,gaps:[],receivable:10},
        series:[['2026-01-05',1000,100,0,0,0],[date,1000,null,10,1,1]]},
      lists:{research:[],plans:[]}})}];
  const sync:MarketSync=new MarketSync(dir,sources as unknown as ConstructorParameters<typeof MarketSync>[1],'http://127.0.0.1:1');
  try{
    await sync.capture();
    await sync.flush();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).state).toMatchObject({metrics:{marketValue:100},research:[],plans:[],
      curve:[{date:'2026-01-05',equity:1000,weight:0,count:0}],valuation:{phase:'live',day:date,weight:10,count:1}});
  }finally{
    await sync.close();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});
  }
});
