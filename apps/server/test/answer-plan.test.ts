import {it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {answerPlan,numericChecks,filterTools,quoteResolver,relevantHistory} from '../src/answer-plan.js';
import {toTaskDto} from '../src/api/dto.js';
import {createApp} from '../src/app.js';
import {FakeDriver} from '../src/harness/fake.js';
import {HostDriver} from '../src/harness/host.js';
import {UserArchive} from '../src/settings/user-archive.js';
import {preferenceKey} from '../src/settings/workbench.js';
import {repoRoot,testConfig} from './support.js';
import {installWaveFund} from './fixtures/install-wave-fund.js';

it('only resolves an exact, unique, read-only quote',()=>{
  const quote=quoteResolver({'600519.SH':'贵州茅台','000001.SZ':'同名','000002.SZ':'同名'});
  for(const q of ['600519现在多少钱？','贵州茅台最新股价','查询600519.SH报价'])expect(quote(q)).toBe('600519.SH');
  for(const q of ['同名报价','600519.SZ报价','贵州茅台报价并分析','600519昨天价格','请买入600519','它多少钱'])expect(quote(q)).toBeUndefined();
});
it('does not pass profile tools or past private text into unrelated turns',()=>{
  const tools=['read_user_attributes','portfolio_snapshot','find_user_memory','read_skill'];
  expect(filterTools(tools,answerPlan('帮我看看茅台'))).toEqual(['read_skill']);
  expect(filterTools(tools,answerPlan('你的模拟账户持仓'))).toEqual(['read_skill']);
  expect(filterTools(tools,answerPlan('结合我的持仓分析'))).toContain('portfolio_snapshot');
  expect(filterTools(tools,answerPlan('你好'))).toEqual([]);
  const history=relevantHistory([{role:'user',content:'我的持仓有哪些'},{role:'bot',content:'600519，成本保密样本'}],'它今天有公告吗');
  expect(history).toContain('600519.SH');expect(history).not.toContain('成本保密样本');
});
it('checks only unambiguous numerical inputs and does not assume positive earnings',()=>{
  expect(numericChecks('股价为52.5元，EPS 3.5元，市盈率')).toContain('15倍');
  expect(numericChecks('股价为52.5元，每股净资产10元，市净率')).toContain('5.25倍');
  expect(numericChecks('股价5元，每股收益-1元，市盈率')).toBe('');
  expect(numericChecks('股价5元，现价6元，EPS 1元，市盈率')).toBe('');
  expect(numericChecks('1600股，成本价12.75元，核对浮盈')).toContain('20400');
  expect(numericChecks('1,600股，成本价12.75元，核对浮盈')).toBe('');
});

it('checks arbitrary units and allocation weights only if instruments align',()=>{
  const q='假设持有丙公司300股，成本价1.25元，丁公司700股，成本价2元。现价分别为2.5元、1元，账户总资产1万元。丙公司目标权重30%，丁公司目标权重5%，目标股数向下取整至50股，按现价成交，不计费用。';
  expect(numericChecks(q)).toContain('[[750,375,1200,900],[700,-700,500,-200]]');
  expect(numericChecks(q)).toContain('合计浮盈亏 -325 元，原现金 8550 元，调仓后现金 6500 元');
  for(const bad of [q.replace('丁公司目标','其他公司目标'),q.replace('1万元','1元'),q.replace('不计费用','含手续费'),q.replace('30%','98%'),q.replace('1元，账户','0元，账户')]){
    expect(numericChecks(bad)).not.toContain('调仓后现金');
  }
});

it('keeps offline examples separate from local ledgers, files, and requested actions',()=>{
  for(const q of ['什么是市盈率？股价30元，每股收益3元，不联网。','什么是净资产收益率？']){
    expect(answerPlan(q)).toMatchObject({plain:true,fund:false});
  }
  const example=answerPlan('仅根据以下数据计算两只股票的调仓股数及现金，成本各20元，市值各10万。');
  expect(example).toMatchObject({offline:true,plain:false,fund:false});
  expect(filterTools(['read_user_attributes','read_skill','portfolio_snapshot'],example)).toEqual([]);
  for(const q of ['不联网，复盘最新的交易','不联网，昨天没买的原因','不联网，列出你的持仓']){
    expect(answerPlan(q)).toMatchObject({offline:false,plain:false,fund:true});
  }
  for(const q of ['不联网，导出报表','请解释净值[附件]','不联网，核对我的持仓','只用以下数据调整策略']){
    expect(answerPlan(q)).toMatchObject({offline:false,plain:false});
  }
  expect(answerPlan('不对，我指的是上一家')).toMatchObject({follow:true});
});

it('routes public chat, fund questions and personal questions independently even after access changes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'answer-route-'));
  installWaveFund(dir,repoRoot);
  const driver=new FakeDriver();
  const prompts:string[]=[];
  driver.prompt=async(_b,_s,text,sink)=>{prompts.push(text);sink({type:'message',text:'已核对'});return {stopReason:'end_turn'};};
  const app=createApp({config:{...testConfig(dir),legacyFundTemplates:false,botsDir:join(repoRoot,'bots')},driver,startSchedulers:false});
  const all=vi.spyOn(UserArchive.prototype,'contextFiles');
  const selected=vi.spyOn(UserArchive.prototype,'scoped');
  const memory=vi.spyOn(app.memory,'renderInjection');
  const changes=vi.spyOn(app.memory,'consumeChanges');
  async function ask(id:string,q:string){
    const {taskId}=await app.orchestrator.submitMessage(id,q);
    await vi.waitFor(()=>expect(app.store.tasks.get(taskId)?.status).toBe('done'));
    return app.store.messages.listByTask(taskId).at(-1)?.content;
  }
  try{
    await ask('advisor','请分析公开市场行情');
    await ask('wave_fund','今天大盘如何');
    expect(prompts.join('')).not.toMatch(/本机模拟账本|用户档案/);
    expect(await ask('wave_fund','你昨天买了哪些股票？')).toContain('模拟账本');
    expect(await ask('wave_fund','你的净值是多少？')).toContain('净值');
    expect(prompts).toHaveLength(2);
    expect(all).not.toHaveBeenCalled();expect(selected).not.toHaveBeenCalled();
    expect(memory).not.toHaveBeenCalled();expect(changes).not.toHaveBeenCalled();
    await ask('advisor','这个策略适合我吗');
    expect(selected).toHaveBeenCalledTimes(1);
    expect(prompts.at(-1)).toContain('risk_capacity');
    app.store.settings.set(preferenceKey,{databaseRead:false});
    await ask('advisor','普通问题');
    expect(prompts.at(-1)).toBe('普通问题');
    await ask('advisor','结合我的风险偏好分析');
    expect(prompts.at(-1)).toContain('无权读取');
    expect(selected).toHaveBeenCalledTimes(1);expect(all).not.toHaveBeenCalled();
  }finally{vi.restoreAllMocks();await app.close();rmSync(dir,{recursive:true,force:true});}
});
it('applies caller deadline, no tools and low effort to temporary classification calls',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'answer-timeout-'));
  const driver=new HostDriver(repoRoot,dir,'http://127.0.0.1:1');
  const run=vi.spyOn(driver,'run').mockImplementation(async(_text,_bot,opts,_sink,ctx)=>{
    expect(ctx?.market).toBe(false);expect(ctx?.tools).toEqual([]);
    expect(opts?.low).toBe(true);expect(opts?.timeoutMs).toBe(20);
    await new Promise<void>(resolve=>opts?.signal?.addEventListener('abort',()=>resolve()));
    return 'stopped';
  });
  try{
    await driver.temporaryPrompt({id:'advisor'} as Parameters<typeof driver.temporaryPrompt>[0],'test',{timeoutMs:20,config:{reasoning_effort:'low'}});
    expect(run).toHaveBeenCalledOnce();
  }finally{run.mockRestore();await driver.shutdown();rmSync(dir,{recursive:true,force:true});}
});

it('shows a verified preview for a compound request but still sends the analysis to the agent',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'compound-'));
  const driver=new FakeDriver();
  const prompts:string[]=[];
  driver.prompt=async(_b,_s,text,sink)=>{prompts.push(text);sink({type:'message',text:'分析完成'});return {stopReason:'end_turn'};};
  const app=createApp({config:{...testConfig(dir),botsDir:join(repoRoot,'bots')},driver,startSchedulers:false});
  const replies:string[]=[];
  const unsubscribe=app.bus.subscribe(event=>{if(event.type==='draft.delta')replies.push(event.text);});
  const stub=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({
    status:'ok',stale:true,data:{quotes:[{code:'600519.SH',price:111,prev_close:110,quote_time:'2026-01-09T15:00:00+08:00'}]}}));
  try{
    const {taskId}=await app.orchestrator.submitMessage('advisor','查一下600519股价，再分析为什么涨');
    await vi.waitFor(()=>expect(app.store.tasks.get(taskId)?.status).toBe('done'));
    expect(replies[0]).toContain('111 元');expect(replies[0]).toContain('延迟快照');
    expect(prompts[0]).toContain('分析为什么涨');
    expect(prompts[0]).toContain('111 元');
    expect(stub.mock.calls.filter(c=>String(c[0]).endsWith('/v1/call'))).toHaveLength(1);
    expect(app.store.messages.listByTask(taskId).filter(m=>m.role==='bot')).toHaveLength(1);
  }finally{unsubscribe();stub.mockRestore();await app.close();rmSync(dir,{recursive:true,force:true});}
});

it('suspends a missing-credential archive until the connection is restored',async()=>{
  const {ArchiveMemory}=await import('../src/settings/archive-memory.js');
  const {CustomerReviewer}=await import('../src/settings/customer-review.js');
  const dir=mkdtempSync(join(tmpdir(),'answer-archive-'));
  const app=createApp({config:{...testConfig(dir),botsDir:join(repoRoot,'bots')},startSchedulers:false});
  const run=vi.fn(async()=>{throw Error('宿主缺少有效 API 密钥');});
  let clock=new Date('2026-12-10T09:00:00+08:00');
  const job=new ArchiveMemory(app.store,new CustomerReviewer(dir,repoRoot,run),app.memory,
    ()=>({enabled:true,portfolio:false,roles:[{id:'advisor',role:'advisor'}]}),async()=>({}),()=>clock);
  try{
    await job.tick();
    clock=new Date(+clock+86400000);
    await job.tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(job.status().through).toBeNull();
    job.resume();await job.tick();
    expect(run).toHaveBeenCalledTimes(2);
  }finally{job.stop();await app.close();rmSync(dir,{recursive:true,force:true});}
});

it('coalesces task wakeups and cancels queued work before the database closes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'answer-close-'));
  const app=createApp({config:{...testConfig(dir),botsDir:join(repoRoot,'bots')},driver:new FakeDriver(),startSchedulers:false});
  const botId='advisor',stamp=new Date().toISOString();
  try{
    const t=app.store.tasks.create({botId,startedAt:stamp});
    const task=toTaskDto(app.store.tasks.finish(t.id,'done',stamp));
    const finished=()=>app.bus.publish({type:'task.updated',task,botId,taskId:t.id});
    const get=vi.spyOn(app.store.settings,'get');
    finished();finished();
    await new Promise<void>(resolve=>setImmediate(resolve));
    expect(get.mock.calls.filter(([key])=>key==='pendingTurns/advisor')).toHaveLength(1);
    finished();
    await app.close();
    get.mockClear();
    await new Promise<void>(resolve=>setImmediate(resolve));
    expect(get).not.toHaveBeenCalledWith('pendingTurns/advisor');
  }finally{vi.restoreAllMocks();await app.close();rmSync(dir,{recursive:true,force:true});}
});
