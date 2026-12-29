import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect,it,vi } from 'vitest';
import { fundCatalog } from '../src/strategies/catalog.js';
import { FundOperations } from '../src/strategies/fund-operations.js';

it.each([10,20])('makes %s due opening accounts runnable before unrelated valuations',async count=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-opening-accounts-'));
  const root=resolve(import.meta.dirname,'../../..'), catalog=fundCatalog(root);
  const operations=new FundOperations(catalog,root,directory);
  const due=catalog.slice(0,count);
  expect(due).toHaveLength(count);
  const closed='2026-12-09',day='2026-12-10',now=()=>new Date(day+'T09:30:01+08:00');
  const started:string[]=[];
  let complete!:()=>void;
  const quoteBatch=new Promise<void>(resolve=>{complete=resolve;});
  try{
    for(const [index,strategy] of catalog.entries()){
      const fund=operations.accounts.get(strategy.botId)!;
      if(index<count||index!==catalog.length-1)fund.change('clone',new Date(closed+'T10:00:00+08:00'));
      vi.spyOn(fund,'hasOpeningOrders').mockImplementation((prior,session)=>{
        expect([prior,session]).toEqual([closed,day]);
        return due.includes(strategy);
      });
      vi.spyOn(fund,'tick').mockImplementation(async()=>{
        started.push(strategy.botId);
        await quoteBatch;
      });
    }
    const finished=vi.fn(),failed=vi.fn();
    const run=operations.run({now,calendar:[closed,day],daily:'',
      board:async()=>undefined,quotes:async()=>[],plan:async()=>[],enabled:()=>true,review:async()=>({}),finished,failed});
    expect(started).toEqual(due.map(strategy=>strategy.botId));
    complete();
    await run;
    expect(finished).toHaveBeenCalledTimes(count);
    expect(failed).not.toHaveBeenCalled();
  }finally{rmSync(directory,{recursive:true,force:true});}
});

it('reports an account failure independently of other accounts and clears it on recovery',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-operations-health-'));
  const root=resolve(import.meta.dirname,'../../..');
  const catalog=fundCatalog(root);
  const first=catalog[0]!,second=catalog[1]!;
  const operations=new FundOperations([first,second],root,directory);
  let at=new Date('2026-12-10T07:00:00+08:00');
  const failed=vi.fn();
  const finished=vi.fn((strategy:typeof first)=>{
    if(strategy.botId===first.botId&&at.getMinutes()===0)throw Error('经营记忆暂不可写');
  });
  const input={now:()=>at,calendar:[],daily:'',board:async()=>undefined,quotes:async()=>[],plan:async()=>[],
    enabled:()=>true,review:async()=>({}),finished,failed};
  try {
    for(const spec of [first,second])operations.accounts.get(spec.botId)!.change('clone',at);
    expect(operations.lastCheck(first.botId)).toBeNull();
    await operations.run(input);
    expect(operations.lastCheck(first.botId)).toEqual({outcome:'failed',at:at.toISOString()});
    expect(operations.lastCheck(second.botId)).toEqual({outcome:'checked',at:at.toISOString()});
    expect(failed).toHaveBeenCalledExactlyOnceWith(first,expect.any(Error));
    at=new Date('2026-12-10T07:01:00+08:00');
    await operations.run(input);
    expect(operations.lastCheck(first.botId)).toEqual({outcome:'checked',at:at.toISOString()});
    operations.clearCheck(first.botId);
    expect(operations.lastCheck(first.botId)).toBeNull();
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

it('opens only instance-owned ledgers and resolves current revisions without a template',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-owned-'));
  try{
    const root=resolve(import.meta.dirname,'../../..');
    const strategy={...fundCatalog(root)[0]!,botId:'own_fund',id:'own_fund'};
    const manager={identity:{id:strategy.botId,instanceId:'one',accountId:'account-one'},
      paths:{fund:join(dir,'own')},strategy};
    const instances=new Map([[strategy.botId,manager]]);
    const fallback=vi.fn();
    const service=FundOperations.fromInstances(instances,[],root,dir,fallback);
    expect([...service.accounts.keys()]).toEqual(['own_fund']);
    expect(fallback).not.toHaveBeenCalled();
    instances.set('own_fund',{...manager,strategy:{...strategy,rules:'更新后的规则'}});
    expect(service.currentRules()[0]?.rules).toBe('更新后的规则');
    instances.set('other_fund',{...manager,identity:{...manager.identity,id:'other_fund'},
      strategy:{...strategy,botId:'other_fund',id:'other_fund'}});
    expect(()=>FundOperations.fromInstances(instances,[],root,dir,fallback)).toThrow('冲突');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
