import {expect,it,vi} from 'vitest';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {creationPolicy} from '../src/bots/creation-policy.js';
import {CreationInputs,scanIdentity} from '../src/strategies/creation-inputs.js';
import {SignalStudy} from '../src/strategies/creation-audit.js';
import {grade} from '../src/bots/studio-results.js';
import {prefixCheck,segmentEvidence} from '../src/bots/creation-research.js';
import {packageFixture} from './hub-fixture.js';
import type {WaveDay} from '../src/api/protocol.js';

it('rejects missing or duplicate policy sections and fingerprints even edits outside the model summary',()=>{
 const dir=mkdtempSync(join(tmpdir(),'policies-'));
 try{
   mkdirSync(join(dir,'docs'));
   const text='<!-- creation-policy:start -->规范<!-- creation-policy:end -->';
   const paths=creationPolicy().sources.map(x=>join(dir,'docs',x.name));
   expect(()=>creationPolicy(dir)).toThrow();
   for(const path of paths)writeFileSync(path,text);
   const old=creationPolicy(dir);
   writeFileSync(paths[0]!,text+'正文改动');
   expect(creationPolicy(dir).digest).not.toBe(old.digest);
   writeFileSync(paths[0]!,text+text);
   expect(()=>creationPolicy(dir)).toThrow('唯一');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('coalesces identical scans but not risk inputs, cutoff times or signal changes, and never shares mutable stock rows',async()=>{
 const cache=new CreationInputs(),spec=packageFixture().strategy;
 const date='2026-12-25',at=new Date(date+'T16:00:00+08:00');
 const read=vi.fn(async()=>({date,coverage:{status:'complete',expected:1,valid:1},stocks:[{code:'A'}]} as WaveDay));
 try{
   const key=scanIdentity(spec);
   expect(scanIdentity({...spec,execution:{maxRank:3} as any})).toBe(key);
   expect(scanIdentity({...spec,mechanical:{...spec.mechanical!,buy:[{left:'close',op:'gt',right:15}]}})).not.toBe(key);
   const get=()=>cache.board(key,date,at,'risk',read);
   const [a,b]=await Promise.all([get(),get()]);
   a.stocks.pop();expect(b.stocks.length).toBe(1);expect((await get()).stocks.length).toBe(1);
   expect(read).toHaveBeenCalledTimes(1);
   await cache.board(key,date,at,'other',read);
   await cache.board(key,date,new Date(+at+1000),'risk',read);
   expect(cache.scans).toBe(3);expect(cache.hits).toBe(2);
 }finally{cache.close();}
});

it('separates research cohorts, omits unavailable prices, and stresses fragile alternatives',()=>{
 const study=new SignalStudy();
 const board=(adjusted:number,events:string[])=>({stocks:[{code:'A',events,evidence:{adjusted}}]}) as WaveDay;
 study.observe(0,board(10,['可买入']));study.observe(5,board(12,[]));study.observe(20,undefined);
 expect(study.results()[0]?.meanPct).toBeCloseTo(20);
 expect(study.results()[1]).toMatchObject({signals:1,priced:0,meanPct:null});
 const daily=Array.from({length:61},(_,i)=>({date:new Date(Date.UTC(2026,1,i+1)).toISOString().slice(0,10),equity:1e6+i*1000}));
 const t={daily,from:daily[0]!.date,through:daily.at(-1)!.date,equity:1060000,drawdown:.1,days:61,expected:61,allowed:true} as any;
 const g={ranking:'balanced',drawdown:15,returnPct:0} as any;
 expect(grade(t,g,5).score).toBeGreaterThan(grade({...t,stress:{segments:[10,-4,0],withoutBestPct:-5,extraCostPct:1}},g,5).score);
 expect(segmentEvidence(t,new Map([0,20,40,60].map((i,j)=>[daily[i]!.date,[100,108,92,92][j]!])))).toMatchObject({up:1,down:1,flat:1});
 const second={...t,daily:daily.map((d,i)=>i===40?{...d,equity:999000}:d),equity:2e6};
 expect(prefixCheck([{key:'first',trial:t},{key:'second',trial:second}] as any,g)?.key).toBe('first');
});
