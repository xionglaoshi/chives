import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/store/index.js';
import {ReasoningJournal} from '../src/reasoning/journal.js';
it('resumes interrupted research without future evidence, stale writes or duplicate publication',()=>{
 const dir=mkdtempSync(join(tmpdir(),'reasoning-'));
 let s=Store.open(dir);
 try{
  let j=new ReasoningJournal(s.db);
  const now=new Date('2026-12-01T08:00Z'),later=new Date(+now+2000);
  const a={owner:'hqr' as const,question:'量化复核',hypothesis:'成本影响表现',collaborators:[],resume:'新日线'};
  const f={source:'daily',subject:'指数',occurred:now.toISOString(),visible:now.toISOString(),text:'日线已发布'};
  expect(()=>j.discover(a,[{...f,visible:later.toISOString()}],now)).toThrow();
  const id=j.discover(a,[f],now);expect(j.discover(a,[f,f],now)).toBe(id);
  const first=j.claim('hqr',now,1000)!;s.close();s=Store.open(dir);j=new ReasoningJournal(s.db);
  expect(j.claim('hqr',now)).toBeUndefined();
  const job=j.claim('hqr',later)!;expect(job.facts).toEqual([f]);
  expect(j.move(id,'researching','ready',later,{},first.token)).toBe(false);
  j.receipt(job,later,'tool',{tool:'daily'});
  expect(j.move(id,'researching','ready',later,{},job.token)).toBe(true);
  expect(j.move(id,'ready','submitted',later,'msg')).toBe(true);
  expect(j.move(id,'ready','submitted',later,'msg')).toBe(false);
  expect(j.move(id,'submitted','declined',later,'用户拒绝')).toBe(true);
  expect(j.claim('hqr',later)).toBeUndefined();
 }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

import {Researcher} from '../src/reasoning/research.js';
import type {ResearchTools} from '../src/reasoning/tools.js';
it('preserves valid reports when one generated title exceeds the limit',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'report-validation-')),store=Store.open(dir);
 try{
  const journal=new ReasoningJournal(store.db),now=new Date('2026-11-24T00:00:00Z');
  const fact={source:'test',subject:'daily',occurred:now.toISOString(),visible:now.toISOString(),text:'测试数据'};
  const tools={snapshot:()=>({day:'2026-11-23',stocks:[{code:'000001.SZ',name:'样本'}],fact}),
   enabled:()=>false,available:()=>['daily_window'],run:(_:unknown,query:unknown)=>({query,result:{close:10}})} as unknown as ResearchTools;
  const requests=['核对昨日波动','核对成交变化'].map(question=>({tool:'daily_window',code:'000001.SZ',sessions:5,question,hypothesis:'观察变化是否持续'}));
  const reports=['长'.repeat(61),'核对成交变化'].map((title,i)=>({id:String(i+1),title,decision:'核对历史数据',body:'已取得日线回执，建议用连续交易日对照成交变化，并提交核对清单和判断依据。'}));
  let n=0;
  const r=new Researcher(journal,tools,async()=>n++?{reports}:{requests},dir,undefined,()=> '测试岗位');
  const rows=await r.batch('cio',now,[]);
  expect(rows.map(row=>row.title)).toEqual(['核对成交变化']);
  expect(store.db.prepare("select count(*) n from reasoning_events where kind='model' and json_extract(data,'$.step')='invalid-report'").get()?.n).toBe(1);
 }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
