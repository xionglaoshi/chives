import {it,expect,vi} from 'vitest';
import {MarketListing,collectMarket} from '../src/market-listing.js';
import {MarketSync} from '../src/market-sync.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const row=(cursor:number,id=cursor)=>({cursor,uid:'u_'+id,bot:'sample'});
const initial=Array.from({length:205},(_,i)=>row(205-i));
function page(data:typeof initial,before?:number){
  const rest=data.filter(x=>!before||x.cursor<before);
  return {bots:rest.slice(0,100),cursor:data[0]?.cursor??0,next:rest.length>100?rest[99]!.cursor:null};
}
const moved=[row(206,1),...initial.slice(0,-1)];

it('repairs only the changed prefix if a Bot crosses a page boundary',async()=>{
  const fetch=vi.fn(async(before?:number)=>page(before||fetch.mock.calls.length>1?moved:initial,before));
  expect((await collectMarket(fetch)).bots).toEqual(moved);
  expect(fetch).toHaveBeenCalledTimes(4);
});
it('shares one refresh, pins older pages, merges moved Bots and preserves the last complete list',async()=>{
  let rows=initial,down=false;
  const fetch=vi.fn(async(before?:number)=>{
    if(down&&before)throw Error('offline');
    return page(rows,before);
  });
  const save=vi.fn();
  const market=new MarketListing(fetch,save);
  const all=await Promise.all(Array.from({length:30},()=>market.page()));
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(all.every(p=>p.cursor===205)).toBe(true);
  rows=moved;
  const head=await market.page(undefined,undefined,true);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(head.bots[0]).toEqual(row(206,1));
  expect((await market.page(6,205)).bots.at(-1)).toEqual(row(1));
  expect((await market.page(6,206)).bots.at(-1)).toEqual(row(2));
  rows=Array.from({length:400},(_,i)=>row(400-i));down=true;
  expect(await market.page(undefined,undefined,true)).toMatchObject({cursor:206,offline:true});
  expect(save).toHaveBeenCalledTimes(2);
  down=false;
  expect((await market.page()).cursor).toBe(400);
  await expect(market.page(6,123)).rejects.toThrow(/重新读取/);
});
it('rejects malformed chains before committing',async()=>{
  await expect(collectMarket(async()=>({...page(initial),next:200}))).rejects.toThrow();
  await expect(collectMarket(async()=>({...page(initial),bots:[row(205),row(204,205)]}))).rejects.toThrow();
});
it('restores all pages offline after restart and separates hub addresses',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'market-'));
  const open=(port=19121)=>new MarketSync(dir,()=>[],'http://127.0.0.1:'+port);
  let sync=open();
  try{
    vi.stubGlobal('fetch',async(url:string)=>Response.json(page(initial,Number(new URL(url).searchParams.get('before')))));
    await sync.listing.page();await sync.close();
    vi.stubGlobal('fetch',async()=>{throw Error('offline');});
    sync=open();
    expect(await sync.listing.page()).toMatchObject({cursor:205,offline:true});
    expect((await sync.listing.page(6,205)).bots).toHaveLength(5);
    await sync.close();sync=open(19122);
    await expect(sync.listing.page()).rejects.toThrow('offline');
  }finally{vi.unstubAllGlobals();await sync.close();rmSync(dir,{recursive:true,force:true});}
});

it('catches up a cold market during sustained writes, including moves across unread pages',async()=>{
  let rows=Array.from({length:1000},(_,i)=>row(1000-i));
  const fetch=vi.fn(async(before?:number)=>{
    const n=fetch.mock.calls.length;
    const id=n%3===0?1000+n:n%3===1?1:800-n;
    rows=[row(1000+n,id),...rows.filter(r=>r.uid!=='u_'+id)];
    return page(rows,before);
  });
  const save=vi.fn();
  const market=new MarketListing(fetch,save);
  const head=await market.page();
  expect(fetch.mock.calls.length).toBeLessThanOrEqual(12);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]![0].bots).toEqual(rows);
  expect(head.cursor).toBe(rows[0]!.cursor);
  const all=[...head.bots];
  let next=head.next;
  while(next){
    const more=await market.page(next,head.cursor);
    all.push(...more.bots);
    next=more.next;
  }
  expect(all).toEqual(rows);
});

it('never commits an incomplete cold scan if catch-up fails',async()=>{
  let n=0;
  const save=vi.fn();
  const market=new MarketListing(async before=>{
    if(!before&&n)throw Error('connection lost');
    return page(n++?moved:initial,before);
  },save);
  await expect(market.page()).rejects.toThrow('connection lost');
  expect(save).not.toHaveBeenCalled();
});

it('repairs a multi-page burst while a second wave arrives and rejects a rollback',async()=>{
  let rows=Array.from({length:900},(_,i)=>row(900-i)),calls=0;
  let cursor=900;
  const fetch=async(before?:number)=>{
    calls++;
    const count=calls===2?250:1;
    for(let i=0;i<count;i++){
      const id=calls===2?i+1:calls+300;
      rows=[row(++cursor,id),...rows.filter(r=>r.uid!=='u_'+id)];
    }
    return page(rows,before);
  };
  const full=await collectMarket(fetch);
  expect(full.bots).toEqual(rows);
  expect(full.cursor).toBe(cursor);
  expect(calls).toBeLessThan(15);
  await expect(collectMarket(async()=>page(initial),full)).rejects.toThrow(/回退/);
});

it('retains the last complete market when a moving refresh loses its connection',async()=>{
  const save=vi.fn();
  let n=0;
  const market=new MarketListing(async before=>{
    if(!before&&n)throw Error('disconnect');
    return page(n++?moved:initial,before);
  },save,{cursor:2,bots:[row(2),row(1)],cachedAt:'2026-12-01T00:00:00Z'});
  expect(await market.page()).toMatchObject({cursor:2,bots:[row(2),row(1)],offline:true});
  expect(save).not.toHaveBeenCalled();
});
