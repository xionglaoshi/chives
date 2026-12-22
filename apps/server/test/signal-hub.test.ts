import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SignalHub, type SignalDraft } from '../src/events/signals.js';
import { recordStrategyObservation } from '../src/events/observations.js';
import type { WaveDay } from '../src/api/protocol.js';
import { Store } from '../src/store/index.js';

it('resumes independent subscribers and rolls back a bad event batch or handler', () => {
  const dir=mkdtempSync(join(tmpdir(),'chives-signals-'));
  let store=Store.open(dir);
  const now=()=>new Date('2026-12-09T02:00:00Z');
  try {
    let hub=new SignalHub(store.db,now);
    const event=(key:string,overrides:Partial<SignalDraft>={}):SignalDraft=>({
      kind:'market.session',subject:'CN',source:'calendar',key,
      occurredAt:'2026-12-09T01:30:00Z',payload:{session:'am'},...overrides,
    });
    const first=event('open');
    expect(hub.publishMany([first,first])).toBe(1);
    expect(()=>hub.publishMany([event('second'),event('open',{payload:{session:'pm'}})])).toThrow(/冲突/);
    expect(hub.read()).toHaveLength(1);
    expect(()=>hub.publishMany([event('future',{occurredAt:'2026-12-10T00:00:00Z'})])).toThrow(/时点/);
    hub.publishMany([event('old',{expiresAt:'2026-12-09T01:45:00Z'}),event('ready',{kind:'data.ready'})]);
    expect(()=>hub.consume('settings.v1',['market.session'],()=>{
      store.settings.set('session',true);
      throw Error('interrupted');
    })).toThrow('interrupted');
    expect(store.settings.get('session')).toBeUndefined();
    expect(hub.status().cursors).toHaveLength(0);
    const consumed=hub.consume('settings.v1',['market.session'],()=>store.settings.set('session',true));
    expect(consumed).toMatchObject({delivered:1,expired:1});
    store.close();
    store=Store.open(dir);
    hub=new SignalHub(store.db,now);
    hub.publishMany([event('latest')]);
    const next=hub.read({subject:'CN',after:consumed.through});
    expect(next.map(item=>item.key)).toEqual(['ready','latest']);
    expect(hub.consume('settings.v1',['market.session'],item=>expect(item.key).toBe('latest')))
      .toEqual({delivered:1,expired:0,through:next[1]!.sequence});
    expect(hub.consume('data.v1',['data.ready'],item=>expect(item.key).toBe('ready')).delivered).toBe(1);
    expect(()=>hub.consume('settings.v1',['data.ready'],()=>{})).toThrow(/新版本/);
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('records strategy availability and revisions across restart without repeating the same observation',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-strategy-signals-'));
  let store=Store.open(dir);
  let clock=Date.parse('2026-12-09T08:05:00Z');
  const now=()=>new Date(clock),day='2026-12-09',subject='turtle/'+day;
  const board:WaveDay={date:day,version:'turtle-v1',generated:now().toISOString(),
    coverage:{valid:100,expected:100,status:'complete'},stocks:[],picks:['600519.SH']};
  const correction={...board,picks:['600583.SH']};
  let hub=new SignalHub(store.db,now);
  const record=(input:WaveDay|undefined)=>recordStrategyObservation(hub,'turtle',day,input,now());
  try{
    expect(record(undefined)).toBe(1);
    expect(record(undefined)).toBe(0);
    clock+=60_000;
    expect(record(board)).toBe(2);
    const first=hub.read({kinds:['strategy.board'],subject})[0]!;
    expect(first.payload.picks).toEqual(board.picks);
    expect(record({...board,generated:now().toISOString()})).toBe(0);
    clock+=60_000;
    expect(record(undefined)).toBe(1);
    expect(record(board)).toBe(1);
    store.close();store=Store.open(dir);
    hub=new SignalHub(store.db,now);
    expect(record(board)).toBe(0);
    clock+=60_000;
    expect(record(correction)).toBe(3);
    const revised=hub.read({kinds:['data.revised'],subject,source:'strategy-engine'})[0]!;
    expect(revised.payload).toMatchObject({previousRevision:first.payload.revision,previousSequence:first.sequence});
    const ready=hub.read({kinds:['data.ready','data.missing'],subject,source:'strategy-engine',newest:true,limit:1})[0]!;
    expect(ready.kind).toBe('data.ready');
    expect(ready.payload.revision).toBe(revised.payload.revision);
    clock+=60_000;
    // A vendor can restore an earlier result. Its new observation remains visible in sequence.
    expect(record(board)).toBe(3);
    expect(hub.read({kinds:['strategy.board'],subject}).map(item=>item.payload.picks)).toEqual([
      board.picks,correction.picks,board.picks,
    ]);
    expect(recordStrategyObservation(hub,'turtle',day,board,now(),'2026-12-10')).toBe(2);
    expect(hub.read({subject:'turtle/'+day+'/2026-12-10'})).toHaveLength(2);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
