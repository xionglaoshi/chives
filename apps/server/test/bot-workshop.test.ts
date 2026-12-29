import {expect,it,vi} from 'vitest';
import {BotWorkshop,questions} from '../src/bots/workshop.js';
import {fundCatalog} from '../src/strategies/catalog.js';
import {DEFAULT_REPO_ROOT} from '../src/config.js';
import {installFundPackage,readInstalledFund,previewFundPackage} from '../src/bots/fund-install.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const profile={id:'tester_fund',name:'量价研究观察基金',portrait:'man-01',introduction:'策略验证。'};
const layout=[{id:'qualified',label:'今日入选'},{id:'planned',label:'待买入'},{id:'risk',label:'风险复核'}];
const execution={maxSinglePct:10,maxTotalPct:50,maxPositions:5};
const answers=Object.fromEntries(Object.keys(questions).map(k=>[k,'明确使用目录策略及其规则，按日核对风控。']));
const catalog=fundCatalog(DEFAULT_REPO_ROOT);

it('previews every catalog executor without installing and rejects stale or incomplete plans',async()=>{
  const workshop=new BotWorkshop(catalog);
  const root=mkdtempSync(join(tmpdir(),'cm-workshop-'));
  const ask=vi.fn(async()=>JSON.stringify({reply:'还需要哪些信号？',answers:{thesis:'趋势延续'}}));
  const install=vi.fn(async()=>({id:profile.id}));
  const callbacks:Parameters<BotWorkshop['handle']>[1]={ask,install,market:{read:vi.fn(),cloneSpec:vi.fn()},
    portraits:['man-01'],preview:async value=>previewFundPackage(value,{installationRoot:root,
      ownerId:'local',reservedIds:[],reservedNames:[],now:new Date(),catalogWorkshop:true})};
  const turn=(state:{id:string;revision:number},action:string,extra:object={})=>
    workshop.handle({id:state.id,revision:state.revision,action,message:'本轮选择',...extra},callbacks);
  try{
    expect(catalog.length).toBeGreaterThanOrEqual(20);
    let d=await workshop.handle({action:'start',profile,mode:'new'},callbacks);
    d=await turn(d,'chat');
    expect(d.pending).toContain('exit');
    expect(d.proposal).toBeUndefined();
    await expect(turn(d,'confirm')).rejects.toThrow('最新方案');
    for(const invalid of [undefined,{...execution,maxSinglePct:0},{...execution,maxTotalPct:101},execution]){
      ask.mockResolvedValueOnce(JSON.stringify({reply:'预检',answers:{...answers,sizing:'单票上限8%'},plan:{
        execution:invalid,title:'仓位校验',kind:'native',parts:[{id:'ma'}],layout}}));
      d=await turn(d,'chat');
      expect(d.pending).toContain('sizing');
      expect(d.proposal).toBeUndefined();
    }
    for(const spec of catalog){
      ask.mockResolvedValueOnce(JSON.stringify({reply:'请核对',answers,
        plan:{execution,title:spec.title,kind:'native',parts:[{id:spec.id}],layout}}));
      const previous=d;
      d=await turn(d,'chat',{pool:[spec.id]});
      expect(d.problem,spec.id).toBeUndefined();
      expect(d.proposal?.package.strategy.execution).toEqual(execution);
      expect(d.proposal?.package.strategy.executor).toBe(spec.id);
      expect(d.proposal?.package.cards?.layout).toEqual(layout);
      await expect(turn(previous,'confirm',{digest:previous.proposal?.digest})).rejects.toThrow('会议已更新');
    }
    expect(install).not.toHaveBeenCalled();
    await expect(turn(d,'confirm',{digest:'old'})).rejects.toThrow('最新方案');
    await turn(d,'confirm',{digest:d.proposal!.digest});
    await turn(d,'confirm',{digest:d.proposal!.digest});
    expect(install).toHaveBeenCalledTimes(1);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('requires an explicit composite decision and rejects invalid votes, malformed references and unsupported parameters',async()=>{
  const workshop=new BotWorkshop(catalog);
  const ask=vi.fn();
  const callbacks={ask,market:{read:vi.fn(),cloneSpec:vi.fn()},portraits:['man-01'],preview:vi.fn(),install:vi.fn()};
  const adapt=await workshop.handle({action:'start',mode:'adapt',profile},callbacks);
  await expect(workshop.handle({...adapt,action:'chat',message:'chivesmcp:../../bad'},callbacks)).rejects.toThrow('完整分享码');
  expect(callbacks.market.read).not.toHaveBeenCalled();
  const start=await workshop.handle({action:'start',mode:'new',profile},callbacks);
  const update=(parts:object[],combine:string|null)=>ask.mockResolvedValueOnce(JSON.stringify({
    reply:'核对',answers:{...answers,combine},composite:parts.length>1,
    plan:{execution,kind:'native',parts,layout,title:'验证组合',buy:{mode:'all'},sell:{mode:'any'},veto:[]}}));
  const parts=[{id:'ma',weight:60},{id:'volume',weight:60}];
  update(parts,null);
  const one=await workshop.handle({...start,action:'chat',message:'考虑两种信号'},callbacks);
  expect(one.pending).toEqual(['combine']);
  update(parts,'必须同时确认');
  const two=await workshop.handle({...one,action:'chat',message:'权重均为60'},callbacks);
  expect(two.problem).toContain('权重');
  update([{id:'volume',parameters:{unknown:7}}],null);
  const three=await workshop.handle({...two,action:'chat',message:'改为单策略'},callbacks);
  expect(three.problem).toBeTruthy();
  expect(callbacks.preview).not.toHaveBeenCalled();
  expect(callbacks.install).not.toHaveBeenCalled();
});

it('cancels the active turn, ignores late replies and preserves other sessions',async()=>{
 const workshop=new BotWorkshop(catalog);
 let finish!:(result:string)=>void;
 let active:AbortSignal|undefined;
 const callbacks:Parameters<BotWorkshop['handle']>[1]={
   ask:(_,signal)=>{active=signal;return new Promise(resolve=>{finish=resolve;});},
   install:vi.fn(),preview:vi.fn(),market:{read:vi.fn(),cloneSpec:vi.fn()},portraits:['man-01']};
 const a=await workshop.handle({action:'start'},callbacks);
 const b=await workshop.handle({action:'start'},callbacks);
 const pending=workshop.handle({action:'chat',message:'讨论动量策略',id:a.id,revision:a.revision},callbacks);
 expect(active?.aborted).toBe(false);
 workshop.cancel(a.id,vi.fn());
 expect(active?.aborted).toBe(true);
 finish('{}');
 await expect(pending).rejects.toThrow();
 await expect(workshop.handle({action:'read',id:a.id},callbacks)).rejects.toThrow('过期');
 expect(await workshop.handle({action:'read',id:b.id},callbacks)).toEqual(b);
 expect(callbacks.install).not.toHaveBeenCalled();
});

it('requires fresh review after changes, accepts once and cancels without installation',async()=>{
 const workshop=new BotWorkshop(catalog);
 const install=vi.fn(async()=>({id:profile.id}));
 const simulate=vi.fn(async (_value:unknown,years:number)=>({years,id:'trial',days:727,expected:727,allowed:true,receipt:'checked',trades:2,equity:999000,drawdown:0.01,reason:'ok',from:'2023-12-25',through:'2026-12-24'}));
 const cb={ask:async()=>JSON.stringify({reply:'方案',answers,plan:{execution,title:'均线研究',kind:'native',parts:[{id:'ma'}],layout}}),
 install,simulate,preview:async()=>({id:profile.id}),market:{read:vi.fn(),cloneSpec:vi.fn()},portraits:['man-01']};
 for(const keep of [false,true]){
  let d=await workshop.handle({action:'start',mode:'new',profile},cb);
  const turn=(action:string,extra:object={})=>workshop.handle({action,id:d.id,revision:d.revision,message:'采用均线',digest:d.proposal?.digest,...extra},cb);
  d=await turn('chat');
  expect(d.proposal,d.problem).toBeDefined();
  await expect(turn('confirm')).rejects.toThrow('历史模拟');
  d=await turn('simulate');
  expect(d.trialResult?.years).toBe(3);
  if(!keep){workshop.cancel(d.id,()=>{});expect(install).not.toHaveBeenCalled();continue;}
  d=await turn('chat',{message:'调整仓位后再测试'});
  await expect(turn('confirm',{receipt:'checked'})).rejects.toThrow('历史模拟');
  d=await turn('simulate',{years:1});
  expect(d.trialResult?.years).toBe(1);
  await turn('confirm',{receipt:'checked'});
  await turn('confirm',{receipt:'checked'});
  expect(install).toHaveBeenCalledTimes(1);
 }
});

it('drives the same workshop from an Agent, stopping at a simulation receipt',async()=>{
  const {createServer}=await import('node:http');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {writeFileSync}=await import('node:fs');
  const workshop=new BotWorkshop(catalog),install=vi.fn(),actions:string[]=[];
  const dir=mkdtempSync(join(tmpdir(),'chives-agent-plan-'));
  const server=createServer(async(req,res)=>{
    try{
      if(req.url!=='/api/settings/desk/bot-workshop'||req.headers['x-chives-kernel-manager']!=='local')throw Error('route');
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);
      actions.push(body.action);
      const result=await workshop.handle(body,{
        ask:async()=>JSON.stringify({reply:'方案',answers,plan:{execution,title:'均线研究',kind:'native',parts:[{id:'ma'}],layout}}),
        install,preview:async()=>({id:profile.id}),market:{read:vi.fn(),cloneSpec:vi.fn()},portraits:['man-01'],
        simulate:async(_,years)=>({years,id:'trial',days:200,expected:200,allowed:true,receipt:'checked',trades:5,
          equity:990000,drawdown:0.05,reason:'ok',from:'2025-12-25',through:'2026-12-25'}),
      });
      res.end(JSON.stringify(result));
    }catch(e){res.statusCode=400;res.end(String(e));}
  });
  try{
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
    const addr=server.address();
    if(!addr||typeof addr==='string')throw Error('port');
    const file=join(dir,'plan.json');
    writeFileSync(file,JSON.stringify({profile,message:'采用均线',years:1}));
    const run=()=>promisify(execFile)(process.execPath,[join(DEFAULT_REPO_ROOT,'scripts/fund-bot-create.mjs'),'--plan',file,String(addr.port)]);
    const output=JSON.parse((await run()).stdout);
    expect(output.trialResult).toMatchObject({years:1,receipt:'checked',equity:990000});
    expect(actions).toEqual(['start','chat','simulate']);
    expect(install).not.toHaveBeenCalled();
  }finally{server.close();rmSync(dir,{recursive:true,force:true});}
});

it('creates a financial assessment with no registered templates',async()=>{
 const workshop=new BotWorkshop([]);
 const root=mkdtempSync(join(tmpdir(),'chives-owned-workshop-'));
 try{
  const ask=vi.fn(async()=>JSON.stringify({reply:'请核对',answers,plan:{execution:{...execution,fixedAllocationPct:10},
    title:'财务修复',kind:'financial',minimumScore:8,layout}}));
  const callbacks:Parameters<BotWorkshop['handle']>[1]={ask,install:vi.fn(),market:{read:vi.fn(),cloneSpec:vi.fn()},
    portraits:['man-01'],preview:async value=>previewFundPackage(value,{installationRoot:root,
      ownerId:'local',reservedIds:[],reservedNames:[],now:new Date(),catalogWorkshop:true})};
  const start=await workshop.handle({action:'start',profile,mode:'new'},callbacks);
  const chat={action:'chat',id:start.id,revision:start.revision,message:'财务反转'};
  await expect(workshop.handle({...chat,pool:['fscore']},callbacks)).rejects.toThrow('取消模板');
  const next=await workshop.handle(chat,callbacks);
  expect(next.problem).toBeUndefined();
  expect(next.proposal?.package.strategy).toMatchObject({botId:profile.id,assessment:{mode:'veto-v1'},
    executor:'fscore',nativeParameters:{minimumScore:8}});
  const pkg=next.proposal!.package;
  expect(pkg.format).toBe(3);
  const context={installationRoot:root,ownerId:'local',reservedIds:[],reservedNames:[],now:new Date(),catalogWorkshop:true as const};
  const request={requestId:crypto.randomUUID(),package:pkg};
  expect(()=>installFundPackage(request,context)).toThrow('定稿逐日回放');
  const {existingFund}=await import('./fixtures/existing-fund.js');
  const identity=existingFund(request,context);
  expect(installFundPackage(request,context)).toEqual(identity);
  const installed=readInstalledFund(root,identity.id);
  expect(installed.strategy.assessment).toEqual(pkg.strategy.assessment);
  expect(installed.identity.accountId).toBe(identity.accountId);
  expect(()=>previewFundPackage({...request,package:{...pkg,format:2}},context)).toThrow('格式 3');
 }finally{rmSync(root,{recursive:true,force:true});}
});
