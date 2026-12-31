import {publicationReply,profileText} from './fixtures/publication.js';
import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostJob,hostSessions} from '../src/bots/host-job.js';
import {CreationStudio} from '../src/bots/creation-studio.js';
import {questions} from '../src/bots/workshop.js';
import type {TrialSummary} from '../src/strategies/creation-history.js';
import {grade,smallGain,type Version,type Carry,type Goals,type Ready} from '../src/bots/studio-results.js';
import {selectionFrame} from '../src/strategies/selection-history.js';
import {creationModel,creationRoute} from '../src/harness/creation-model.js';
import {previewFundPackage} from '../src/bots/fund-install.js';

const layout=[{id:'qualified',label:'今日入选'},{id:'planned',label:'待买入'},{id:'exited',label:'已退出'}];
const answers=Object.fromEntries(Object.keys(questions).map(k=>[k,'明确使用九项财务改善规则，按日核对风控。']));
const plan={execution:{maxSinglePct:10,maxTotalPct:50,maxPositions:5,fixedAllocationPct:10},title:'财务修复',kind:'financial',minimumScore:8,layout};
const suggestion={name:'修复基金',id:'repair_fund',portrait:'man-01',introduction:'跟踪财务改善。'};
const from='2023-12-25',through='2026-12-25';
function fixture(goal=0,host=false){
 const dir=mkdtempSync(join(tmpdir(),'studio-')),studio=new CreationStudio(dir);
 const payload={reply:'设计完成',answers,plan,suggestion,estimate:42,test:{returnPct:goal}};
 const ask=vi.fn(async (message:string)=>publicationReply(message)??(
   message.startsWith('作为研究员')?'{"ideas":[]}':message.startsWith('用中文')?'分析与建议':JSON.stringify(payload)));
 const install=vi.fn(async(value:Ready)=>({id:value.package.id}));
 let active=0,peak=0;
 const formal=new Set<string>();
 const c:Parameters<CreationStudio['handle']>[1]={ask,install,owner:'local',used:[],portraits:['man-01','woman-01'],through,
   market:{read:vi.fn(),cloneSpec:vi.fn()},preview:async value=>previewFundPackage(value,
    {installationRoot:dir,ownerId:'local',reservedIds:[],reservedNames:[],now:new Date(),catalogWorkshop:true}),
   run:vi.fn(async(v,years,signal,research,_progress,delivery)=>{
     const id=randomUUID();if(!research)formal.add(id);
     peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,1));active--;signal.throwIfAborted();
     const equity=research?2100000:v.package.strategy.execution!.trailingStopPct?2040000:2000000;
     return {id,phase:delivery?'delivery' as const:research?'research' as const:'candidate' as const,receipt:id,years,from,through,days:2,expected:2,trades:0,equity,drawdown:.1,allowed:true,reason:'已核账',
       daily:[from,through].map((date,i)=>({date,equity:i?equity:1e6,holdings:0,cash:1e6,fills:[],selected:[]}))};
   }),load:(_v,t)=>{
     expect(formal.has(t.id)).toBe(true);
     return {historicalClose:[from,through].map((date,i)=>({date,equity:i?t.equity:1e6,cash:1e6,positions:[],pending:[],trades:[]} as Carry['historicalClose'][number])),
       selections:[from,through].map(date=>selectionFrame({date,generated:date,version:'case',picks:[],stocks:[],coverage:{status:'complete',valid:1,expected:1}}))};
   },benchmark:async()=>new Map(),verify:vi.fn(),discard:vi.fn()};
 type StudioState=Extract<Awaited<ReturnType<CreationStudio['handle']>>,{revision:number}>;
 let d:StudioState;
 async function step(action:string,extra:object={}){
   const job=host?new HostJob(dir,()=>{}):undefined;
   try{
     const engine=job?new CreationStudio(dir,job):studio;
     d=await engine.handle({id:d?.id,revision:d?.revision,action,...extra},c) as StudioState;
     return d;
   }finally{job?.close();}
 }
 const design=async()=>{
   await step('start');
   expect(d.messages.length).toBe(1);
   await step('chat',{message:'基于财务改善，按标准筛选。'});
   expect(d.problem).toBeFalsy();expect(d.minutes).toBe(42);
   await step('simulate',{digest:d.proposal.digest});
   expect(d.problem).toBeFalsy();expect(peak).toBe(2);
   return d;
 };
 return {step,design,dir,c,ask,install,clear:()=>rmSync(dir,{recursive:true,force:true})};
}
it('resumes independent host turns without leaking into the web studio or installing twice',async()=>{
 const f=fixture(0,true);
 try{
   const s=await f.design();
   const file=join(f.dir,hostSessions,s.id+'.json');
   expect(existsSync(file)).toBe(true);
   await expect(new CreationStudio(f.dir).handle({action:'read',id:s.id},f.c)).rejects.toThrow('此用户');
   const job=new HostJob(f.dir,()=>{});
   try{
     await expect(new CreationStudio(f.dir,job).handle({action:'read',id:s.id},{...f.c,owner:'other'})).rejects.toThrow('此用户');
   }finally{job.close();}
   await expect(f.step('cancel',{revision:s.revision-1})).rejects.toThrow('版本');
   const busy=JSON.parse(readFileSync(file,'utf8'));
   writeFileSync(file,JSON.stringify({...busy,busy:true}));
   expect(await f.step('read')).toMatchObject({busy:false,problem:expect.stringContaining('任务中断')});
   const selected=await f.step('select',{key:'P1'});
   expect(selected.authorization).toBeTruthy();
   expect(selected.workbench).toBeTruthy();
   await f.step('confirm',{...selected.authorization,receipt:'incorrect'});
   expect(f.install).not.toHaveBeenCalled();
   expect((await f.step('confirm',selected.authorization)).created).toBe(suggestion.id);
   await f.step('confirm',selected.authorization);
   expect(f.install).toHaveBeenCalledTimes(1);
 }finally{f.clear();}
});
it('separates hindsight, runs at most three adjustments, records acceptance and binds delivery to the exact trial',async()=>{
 const f=fixture(500);
 try{
   let d=await f.design();
   expect(d.round).toBe(4);expect(d.reference).toBeCloseTo(110);
   expect(d.versions.find(v=>v.warning&&v.gain===4)).toMatchObject({gain:4,base:'P1'});
   const resumed=await new CreationStudio(f.dir).handle({action:'read',id:d.id},f.c) as typeof d;
   expect(resumed.round).toBe(4);
   await expect(new CreationStudio(f.dir).handle({action:'read',id:d.id},{...f.c,owner:'other'})).rejects.toThrow('此用户');
   d=await f.step('select',{key:'P2'});expect(d.authorization).toBeUndefined();
   d=await f.step('confirm',{digest:d.proposal.digest});expect(f.install).not.toHaveBeenCalled();
   d=await f.step('accept',{key:'P2'});
   expect(d.problem).toBeFalsy();expect(d.board).toHaveLength(3);expect(d.authorization.study).toBeGreaterThan(1);
   expect(d.publishedGuide).toContain('## 创建历史与方案比较');
   expect(d.publishedGuide).toContain('## 参考文献与延伸阅读');
   expect(d.profile.introduction).toBe(profileText);
   const approved=d.authorization;
   d=await f.step('confirm',{...approved,receipt:'research'});expect(f.install).not.toHaveBeenCalled();
   d=await f.step('confirm',approved);expect(d.created).toBe(suggestion.id);
   await f.step('confirm',approved);expect(f.install).toHaveBeenCalledTimes(1);
   expect(f.install.mock.calls[0]![0].package.research?.primary).toBe('P2');
 }finally{f.clear();}
});
it('keeps receipts on an explanation, resets them on a rule change and deletes a restarted session',async()=>{
 const f=fixture();
 try{
   let d=await f.design();expect(d.round).toBe(1);
   d=await f.step('select',{key:'P1'});expect(d.authorization).toBeTruthy();
   f.ask.mockResolvedValueOnce(JSON.stringify({reply:'解释',answers:{},intent:'explain'}));
   const prior=d.authorization;
   d=await f.step('chat',{message:'为何退出'});expect(d.authorization).toEqual(prior);
   d=await f.step('chat',{message:'改变规则'});expect(d.authorization).toBeUndefined();
   d=await f.step('select',{key:'P1'});expect(d.authorization).toBeUndefined();
   const file=join(f.dir,'creation-sessions',d.id+'.json');await f.step('cancel');expect(existsSync(file)).toBe(false);
 }finally{f.clear();}
});
it('keeps the five point boundary and does not waive missing evidence or nonpositive targets',()=>{
 expect(smallGain({gain:5,trial:{years:3}} as Version)).toBe(false);
 expect(smallGain({gain:4.9,trial:{years:2}} as Version)).toBe(false);
 const t={allowed:true,from,through,equity:1e6,drawdown:.15,days:2,expected:2} as TrialSummary;
 expect(grade(t,{returnPct:null,drawdown:15} as Goals,0).target).toBeNull();
 expect(()=>grade({...t,allowed:false},{} as Goals,100)).toThrow();
});
it('uses the highest ranked visible capable model inside one async creation context only',async()=>{
 const f=fixture();
 try{
   const models=['first','second','third'].map((slug,i)=>({slug,priority:i,visibility:'list',supported_reasoning_levels:i?[{effort:'xhigh'}]:[]}));
   writeFileSync(join(f.dir,'models_cache.json'),JSON.stringify({models}));
   const route=creationModel('codex','',f.dir);expect(route.model).toBe('second');
   const task=creationRoute.run(route,async()=>{await Promise.resolve();expect(creationRoute.getStore()).toEqual(route);});
   expect(creationRoute.getStore()).toBeUndefined();await task;
 }finally{f.clear();}
});
it('injects the three active standards and tests signal, execution and local alternatives before independently verifying a choice',async()=>{
 const f=fixture();
 try{
   const d=await f.design();
   expect(d.policy.sources.map(x=>x.name)).toEqual(['基金型Bot创建规范.md','策略开发规范.md','基金型Bot验收规范.md']);
   for(const [prompt] of f.ask.mock.calls)for(const source of d.policy.sources)expect(prompt).toContain(source.name);
   const calls=vi.mocked(f.c.run).mock.calls;
   expect(calls.filter(row=>row[3])).toHaveLength(1);
   expect(calls.some(row=>row[0].package.strategy.nativeParameters?.minimumScore===9)).toBe(true);
   expect(d.versions.some(v=>v.label.includes('邻域'))).toBe(true);
   expect(d.verified).toBeUndefined();
   expect(calls.some(row=>row[5])).toBe(false);
   const chosen=await f.step('select',{key:d.recommended});
   expect(chosen.verified.key).toBe(d.recommended);
   expect(chosen.duties).toContain('## 复盘与纠偏');
   expect(chosen.persona).toContain('## 与用户沟通');
   expect(chosen.workbench).toMatchObject({schema:1,research:{watch:expect.any(String)},
     plans:{match:'all'},sell:{match:'any'},evidence:expect.arrayContaining(['会话引用','当前值'])});
   expect(calls.filter(row=>row[5])).toHaveLength(1);
   expect(calls.at(-1)![0].requestId).not.toBe(calls[0]![0].requestId);
   const invalid=await f.step('select',{key:'P1'});
   expect(invalid.authorization.receipt).not.toBe(chosen.authorization.receipt);
   await f.step('confirm',chosen.authorization);
   expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});
it('blocks confirmation from any client if its accepted workbench has been invalidated',async()=>{
 const f=fixture(500);
 try{
   await f.design();
   await f.step('select',{key:'P2'});
   const accepted=await f.step('accept',{key:'P2'});
   expect(accepted.workbench?.plans.match).toBe('all');
   const file=join(f.dir,'creation-sessions',accepted.id+'.json');
   const stored=JSON.parse(readFileSync(file,'utf8'));
   expect(stored.workbenchDigest).toHaveLength(64);
   delete stored.workbenchDigest;
   writeFileSync(file,JSON.stringify(stored));
   const result=await new CreationStudio(f.dir).handle({action:'confirm',id:accepted.id,
     revision:accepted.revision,...accepted.authorization},f.c);
   expect(result).toMatchObject({problem:expect.stringContaining('工作台规则')});
   expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});
it.each(['duties','persona'])('withdraws approval after a change to %s in a saved studio session',async field=>{
 const f=fixture(500);
 try{
  await f.design();
  await f.step('select',{key:'P2'});
  const accepted=await f.step('accept',{key:'P2'});
  const file=join(f.dir,'creation-sessions',accepted.id+'.json');
  const stored=JSON.parse(readFileSync(file,'utf8'));
  stored.delivery.package[field]+='越权调整规则。';
  writeFileSync(file,JSON.stringify(stored));
  const studio=new CreationStudio(f.dir);
  const state=await studio.handle({action:'read',id:accepted.id},f.c);
  expect(state).not.toHaveProperty('authorization');
  expect(state).toMatchObject({problem:expect.any(String)});
  await studio.handle({action:'confirm',id:accepted.id,revision:accepted.revision,...accepted.authorization},f.c);
  expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});
it('refuses to use a candidate account a second time as a delivery',async()=>{
 const f=fixture();
 try{
   await f.design();
   const run=vi.mocked(f.c.run);
   const t=await run.mock.results.find((_,i)=>!run.mock.calls[i]![3])!.value;
   run.mockResolvedValueOnce({...t,phase:'delivery'});
   const failed=await f.step('select',{key:'P1'});
   expect(failed.problem).toContain('独立账户');
   expect(failed.authorization).toBeUndefined();
   expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});

it('turns materials into a private verified report and forks only into a new, unapproved design',async()=>{
 const f=fixture(),source='财务改善后的买点和卖点按月检查，未披露年报时不进行操作。';
 try{
   const a=await f.step('start',{mode:'validate'});
   expect(a.mode).toBe('validate');
   await expect(f.step('end')).rejects.toThrow('先完成');
   f.ask.mockResolvedValueOnce('## 原文规则\n每月调仓，先核对已披露报告。<script>wrong()</script>');
   const result=await f.step('chat',{message:source,notes:'不使用杠杆'});
   expect(result.problem).toBeFalsy();expect(result.report.total).toBe(100);
   expect(f.ask.mock.calls[1]![0]).toContain('不使用杠杆');
   expect(f.c.run).toHaveBeenCalledTimes(1);expect(result.authorization).toBeUndefined();
   await expect(f.step('confirm')).rejects.toThrow('仅交付');
   const reportId=result.report.id;
   await f.step('end');
   const studio=new CreationStudio(f.dir);
   const read=(action:string,owner='local')=>studio.handle({action,reportId},{...f.c,owner}) as Promise<{items:unknown[];path:string;html:string;stage:number;mode:string;id:string;authorization?:unknown;versions:unknown[]}>;
   await expect(read('report','other')).rejects.toThrow('找不到');
   await expect(read('fork','other')).rejects.toThrow('找不到');
   expect((await read('reports','other')).items).toHaveLength(0);
   const report=await read('report');
   expect(existsSync(report.path)).toBe(true);expect(report.html).toContain('三年历史模拟');
   expect(report.html).not.toContain('<script>');expect(report.html).toContain('不使用杠杆');
   const next=await read('fork');expect(next.stage).toBe(3);expect(next.mode).toBe('material');
   expect(next.id).not.toBe(a.id);expect(next.authorization).toBeUndefined();expect(next.versions).toEqual([]);
   await studio.handle({action:'cancel',id:next.id},f.c);
   expect((await read('report')).html).toEqual(report.html);
   expect((await read('fork')).id).not.toBe(next.id);expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});
it('rejects hindsight and incomplete material trials, retains the source for retry',async()=>{
 const f=fixture();
 try{
   const run=f.c.run;
   f.c.run=async(...args)=>({...await run(...args),phase:'research'});
   const d=await f.step('start',{mode:'validate',message:'按股价变化检查动量是否足够，根据成交量判断是否应该卖出。'});
   expect(d.problem).toContain('不完整');expect(d.report).toBeUndefined();
   f.c.run=async(...args)=>({...await run(...args),daily:[]});
   const v=await f.step('simulate',{digest:d.proposal.digest});
   expect(v.report).toBeUndefined();expect(v.hasBrief).toBe(true);
   expect((await f.step('reports')).items).toEqual([]);
 }finally{f.clear();}
});
it('uses a document as a design brief without starting a validation or installing an account',async()=>{
 const f=fixture();
 try{
   f.c.files=async()=>'财务修复与估值低位的股票，在公开信息变化后才进行调仓。';
   f.ask.mockResolvedValueOnce('## 估值和公开信息\n按月核对。');
   const s=await f.step('start',{mode:'material',attachments:[{path:'uploads/demo.txt'}]});
   expect(s.proposal).toBeTruthy();expect(s.hasBrief).toBe(true);expect(s.stage).toBe(1);
   expect(f.c.run).not.toHaveBeenCalled();expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});
it('checks the actual calendar length and only forks an owned validation into a new simulation',async()=>{
 const f=fixture();
 try{
   const subject='仅按已披露的九项评分和市净率做交易，按风险上限确定持仓。';
   f.c.studyWindow=async()=>({from,through,days:726});
   let d=await f.step('start',{mode:'validate',message:subject});
   expect(d.problem).toContain('不完整');expect(d.report).toBeUndefined();
   f.c.studyWindow=async()=>({from,through,days:2});
   d=await f.step('simulate',{digest:d.proposal.digest});
   const branch=await f.step('fork',{reportId:d.report.id});
   expect(branch.parentReport).toBe(d.report.id);
   expect(branch.authorization).toBeUndefined();
   await expect(new CreationStudio(f.dir).handle({action:'read',id:d.id},f.c)).rejects.toThrow('没有找到');
   const next=await f.step('simulate',{digest:branch.proposal.digest});
   expect(next.stages,next.problem).toContain(4);
   expect(next.versions.length).toBeGreaterThan(1);
   expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});
it('keeps the original intraday brief and waits for complete data without starting a daily simulation',async()=>{
 const f=fixture();
 try{
   const {minuteService}=await import('../src/bots/minute-workshop.js');
   f.c.minute=minuteService(f.dir,[from,through],through);
   const brief='主板尾盘量比、换手率、市值、涨停历史、新高回踩均线，次日早盘卖出。';
   f.ask.mockResolvedValueOnce(brief).mockResolvedValueOnce(JSON.stringify({reply:'请确认参数',answers:{},test:{blocked:'旧版无法模拟分时'}}));
   await f.step('start',{mode:'validate'});
   const old=await f.step('chat',{message:brief});
   expect(old.problem).toBeFalsy();expect(old.capability.canDraft).toBe(true);
   const draft=await f.step('minuteDraft');
   expect(draft.problem).toBeFalsy();
   expect(draft.proposal.package.strategy.intraday.changeHigh).toBe(5);
   expect(draft.policy).toBeDefined();expect(draft.goals.blocked).toBe('');
   expect(draft.capability.ready).toBe(false);expect(draft.authorization).toBeUndefined();
   expect(draft.status).toContain('等待分钟行情');
   expect(f.c.run).not.toHaveBeenCalled();expect(f.install).not.toHaveBeenCalled();
 }finally{f.clear();}
});

it('retains the trial without authorizing an unreviewed profile or publishing it',async()=>{
 const f=fixture();
 try{
   await f.design();
   f.ask.mockImplementation(async q=>q.startsWith('独立审校')?'{"approved":false,"issues":["卖点与定稿不一致"]}':publicationReply(q)??'');
   const denied=await f.step('select',{key:'P1'});
   expect(denied.problem).toContain('卖点与定稿不一致');
   expect(denied.authorization).toBeUndefined();
   expect(denied.publishedGuide).toBeUndefined();
   expect(f.install).not.toHaveBeenCalled();
   f.ask.mockImplementation(async q=>publicationReply(q)??'');
   const fixed=await f.step('select',{key:'P1'});
   expect(fixed.authorization).toBeTruthy();
   expect(fixed.profile.introduction).toBe(profileText);
 }finally{f.clear();}
});
