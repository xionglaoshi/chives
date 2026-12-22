import {it,expect,vi,afterEach} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MarketSync,MissingMarketRecord} from '../src/market-sync.js';

const uid='u_'+'1'.repeat(32),bot='demo',path='/v1/bots/'+uid+'/'+bot;
const version=path+'/'+'a'.repeat(64);
const empty={positions:[],research:[],trades:[],version:'A'};
const detail={summary:{uid,bot,seq:7,cursor:7,version:'A',fills:0,holdings:0,researching:0},state:empty,versions:[],package:{guide:'A'}};
const data:Record<string,unknown>={[path]:detail,[version]:detail,
  [path+'/history']:{cursor:7,items:[{seq:7}]},'/v1/rankings':{cursor:7,bots:[],dates:[]}};
const dirs:string[]=[];
let sync:MarketSync;
function open(dir=mkdtempSync(join(tmpdir(),'market-cache-')),port=18001){
  if(!dirs.includes(dir))dirs.push(dir);
  sync=new MarketSync(dir,()=>[],'http://127.0.0.1:'+port);
  return dir;
}
afterEach(async()=>{
  await sync.close();
  vi.unstubAllGlobals();
  for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});
});
const live=(url:string)=>Promise.resolve(Response.json(data[new URL(url).pathname]));
it('never replays another hub’s detail, version, history or ranking cache',async()=>{
  const dir=open();
  vi.stubGlobal('fetch',live);
  const paths=Object.keys(data);
  for(const p of paths)expect(await sync.read(p)).toMatchObject(data[p] as object);
  await sync.close();
  open(dir,18002);
  vi.stubGlobal('fetch',async()=>{throw Error('down');});
  for(const p of paths)await expect(sync.read(p)).rejects.toThrow();
  await sync.close();
  open(dir);
  for(const p of paths)expect(await sync.read(p,true)).toMatchObject({offline:true,...data[p] as object});
});
it('does not replace a good snapshot with a stale or unrelated response',async()=>{
  open();
  vi.stubGlobal('fetch',live);
  const good=await sync.read(path) as {cachedAt:string};
  for(const summary of [{uid,bot,seq:5},{uid,bot:'other',seq:9}]){
    vi.stubGlobal('fetch',async()=>Response.json({...detail,summary}));
    expect(await sync.read(path,true)).toEqual({...good,offline:true});
  }
  vi.stubGlobal('fetch',async()=>new Response('',{status:503}));
  expect(await sync.read(path)).toEqual({...good,offline:true});
  vi.stubGlobal('fetch',live);
  expect(await sync.read(path)).not.toHaveProperty('offline');
});
it('forgets removed details and related pages instead of restoring them offline',async()=>{
  open();vi.stubGlobal('fetch',live);
  for(const p of Object.keys(data))await sync.read(p);
  vi.stubGlobal('fetch',async()=>new Response('',{status:404}));
  await expect(sync.read(path,true)).rejects.toBeInstanceOf(MissingMarketRecord);
  vi.stubGlobal('fetch',async()=>{throw Error('offline');});
  for(const p of [path,version,path+'/history'])await expect(sync.read(p,true)).rejects.toThrow();
  expect(await sync.read('/v1/rankings',true)).toMatchObject({offline:true});
});

it('keeps pending writes on the original endpoint while anonymous reads still work',async()=>{
  const dir=open();
  await sync.close();
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(join(dir,'secrets/market/outbox.sqlite'));
  db.prepare('INSERT INTO pending VALUES(?,?,?)').run('demo',1,'{}');
  db.close();
  const send=vi.fn(async(url:string,options:RequestInit)=>{
    if(options.method==='POST')return Response.json(url.endsWith('/devices')?{registered:true}:{ack:1});
    return live(url);
  });
  vi.stubGlobal('fetch',send);
  open(dir,18002);
  await sync.flush();
  expect(send).not.toHaveBeenCalled();
  expect(sync.status().pending).toBe(1);
  expect(sync.status().problem).toContain('暂停上传');
  await sync.read(path);
  expect(send.mock.calls[0]![1].headers).not.toHaveProperty('Authorization');
  await sync.close();open(dir);
  await sync.flush();
  expect(sync.status().pending).toBe(0);
  expect(send.mock.calls.slice(1).every(([url])=>url.startsWith('http://127.0.0.1:18001/'))).toBe(true);
});

it('revalidates only current detail and rejects a mismatched identity or cursor',async()=>{
  open();
  const current={...detail,summary:{...detail.summary,cursor:87}};
  vi.stubGlobal('fetch',async()=>Response.json(current));
  await sync.read(path);
  const send=vi.fn(async(url:string)=>Response.json(url.endsWith('?known=87')?{unchanged:87,uid,bot}:current));
  vi.stubGlobal('fetch',send);
  expect(await sync.read(path,true)).toMatchObject(current);
  expect(send.mock.calls[0]![0]).toContain('?known=87');
  await sync.read(version,true);
  await sync.read(version,true);
  expect(send.mock.calls[2]![0]).toMatch(/a{64}$/);
  for(const invalid of [{unchanged:88,uid,bot},{unchanged:87,uid,bot:'other'}]){
    vi.stubGlobal('fetch',async()=>Response.json(invalid));
    expect(await sync.read(path,true)).toMatchObject({...current,offline:true});
  }
});

it('validates append receipts and persists a complete offline snapshot across restart',async()=>{
  const dir=open();
  const first={...detail,summary:{...detail.summary,cursor:87,version:'A',fills:1},state:{...empty,trades:[1],version:'A'}};
  vi.stubGlobal('fetch',async()=>Response.json(first));
  await sync.read(path);
  const delta={appendTo:87,summary:{...first.summary,seq:8,cursor:90,fills:2},versions:[],state:{...empty,trades:[2],version:'A'}};
  for(const invalid of [{...delta,appendTo:80},{...delta,state:{trades:[],version:'A'}},
    {...delta,summary:{...delta.summary,version:'B'},state:{trades:[2],version:'B'}}]){
    vi.stubGlobal('fetch',async()=>Response.json(invalid));
    expect(await sync.read(path,true)).toMatchObject({...first,offline:true});
  }
  vi.stubGlobal('fetch',async()=>Response.json(delta));
  const full=await sync.read(path,true);
  expect(full).toMatchObject({state:{trades:[1,2]},package:first.package});
  expect(full).not.toHaveProperty('appendTo');
  await sync.close();
  open(dir);
  vi.stubGlobal('fetch',async()=>{throw Error('offline');});
  expect(await sync.read(path,true)).toMatchObject({offline:true,state:{trades:[1,2]},package:first.package});
});

it('recovers broken public snapshots without touching pending uploads or relying on a stale cursor',async()=>{
  const dir=open();
  const owner=sync.uid;
  await sync.close();
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(join(dir,'secrets/market/outbox.sqlite'));
  const endpoint='http://127.0.0.1:18001';
  const listing={cursor:7,bots:[{uid,bot,cursor:7}],next:null};
  const stamp=new Date().toISOString();
  db.prepare('INSERT INTO pending VALUES(?,?,?)').run('demo',1,'{}');
  try{
    for(const raw of ['{',JSON.stringify({cursor:7,bots:[],cachedAt:stamp}),JSON.stringify({...listing,bots:[null],cachedAt:stamp})]){
      db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run('listing:'+endpoint,raw,stamp);
      const put=db.prepare('INSERT OR REPLACE INTO public_cache VALUES(?,?,?,?,1)');
      put.run(endpoint,path,raw,stamp);
      put.run(endpoint,'/v1/rankings','null',stamp);
      put.run(endpoint,path+'/history','{"cursor":88}',stamp);
      open(dir);
      vi.stubGlobal('fetch',async()=>{throw Error('down');});
      await expect(sync.listing.page()).rejects.toThrow();
      for(const key of [path,path+'/history','/v1/rankings'])await expect(sync.read(key)).rejects.toThrow('官方市场');
      const send=vi.fn(async(url:string)=>url.endsWith('/v1/bots')?Response.json(listing):live(url));
      vi.stubGlobal('fetch',send);
      expect(await sync.listing.page()).toMatchObject(listing);
      for(const key of [path,path+'/history','/v1/rankings'])expect(await sync.read(key)).toMatchObject(data[key] as object);
      expect(send.mock.calls.every(([url])=>!url.includes('?known'))).toBe(true);
      expect(sync.uid).toBe(owner);
      expect(sync.status().pending).toBe(1);
      await sync.close();
    }
    open(dir);
    vi.stubGlobal('fetch',async()=>{throw Error('down');});
    expect(await sync.listing.page()).toMatchObject({...listing,offline:true});
    expect(await sync.read(path,true)).toMatchObject({...detail,offline:true});
    expect(db.prepare('SELECT payload FROM pending').get()?.payload).toBe('{}');
  }finally{db.close();}
});

it('retains complete trades when a full response loses fills or mixes strategy versions',async()=>{
  open();
  const good={...detail,summary:{...detail.summary,cursor:87,version:'A',fills:1},state:{...empty,trades:[1],version:'A'}};
  vi.stubGlobal('fetch',async()=>Response.json(good));
  await sync.read(path);
  for(const state of [empty,{...good.state,version:'B'},{...good.state,positions:[{}]},{...good.state,research:[{}]}]){
    vi.stubGlobal('fetch',async()=>Response.json({...good,state}));
    expect(await sync.read(path,true)).toMatchObject({...good,offline:true});
  }
});

it('pins every holdings page to the same report through an outage and a new publication',async()=>{
  open();
  let seq=7;
  const positions=Array.from({length:51},(_,i)=>({code:'TEST'+i,shares:10}));
  vi.stubGlobal('fetch',async()=>Response.json({...detail,
    summary:{...detail.summary,seq,cursor:seq,holdings:positions.length},
    state:{...empty,positions,valuation:{phase:'live',day:'2026-12-18',generated:'2026-12-18T02:00:00.000Z'}}}));
  const initial=await sync.positionPage(path,null,null);
  expect(initial.positionPage.next).toBe(50);
  const fetchLive=globalThis.fetch;
  vi.stubGlobal('fetch',async()=>{throw Error('offline');});
  await sync.read(path,true);
  expect(await sync.positionPage(path,'50','7')).toMatchObject({offline:true,state:{positions:[positions[50]]}});
  vi.stubGlobal('fetch',fetchLive);
  seq++;
  positions.reverse();
  await sync.read(path,true);
  await expect(sync.positionPage(path,'50','7')).rejects.toThrow(/重新读取/);
  expect((await sync.positionPage(path,null,null)).state.positions[0]).toEqual(positions[0]);
  expect((await sync.positionPage(path,'50','8')).state.positions).toEqual([positions[50]]);
});

it('keeps the latest verified time through an unchanged refresh and offline restart',async()=>{
  const dir=open();
  const page={cursor:7,bots:[{uid,bot,cursor:7}],next:null};
  vi.stubGlobal('fetch',async()=>Response.json(page));
  const original=await sync.listing.page();
  await new Promise(resolve=>setTimeout(resolve,15));
  const checked=await sync.listing.page(undefined,undefined,true);
  expect(checked.cachedAt).not.toEqual(original.cachedAt);
  await sync.close();
  open(dir);
  vi.stubGlobal('fetch',async()=>{throw Error('down');});
  expect(await sync.listing.page()).toMatchObject({...page,cachedAt:checked.cachedAt,offline:true});
});

it('does not certify a malformed first page with a matching cursor',async()=>{
  open();
  const page={cursor:7,bots:[{uid,bot,cursor:7}],next:null};
  vi.stubGlobal('fetch',async()=>Response.json(page));
  const good=await sync.listing.page();
  vi.stubGlobal('fetch',async()=>Response.json({...page,bots:[]}));
  expect(await sync.listing.page(undefined,undefined,true)).toMatchObject({...good,offline:true});
});

it('rebuilds a truncated legacy tail, then detects a missing middle row even with the same head',async()=>{
  const dir=open(),owner=sync.uid;
  await sync.close();
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(join(dir,'secrets/market/outbox.sqlite'));
  const bots=Array.from({length:205},(_,i)=>({uid,bot:'b'+i,cursor:205-i}));
  const key='listing:http://127.0.0.1:18001';
  const cachedAt=new Date().toISOString();
  db.prepare('INSERT INTO pending VALUES(?,?,?)').run('demo',1,'{}');
  db.prepare('INSERT INTO cache VALUES(?,?,?)').run(key,JSON.stringify({bots:bots.slice(0,150),cursor:205,cachedAt}),cachedAt);
  const serve=vi.fn(async(url:string)=>{
    const before=Number(new URL(url).searchParams.get('before')??206);
    const rows=bots.filter(row=>row.cursor<before);
    return Response.json({cursor:205,bots:rows.slice(0,100),next:rows.length>100?rows[99]!.cursor:null});
  });
  try{
    open(dir);
    vi.stubGlobal('fetch',async()=>{throw Error('offline');});
    expect((await sync.listing.page(106)).bots).toHaveLength(50);
    vi.stubGlobal('fetch',serve);
    await sync.listing.page();
    expect((await sync.listing.page(6,205)).bots).toEqual(bots.slice(-5));
    expect(serve).toHaveBeenCalledTimes(3);
    await sync.close();
    const item=JSON.parse(String(db.prepare('SELECT payload FROM cache WHERE path=?').get(key)?.payload));
    item.bots.splice(123,1);
    db.prepare('UPDATE cache SET payload=? WHERE path=?').run(JSON.stringify(item),key);
    open(dir);
    vi.stubGlobal('fetch',async()=>{throw Error('offline');});
    await expect(sync.listing.page()).rejects.toThrow('offline');
    vi.stubGlobal('fetch',serve);
    await sync.listing.page();
    expect((await sync.listing.page(106,205)).bots).toEqual(bots.slice(100,200));
    expect(sync.uid).toBe(owner);
    expect(sync.status().pending).toBe(1);
    expect(db.prepare('SELECT payload FROM pending').get()?.payload).toBe('{}');
  }finally{db.close();}
});
