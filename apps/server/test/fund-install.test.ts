import {planText} from '../src/strategies/selection-plan.js';
import {existingFund} from './fixtures/existing-fund.js';
import {caseFixture,packageFixture} from './hub-fixture.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
// Use a short, deterministic market for installation tests. Approval, hashes,
// settlement, on-disk history and account creation still use the production code.
vi.mock('../src/strategies/creation-history.js',async importOriginal=>{
  const core=await importOriginal<typeof import('../src/strategies/creation-history.js')>();
  return {...core,simulateCreation:async(root:string,binding:string,years:number,input:Parameters<typeof core.simulateCreation>[3])=>{
    const day=input.through;
    const daily=join(root,'fixture.sqlite');
    mkdirSync(root,{recursive:true});
    const db=new DatabaseSync(daily);
    db.exec('CREATE TABLE IF NOT EXISTS bars(code TEXT,date TEXT PRIMARY KEY,close REAL,adj_factor REAL,volume INTEGER)');
    const from=input.calendar[input.calendar.indexOf(day)-1]!;
    const calendar=[from,day];
    for(const date of calendar)db.prepare("INSERT OR REPLACE INTO bars VALUES ('600000.SH',?,10,1,300000)").run(date);
    db.close();
    const spec=input.configuration!;
    const version=(spec.nativeParameters?input.strategy:spec.executor??input.strategy)+'-'+(spec.mechanical?.version??spec.composite?.version??'v1');
    return core.simulateCreation(root,binding,years,{from,through:day,calendar,daily,strategy:input.strategy,
      configuration:spec,phase:'delivery',opening:()=>undefined,plan:async()=>[],
      earningsOpening:async (date,session)=>({date,generated:session+'T08:30:00+08:00',version,
        coverage:{expected:1,valid:1,status:'complete'},stocks:[],picks:[]}),
      load:async date=>({
        origin:'archived',capturedAt:date+'T16:00:00+08:00',hash:'a'.repeat(64),valuationHash:'b'.repeat(64),
        valuation:[{code:'600000.SH',close:10,adj_factor:1,volume:300000}],
        board:{date,generated:date,version,coverage:{expected:1,valid:1,status:'complete'},stocks:[],picks:[]}})});
  }};
});
const fetch:typeof globalThis.fetch=async(url,options)=>{
 if(options?.method!=='POST'||!/\/(fund-market|fund-bot-install)(\?|$)/.test(String(url)))return globalThis.fetch(url,options);
 const headers=new Headers(options.headers);
 headers.set('X-Chives-Simulate','3');
 const draft=await globalThis.fetch(url,{...options,headers});
 if(!draft.ok)return draft;
 const review=(await draft.clone().json()).historyReview;
 if(!review)return draft;
 expect(review.allowed,review.reason).toBe(true);
 headers.delete('X-Chives-Simulate');
 headers.set('X-Chives-Reviewed',review.receipt);
 return globalThis.fetch(url,{...options,headers});
};
import { applyScheduledFundRules, approveInstalledFundRules, installedFundIds, previewFundPackage, readInstalledFund, verifyInstallHistoryCases } from '../src/bots/fund-install.js';
import { fundPackageDigest, fundPackageSchema } from '../src/bots/fund-package.js';
import { fundBotPaths } from '../src/bots/fund-paths.js';
import { prepareFundInstanceFiles, readFundCards } from '../src/bots/fund-instance-files.js';
import { WaveFund } from '../src/strategies/fund.js';
import { replayFund } from '../src/strategies/fund-replay.js';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { verifyFundRuleCases, type FundRuleCases } from '../src/strategies/fund-rule-cases.js';
import { replayInstallHistoryCases, verifyFundHistoryCases, type FundHistoryCases } from '../src/strategies/fund-history-cases.js';
import type { StrategyDiagnosis, WaveDay } from '../src/api/protocol.js';
import { fixtureBook } from './fund-fixtures.js';

function withoutField<T extends object,K extends keyof T>(value:T,key:K):Omit<T,K>{
  const result={...value};
  Reflect.deleteProperty(result,key);
  return result;
}
function retainedCaseFixture(sessions:string[]):FundRuleCases {
  const base:FundRuleCases['scenarios'][number]['base']=[10,10,10,100];
  const qualifying:typeof base=[12,12,12,200];
  const exit:typeof base=[8,8,8,100];
  return {format:1,scenarios:[
    {kind:'entry',base,tail:[qualifying,qualifying],calendar:sessions.slice(0,3)},
    {kind:'skip',base,tail:[qualifying,qualifying,qualifying],calendar:sessions},
    {kind:'exit',base,tail:[qualifying,exit],calendar:sessions.slice(0,3)},
    {kind:'missing',base,tail:[qualifying,qualifying],calendar:sessions.slice(0,3),referenceEligibility:[null,true]},
  ]};
}


it('accepts 3 to 10 Han characters for packages and local clone aliases, including supplementary Han',()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-name-'));
  try{
    const pkg=packageFixture(1);
    const source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:fundPackageDigest(pkg)};
    const context={installationRoot:root,ownerId:'local',reservedNames:[],reservedIds:[],
      provenance:{origin:source,parent:source},now:new Date('2026-12-10T10:00:00Z')};
    for(const name of ['逐浪者','波动观察员','量价共振模拟观察基金','𠮷价共振模拟观察基金']){
      expect(fundPackageSchema.parse({...pkg,name,strategy:{...pkg.strategy,name}}).name).toBe(name);
      const identity=existingFund({requestId:randomUUID(),package:pkg,name},context);
      expect(readInstalledFund(root,identity.id).manifest.name).toBe(name);
    }
    for(const name of ['两字','量价共振模拟观察基金一','A股王','量 价 王']){
      expect(fundPackageSchema.safeParse({...pkg,name,strategy:{...pkg.strategy,name}}).success).toBe(false);
      expect(()=>previewFundPackage({requestId:randomUUID(),package:pkg,name},context)).toThrow();
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('initializes same-source clones separately and reopens each account on disk',()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-install-fund-'));
  try {
    const pkg=packageFixture(1);
    const source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:fundPackageDigest(pkg)};
    const context={installationRoot:root,ownerId:'xiongxiang',reservedNames:[],reservedIds:[],
      provenance:{origin:source,parent:source},now:new Date('2026-12-10T10:00:00Z')};
    const request={requestId:randomUUID(),package:pkg};
    const first=existingFund(request,context);
    expect(existingFund(request,context)).toEqual(first);
    expect(()=>existingFund({...request,name:'踏浪者'},context)).toThrow('请求编号');
    expect(()=>existingFund({...request,requestId:randomUUID()},context)).toThrow('中文名');
    const second=existingFund({...request,requestId:randomUUID(),name:'踏浪者'},context);
    expect(second).toMatchObject({id:'breakout_fund2',ownerId:'xiongxiang',parent:source});
    expect(second.accountId).not.toBe(first.accountId);
    for (const identity of [first,second]) {
      const paths=fundBotPaths(root,identity.id);
      expect(readInstalledFund(root,identity.id).revisions.active()).toEqual(pkg);
      const workbench=join(paths.strategy,'workbench.json');
      const original=readFileSync(workbench,'utf8');
      expect(JSON.parse(original)).toMatchObject({schema:1,plans:{match:'all'},sell:{match:'any'}});
      writeFileSync(workbench,'{}');
      readInstalledFund(root,identity.id);
      expect(readFileSync(workbench,'utf8')).toBe(original);
      const inventory=JSON.parse(readFileSync(join(paths.root,'manifest.json'),'utf8'));
      expect(inventory).toMatchObject({instanceId:identity.instanceId,packageDigest:identity.packageDigest,
        cards:['cards/profile.json','cards/performance.json','cards/board.json']});
      expect(inventory.files['versions/initial-package.json']).toMatch(/^[a-f0-9]{64}$/);
      const config=JSON.parse(readFileSync(join(paths.strategy,'strategy.json'),'utf8'));
      expect(config.id).toBe(identity.id);
      const account=new WaveFund(root,root,identity.id,config.id,true,config,identity.accountId,paths.fund);
      expect(account.report()).toMatchObject({id:identity.accountId,status:'running',initial:1_000_000,days:0});
      expect(existsSync(join(paths.workspace,'MAP.md'))).toBe(true);
    }
    const firstRoot=fundBotPaths(root,first.id).root,secondRoot=fundBotPaths(root,second.id).root;
    expect(readFundCards(firstRoot).performancePeriod).toBe('历史以来');
    const periodFile=join(secondRoot,'cards','performance.json');
    writeFileSync(periodFile,JSON.stringify({format:1,defaultPeriod:'今年以来'}));
    expect(readFundCards(secondRoot,true).performancePeriod).toBe('历史以来');
    expect(readFundCards(secondRoot).performancePeriod).toBe('今年以来');
    writeFileSync(periodFile,JSON.stringify({format:1,defaultPeriod:'近3月'}));
    expect(readFundCards(secondRoot,true).performancePeriod).toBe('近3月');
    writeFileSync(periodFile,JSON.stringify({format:1,defaultPeriod:'近半年'}));
    expect(readFundCards(secondRoot).performancePeriod).toBe('近半年');
    const ledgerPath=join(firstRoot,'fund','account.json');
    const ledger=readFileSync(ledgerPath);
    // Backfill files for an existing install while preserving its own explicit preference.
    rmSync(join(firstRoot,'manifest.json'));
    rmSync(join(firstRoot,'cards','profile.json'));
    writeFileSync(join(firstRoot,'cards','board.json'),JSON.stringify({format:1,defaultStage:'risk'}));
    prepareFundInstanceFiles(firstRoot,first);
    prepareFundInstanceFiles(firstRoot,first);
    expect(readFundCards(firstRoot)).toMatchObject({profileTab:'memory',boardStage:'risk'});
    expect(readFundCards(secondRoot)).toMatchObject({boardStage:'watch'});
    expect(readFileSync(ledgerPath)).toEqual(ledger);
    const baseline=join(firstRoot,'versions','initial-package.json');
    // The JSON parses to the original package, but its canonical installation file was changed.
    writeFileSync(baseline,readFileSync(baseline,'utf8')+'\n');
    expect(()=>readInstalledFund(root,first.id)).toThrow('文件清单');
    expect(readdirSync(join(root,'bots')).sort()).toEqual(['breakout_fund','breakout_fund2']);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});

it('rejects unsafe packages and mismatched verified releases before allocating an account',()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-install-fund-'));
  try {
    const pkg=packageFixture();
    const context={installationRoot:root,ownerId:null,reservedNames:[],reservedIds:[],now:new Date()};
    for (const invalid of [{...pkg,account:{cash:99}},{...pkg,id:'../test_fund'},{...pkg,introduction:''}]) {
      expect(()=>existingFund({requestId:randomUUID(),package:invalid},context)).toThrow();
    }
    const request={requestId:randomUUID(),package:packageFixture(1)};
    expect(()=>previewFundPackage(request,context)).toThrow('格式 2');
    expect(()=>existingFund(request,context)).toThrow('格式 2');
    for (const validate of [previewFundPackage,existingFund]) {
      expect(()=>validate({...request,package:{...pkg,guide:'甲'.repeat(159)+'\n## Example'}},context))
        .toThrow('至少需要 160 个汉字');
      const withoutCases=withoutField(pkg,'ruleCases');
      expect(()=>validate({...request,package:withoutCases},context)).toThrow('可运行策略案例');
      expect(()=>validate({...request,package:{...pkg,ruleCases:caseFixture(9)}},context)).toThrow('策略案例结果不符：入场');
    }
    const source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:'f'.repeat(64)};
    expect(()=>existingFund({requestId:randomUUID(),package:pkg},
      {...context,provenance:{origin:source,parent:source}})).toThrow('已核验来源');
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});

it('binds historical case evidence to the exact creation package before allocating a fund',async()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-install-history-'));
  try {
    const pkg=withoutField(packageFixture(),'ruleCases');
    const date='2026-12-09';
    const historyCases:FundHistoryCases={format:1,scenarios:[
      {kind:'entry',date,code:'000001.SZ'},
      {kind:'skip',date,code:'000002.SZ'},
      {kind:'exit',date,code:'000003.SZ'},
      {kind:'missing',date,code:'000004.SZ'},
    ]};
    const board:StrategyDiagnosis={date,version:'v1',coverage:{valid:4,expected:4,status:'complete'},
      dataGaps:[{code:'000004.SZ',name:'历史样例',reason:'missing-daily-bar'}],
      criteria:[{stage:'买入',label:'收盘高于十一元'}],stocks:historyCases.scenarios.slice(0,3).map(row=>({
        code:row.code,name:row.code,round:0,price:10,change:0,gap:0,volumeRatio:1,
        events:row.kind==='entry'?['可买入']:row.kind==='exit'?['策略退出']:[],
        conditionValues:[[row.kind==='entry'?true:row.kind==='skip'?false:null,null,11]],
      }))};
    const context={installationRoot:root,ownerId:null,reservedIds:[],reservedNames:[],now:new Date('2026-12-10T10:00:00Z')};
    const request={requestId:randomUUID(),package:{...pkg,historyCases}};
    expect(()=>previewFundPackage(request,context)).toThrow('历史案例尚未通过本机校验');
    let scans=0;
    const verified=await verifyInstallHistoryCases(request,context,(strategy,cases)=>verifyFundHistoryCases(strategy,cases,async day=>{
      expect(day).toBe(date);
      scans++;
      return board;
    }));
    expect(scans).toBe(1);
    const late=structuredClone(board);
    late.stocks[1]!.evidence={membershipResearchOnly:true};
    await expect(verifyInstallHistoryCases(request,context,(strategy,cases)=>
      verifyFundHistoryCases(strategy,cases,async()=>late))).rejects.toThrow('研究补采');
    const wrongCase={...historyCases,scenarios:historyCases.scenarios.map(row=>
      row.kind==='missing'?{...row,code:'000003.SZ'}:row)};
    await expect(verifyFundHistoryCases(pkg.strategy,wrongCase,async()=>board)).rejects.toThrow('缺数 2026-12-09 000003.SZ');
    const severalWrong=structuredClone(historyCases);
    severalWrong.scenarios[0]!.code='000002.SZ';
    severalWrong.scenarios[3]!.code='999999.SH';
    await expect(verifyFundHistoryCases(pkg.strategy,severalWrong,async()=>board))
      .rejects.toThrow(/入场 2026-12-09 000002.SZ.*收盘高于十一元.*缺数 2026-12-09 999999.SH.*未出现在快照/);
    const revised={...request,package:{...request.package,persona:'更新后的人格'} };
    expect(()=>existingFund(revised,verified)).toThrow('历史案例尚未通过本机校验');
    expect(installedFundIds(root)).toEqual([]);
    const preview=previewFundPackage(request,verified);
    const identity=existingFund(request,verified);
    const tests=join(fundBotPaths(root,identity.id).strategy,'tests');
    expect(JSON.parse(readFileSync(join(tests,'cases.json'),'utf8'))).toEqual(historyCases);
    expect(preview.ruleCases?.map(row=>row.passed)).toEqual([true,true,true,true]);
    expect(preview.ruleCases?.at(-1)).toMatchObject({missing:true,dataGaps:['缺少当日有效收盘日线']});
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('requires a qualifying entry and the held lot before passing a holding-dependent exit case',async()=>{
  const metadata=withoutField(packageFixture().strategy,'mechanical');
  const strategy={...metadata,executor:'gap' as const};
  const signal='2026-12-09',day='2026-12-10';
  const cases:FundHistoryCases={format:1,scenarios:[
    {kind:'entry',date:signal,code:'000001.SZ'},
    {kind:'skip',date:day,code:'000002.SZ'},
    {kind:'exit',date:day,code:'000001.SZ',heldFromSignal:signal},
    {kind:'missing',date:day,code:'000003.SZ'},
  ]};
  function board(date:string,adjusted:number):StrategyDiagnosis{
    const first=date===signal;
    return {date,version:'v1',coverage:{valid:3,expected:3,status:'complete'},
      criteria:[{stage:'买入',label:'入场条件'}],stocks:[0,1,2].map(index=>({
        code:'00000'+String(index+1)+'.SZ',name:'样例',round:0,price:adjusted,change:0,gap:0,volumeRatio:1,
        events:first&&index===0?['可买入']:[],evidence:{adjusted,factor:1,anchor:9},
        conditionValues:[[index===2?null:first&&index===0,null,null]],
      }))};
  }
  const recreate=(_signal:unknown,stock:StrategyDiagnosis['stocks'][number])=>({age:1,matchedAt:day+'T01:30:10.000Z',
    openingHash:'a'.repeat(64),position:{code:stock.code,name:stock.name,shares:100,cost:1005,close:10,
      factor:1,bought:day,entry:stock.evidence,entryPrice:10,trend:'新建仓'}});
  const load=async(date:string)=>board(date,date===signal?10:8);
  const results=await verifyFundHistoryCases(strategy,cases,load,recreate);
  expect(results[2]?.positionExit).toMatchObject({reason:'收盘补完信号缺口',holdingSessions:1,shares:100,price:10});
  await expect(verifyFundHistoryCases(strategy,cases,load)).rejects.toThrow('历史入场信号');
  await expect(verifyFundHistoryCases(strategy,cases,async date=>board(date,10),recreate)).rejects.toThrow('未触发退出');
});

it('reconstructs a wave holding from the original fill even when its signal has no generic evidence field',async()=>{
  const metadata=withoutField(packageFixture().strategy,'mechanical');
  const strategy={...metadata,executor:'zhushenglang' as const};
  const signal='2026-12-09',date='2026-12-10',code='000001.SZ';
  const cases:FundHistoryCases={format:1,scenarios:[
    {kind:'entry',date:signal,code},
    {kind:'skip',date,code:'000002.SZ'},
    {kind:'exit',date,code,heldFromSignal:signal},
    {kind:'missing',date,code:'000003.SZ'},
  ]};
  const loadWave=async (day:string):Promise<WaveDay>=>({date:day,version:'zhushenglang-v1',generated:day+'T08:00:00.000Z',
    coverage:{status:'complete',valid:3,expected:3},picks:[],stocks:[code,'000002.SZ','000003.SZ'].map((symbol,i)=>({
      code:symbol,name:symbol,price:i===2?null:10,round:1,change:0,gap:0,volumeRatio:1,
      events:i===0?(day===signal?['启动']:['主升浪移出']):[],
    }))});
  const archive=(time:string,price:number,book:boolean)=>({source:'Chives 数据站 market_quote',at:date+'T01:30:'+time+'Z',
    quotes:[{code,quote_time:date+'T01:30:'+time+'Z',price,prev_close:10,limit_up:11,limit_down:9,
      volume_shares:10_000,...(book?{order_book:fixtureBook(price,100)}:{})}]});
  const early=archive('01',10,false),ready=archive('10',10,true);
  const replay=(records:ReturnType<typeof archive>[])=>replayInstallHistoryCases({strategy,cases,loadWave,
    repoRoot:'unused',daily:'unused',closedDates:[signal,date],opening:()=>records});
  const report=await replay([ready,early]);
  expect(report[2]?.positionExit).toMatchObject({reason:'主升浪移出',matchedAt:'2026-12-10T01:30:10.000Z',
    shares:100,price:10,holdingSessions:1,openingHash:expect.stringMatching(/^[0-9a-f]{64}$/)});
  await expect(replay([early])).rejects.toThrow('开盘窗口缺少此股的有效原始盘口');
  const atLimit=archive('01',11,true);
  expect((await replay([atLimit,ready]))[2]?.positionExit).toMatchObject({price:11,matchedAt:'2026-12-10T01:30:01.000Z'});
  atLimit.quotes[0]!.order_book!.asks=[];
  await expect(replay([atLimit,ready])).rejects.toThrow('涨停无法买入');
});

it('cleans only the same request’s incomplete staging directory and preserves an archived identity',()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-install-retry-'));
  try{
    const pkg=packageFixture(),requestId=randomUUID();
    const directory=join(root,'bots');
    const incomplete=join(directory,'_fund-install-'+requestId);
    const other=join(directory,'_fund-install-'+randomUUID());
    mkdirSync(incomplete,{recursive:true});
    mkdirSync(other);
    writeFileSync(join(incomplete,'identity.json'),'{');
    writeFileSync(join(other,'draft.txt'),'其他请求');
    const context={installationRoot:root,ownerId:null,reservedIds:[],reservedNames:[],now:new Date()};
    const request={requestId,package:pkg};
    expect(installedFundIds(root)).toEqual([]);
    expect(previewFundPackage(request,context)).toMatchObject({id:pkg.id,existing:false});
    expect(existsSync(incomplete)).toBe(true);
    const installed=existingFund(request,context);
    expect(existsSync(incomplete)).toBe(false);
    expect(readFileSync(join(other,'draft.txt'),'utf8')).toBe('其他请求');
    const fund=readInstalledFund(root,installed.id);
    const account=new WaveFund(root,root,installed.id,fund.strategy.id,true,fund.strategy,installed.accountId,fund.paths.fund);
    account.change('archive',context.now);
    const ledger=join(fund.paths.fund,'account.json');
    const bytes=readFileSync(ledger);
    expect(existingFund(request,context)).toEqual(installed);
    expect(()=>existingFund({...request,requestId:randomUUID()},context)).toThrow('中文名');
    const otherId=existingFund({...request,requestId:randomUUID(),name:'踏浪者'},context);
    expect(otherId.id).toBe(pkg.id+'2');
    expect(readFileSync(ledger)).toEqual(bytes);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('materializes the declared video and serves only validated local bytes with range support',async()=>{
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,testConfig}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-fund-video-'));
  const app=createApp({config:testConfig(root),startSchedulers:false});
  const url=await listen(app.server),entries='/api/settings/desk/';
  const bytes=Buffer.concat([Buffer.from('0000ftyp'),Buffer.alloc(32)]);
  const pkg={...packageFixture(),introVideo:{type:'video/mp4',data:bytes.toString('base64')}};
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const post=(input:unknown)=>fetch(url+entries+'fund-bot-install',{method:'POST',headers,
    body:JSON.stringify({requestId:randomUUID(),package:input})});
  try{
    expect((await post({...pkg,introVideo:{type:'video/mp4',data:'aGVsbG8gd29ybGQh'}})).status).toBe(400);
    expect(app.registry.get(pkg.id)).toBeUndefined();
    const response=await post(pkg);
    expect(response.status,await response.text()).toBe(200);
    const asset=join(fundBotPaths(root,pkg.id).root,'assets','introduction.mp4');
    expect(readFileSync(asset)).toEqual(bytes);
    const route=url+'/api/bots/'+pkg.id+'/intro-video';
    const start=await fetch(route,{headers:{Range:'bytes=4-7'}});
    expect(start.status).toBe(206);
    expect(start.headers.get('Content-Range')).toBe('bytes 4-7/40');
    expect(await start.text()).toBe('ftyp');
    const head=await fetch(route,{method:'HEAD'});
    expect(head.headers.get('Content-Type')).toBe('video/mp4');
    expect(head.headers.get('Content-Length')).toBe('40');
    expect((await fetch(route,{headers:{Range:'bytes=44-'}})).status).toBe(416);
    expect((await fetch(route,{headers:{'x-chives-market-origin':'1'}})).status).toBe(403);
    const preview=await fetch(url+entries+'fund-bot-export-preview?botId='+pkg.id,{headers}).then(r=>r.json());
    expect(preview.contents.package.introVideo).toEqual({type:pkg.introVideo.type,bytes:40});
    const exported=await fetch(url+entries+'fund-bot-export?botId='+pkg.id+'&digest='+preview.digest,{headers}).then(r=>r.json());
    expect(exported.package.introVideo).toEqual(pkg.introVideo);
    writeFileSync(asset,'tampered');
    expect((await fetch(route)).status).toBe(409);
    expect(app.registry.get(pkg.id)).toBeDefined();
  }finally{app.sse.closeAll();await closeServer(app.server);await app.close();rmSync(root,{recursive:true,force:true});}
});

it('validates native thresholds against the declared executor and pins the ledger to the chosen values',()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-native-fund-'));
  try {
    const pkg=withoutField(packageFixture(),'ruleCases');
    const metadata=withoutField(pkg.strategy,'mechanical');
    const strategy={...metadata,executor:'turtle',nativeParameters:{watchFraction:.97}};
    const context={installationRoot:root,ownerId:null,reservedNames:[],reservedIds:[],now:new Date()};
    for(const nativeParameters of [{watchFraction:.5},{volumeRatio:3},{watchFraction:.97,foreign:1}]){
      expect(()=>existingFund({requestId:randomUUID(),package:{...pkg,strategy:{...strategy,nativeParameters}}},context))
        .toThrow('nativeParameters');
    }
    const native=fundPackageSchema.parse({...pkg,strategy});
    expect(()=>existingFund({requestId:randomUUID(),package:native},context)).toThrow('可运行策略案例');
    const source={id:native.id,publisherId:'chives',release:native.release,digest:fundPackageDigest(native)};
    const identity=existingFund({requestId:randomUUID(),package:native},
      {...context,provenance:{origin:source,parent:source}});
    const paths=fundBotPaths(root,identity.id);
    const installed=JSON.parse(readFileSync(join(paths.strategy,'strategy.json'),'utf8'));
    expect(installed).toMatchObject({id:identity.id,executor:'turtle',nativeParameters:{watchFraction:.97}});
    const account=new WaveFund(root,root,identity.id,identity.id,true,installed,identity.accountId,paths.fund);
    expect(account.report()).toMatchObject({status:'running',id:identity.accountId});
    expect(account.usageIdentity().version).toMatch(/\/executor-turtle-v1\/rules-[a-f0-9]{64}\/model-v2$/);
    const changed={...installed,nativeParameters:{watchFraction:.99}};
    const incompatible=new WaveFund(root,root,identity.id,identity.id,true,changed,identity.accountId,paths.fund);
    expect(incompatible.active).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it.each([false,true])('approves only covered rule comparisons and reconciles activation (limits only %s)',async limitsOnly=>{
  const root=mkdtempSync(join(tmpdir(),'chives-rule-approval-'));
  try{
    const calendar=['2026-12-09','2026-12-10','2026-12-11','2026-12-14'];
    const at=(index:number,time:string)=>new Date(calendar[index]+'T'+time+':00+08:00');
    const daily=join(root,'daily.sqlite');
    const db=new DatabaseSync(daily);
    db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
    for(const date of calendar)db.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run('600000.SH',date);
    db.close();
    const pkg=packageFixture();
    const identity=existingFund({requestId:randomUUID(),package:pkg},{
      installationRoot:root,ownerId:null,reservedIds:[],reservedNames:[],now:at(1,'09:01'),
    });
    const fund=readInstalledFund(root,identity.id);
    const execution={maxSinglePct:12,maxTotalPct:60,maxPositions:5};
    const revision=fund.revisions.propose({base:fund.activeDigest,reason:limitsOnly?'补设仓位上限':'延长评估窗口',
      changes:{strategy:{...pkg.strategy,...(limitsOnly?{execution}:{mechanical:{...pkg.strategy.mechanical,maxHoldingSessions:8}})}}},at(1,'16:01'));
    const next=fund.configuration(revision.package);
    const board=(date:string)=>({date,generated:date,version:identity.id+'-v1',picks:[],stocks:[],
      coverage:{expected:1,valid:1,status:'complete' as const}});
    const replay=(configuration:typeof next,missing:boolean)=>replayFund({
      configuration,calendar,from:calendar[0]!,through:calendar[1]!,daily,strategy:identity.id,
      opening:()=>undefined,
      load:async date=>missing&&date===calendar[1]?undefined:{board:board(date),origin:'reconstructed'},
    });
    const [baseline,proposal,incomplete]=await Promise.all([replay(fund.strategy,false),replay(next,false),replay(next,true)]);
    const save=(result:typeof proposal)=>fund.revisions.saveReplay(revision.id,calendar[0]!,calendar[1]!,
      {baseline,proposal:result},at(1,'16:02'));
    expect(()=>approveInstalledFundRules(fund,revision.id,save(incomplete).receipt,at(1,'16:03'))).toThrow('隔离回放');
    const fixtureOnly={...proposal,observations:proposal.observations.map(row=>({...row,origin:'fixture' as const,planned:1}))};
    expect(()=>approveInstalledFundRules(fund,revision.id,save(fixtureOnly).receipt,at(1,'16:03'))).toThrow('隔离回放');
    const suppliedOnly={...proposal,observations:proposal.observations.map(row=>({...row,origin:'supplied' as const,planned:1}))};
    expect(save(suppliedOnly).readyForApproval).toBe(false);
    const differentPrices={...proposal,checks:proposal.checks.map(row=>({...row,valuationHash:'f'.repeat(64)}))};
    expect(save(differentPrices).readyForApproval).toBe(false);
    const conflictingClose=fund.revisions.saveReplay(revision.id,calendar[0]!,calendar[1]!,{
      baseline,proposal,valuationIssues:[{date:calendar[0]!,reason:'原始估值档案摘要不符'}],
    },at(1,'16:02'));
    expect(conflictingClose).toMatchObject({readyForApproval:false,approvalIssue:expect.stringContaining('原始估值档案摘要不符')});
    expect(()=>approveInstalledFundRules(fund,revision.id,conflictingClose.receipt,at(1,'16:03'))).toThrow('原始估值档案摘要不符');
    const differentOpening={...proposal,observations:proposal.observations.map(row=>({...row,openingHash:'f'.repeat(64)}))};
    expect(save(differentOpening).readyForApproval).toBe(false);
    const decision={date:calendar[1]!,reference:calendar[0]!,asOf:at(1,'09:29').toISOString(),
      status:'partial' as const,orders:0,source:'reconstructed' as const};
    expect(save({...proposal,earningsChecks:[{...decision,decisionComplete:false}]}).readyForApproval).toBe(false);
    expect(save({...proposal,earningsChecks:[{...decision,decisionComplete:true}]}).readyForApproval).toBe(true);
    const accepted=save(proposal);
    expect(accepted.status).toBe('partial');
    expect(approveInstalledFundRules(fund,revision.id,accepted.receipt,at(1,'16:03'))).toMatchObject({status:'scheduled'});
    expect(()=>fund.revisions.dismiss(revision.id,at(1,'16:04'))).toThrow('已批准的提案不能关闭');
    expect(readInstalledFund(root,identity.id).activeDigest).toBe(fund.activeDigest);
    const account=new WaveFund(root,root,identity.id,identity.id,true,fund.strategy,identity.accountId,fund.paths.fund);
    await account.tick(()=>at(1,'16:00'),calendar,async date=>board(date),daily,async()=>[],async()=>[]);
    expect(applyScheduledFundRules(fund,account,calendar,at(1,'16:04'))).toBe(false);

    // The process stops after committing the ledger but before publishing the version chain.
    account.activateRules(fund.strategy,next,calendar[2]!,calendar,accepted.receipt,at(2,'08:30'));
    expect(fund.revisions.scheduled()?.id).toBe(revision.id);
    const reopened=readInstalledFund(root,identity.id);
    expect(reopened.activeDigest).toBe(revision.digest);
    expect(JSON.parse(readFileSync(join(reopened.paths.strategy,'strategy.json'),'utf8'))).toEqual(reopened.strategy);
    expect(readFileSync(join(reopened.paths.strategy,'workbench.json'),'utf8')).toBe(planText(reopened.strategy));
    expect(readFileSync(join(reopened.paths.strategy,'strategy.md'),'utf8')).toContain('当前生效的交易规则');
    expect(reopened.revisions.scheduled()).toBeUndefined();
    expect(reopened.revisions.history()).toEqual([expect.objectContaining({receipt:accepted.receipt,effectiveDay:calendar[2]})]);
    const restarted=new WaveFund(root,root,identity.id,identity.id,true,reopened.strategy,identity.accountId,fund.paths.fund);
    expect(restarted.report()).toMatchObject({id:identity.accountId,days:1,status:'running'});
    expect(applyScheduledFundRules(reopened,restarted,calendar,at(2,'08:31'))).toBe(false);

    if(limitsOnly){
      expect(reopened.strategy.execution).toEqual(execution);
      expect(()=>reopened.revisions.propose({base:reopened.activeDigest,reason:'清空上限',
        changes:{strategy:pkg.strategy}},at(2,'16:01'))).toThrow('不能移除');
      expect(()=>reopened.revisions.rollback(null,at(2,'16:05'))).toThrow('不能移除');
      return;
    }
    const rollback=reopened.revisions.rollback(null,at(2,'16:05'));
    const rollbackReport=reopened.revisions.saveReplay(rollback.id,calendar[0]!,calendar[1]!,
      {baseline:proposal,proposal:baseline},at(2,'16:06'));
    approveInstalledFundRules(reopened,rollback.id,rollbackReport.receipt,at(2,'16:07'));
    await restarted.tick(()=>at(2,'16:00'),calendar,async date=>board(date),daily,async()=>[],async()=>[]);
    expect(applyScheduledFundRules(reopened,restarted,calendar,at(3,'08:30'))).toBe(true);
    expect(readInstalledFund(root,identity.id).activeDigest).toBe(fund.activeDigest);
    expect(restarted.report()).toMatchObject({id:identity.accountId,days:2,status:'running'});
    const autonomous=reopened.revisions.propose({base:fund.activeDigest,reason:'结合复盘检查持仓期限',
      changes:{strategy:revision.package.strategy}},at(3,'16:00'),{
      kind:'settlement-review',from:calendar[0]!,through:calendar[1]!,evidence:'a'.repeat(64),
    });
    const overlap=reopened.revisions.saveReplay(autonomous.id,calendar[0]!,calendar[1]!,
      {baseline,proposal},at(3,'16:01'));
    expect(overlap).toMatchObject({readyForApproval:false,approvalIssue:'自主复盘提案须用观察窗之后的独立交易日回放。'});
    expect(()=>approveInstalledFundRules(readInstalledFund(root,identity.id),autonomous.id,overlap.receipt,at(3,'16:02')))
      .toThrow('独立交易日');
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('registers and activates through the local API, then reopens the same identity after restart', async()=>{
  const { createApp }=await import('../src/app.js');
  const { closeServer,listen,repoRoot,testConfig,officialFixtureBots }=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-install-api-'));
  const config={...testConfig(root),botsDir:officialFixtureBots()};
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const request={requestId:randomUUID(),package:packageFixture()};
  const app=createApp({config,startSchedulers:false});
  const base=await listen(app.server);
  let identity:ReturnType<typeof installFundPackage>&{fullId:string|null};
  try {
    const post=(body:unknown,preview=false)=>fetch(base+'/api/settings/desk/fund-bot-install'+(preview?'-preview':''),{
      method:'POST',headers,body:JSON.stringify(body),
    });
    const templates=base+'/api/settings/desk/fund-bot-install-template?kind=';
    const port=new URL(base).port;
    for(const kind of ['single','composite']){
      const fetched=await fetch(templates+kind,{headers});
      expect(fetched.status).toBe(200);
      const draft=await fetched.json();
      const {stdout}=await promisify(execFile)(process.execPath,[join(repoRoot,'scripts/fund-bot-create.mjs'),'--template',kind,port]);
      const intended=JSON.parse(stdout);
      expect(intended.package).toEqual(draft);
      const minimum=kind==='single'?2000:3000;
      expect(fundPackageSchema.safeParse({...draft,introduction:request.package.introduction,guide:'甲'.repeat(minimum)}).success)
        .toBe(true);
      // A downloaded blank template is a draft and may not activate a Bot.
      expect((await post(intended,true)).status).toBe(400);
    }
    expect((await fetch(templates+'unknown',{headers})).status).toBe(400);
    const denied=await post({...request,ownerId:'chives'});
    expect(denied.status).toBe(400);
    const preflight=await post(request,true);
    expect(preflight.status).toBe(200);
    expect(await preflight.json()).toMatchObject({id:'breakout_fund',name:'寻势者',existing:false,
      ruleCases:['entry','skip','exit','missing'].map(kind=>({kind,passed:true}))});
    expect(app.registry.get('breakout_fund')).toBeUndefined();
    expect(existsSync(fundBotPaths(root,'breakout_fund').root)).toBe(false);
    expect((await post({...request,ownerId:'chives'},true)).status).toBe(400);
    const premature=await globalThis.fetch(base+'/api/settings/desk/fund-bot-install',{method:'POST',headers,body:JSON.stringify(request)});
    expect(premature.status).toBe(409);
    expect(app.registry.get('breakout_fund')).toBeUndefined();
    const response=await post(request);
    const result=await response.json();
    expect(response.status,result?.message).toBe(200);
    identity=result;
    expect(identity).toMatchObject({id:'breakout_fund',ownerId:null,fullId:null});
    expect(await (await post(request)).json()).toEqual(identity);
    expect(await (await post(request,true)).json()).toMatchObject({id:identity.id,existing:true});
    expect(app.registry.isHired(identity.id)).toBe(true);
    expect(existsSync(join(fundBotPaths(root,identity.id).root,'skills','daily-review','SKILL.md'))).toBe(true);
    const casesPath=join(fundBotPaths(root,identity.id).strategy,'tests');
    expect(JSON.parse(readFileSync(join(casesPath,'cases.json'),'utf8'))).toEqual(request.package.ruleCases);
    expect(JSON.parse(readFileSync(join(casesPath,'receipt.json'),'utf8'))).toMatchObject({packageDigest:identity.packageDigest});
    const bots=await (await fetch(base+'/api/bots')).json();
    expect(bots).toContainEqual(expect.objectContaining({id:identity.id,type:'fund',hired:true,fundNetAssetValue:1}));
    const card=join(fundBotPaths(root,identity.id).root,'cards','performance.json');
    writeFileSync(card,JSON.stringify({format:1,defaultPeriod:'近1月'}));
    const repair=await fetch(base+'/api/settings/desk/fund-bot-repair',{
      method:'POST',headers,body:JSON.stringify({id:identity.id}),
    });
    expect(repair.status).toBe(200);
    const refreshed=await (await fetch(base+'/api/bots')).json();
    expect(refreshed).toContainEqual(expect.objectContaining({id:identity.id,
      fundCards:{profileTab:'memory',performancePeriod:'近1月',boardStage:'watch'}}));
    const strategies=await (await fetch(base+'/api/settings/desk/strategy-catalog',{headers})).json();
    expect(strategies).toContainEqual(expect.objectContaining({id:identity.id,botId:identity.id}));
    const ledger=await fetch(base+'/api/settings/desk/funds/'+identity.id,{headers});
    expect(await ledger.json()).toMatchObject({id:identity.accountId,initial:1_000_000,status:'running'});
    const usagePath=base+'/api/settings/desk/fund-bot-usage?botId='+identity.id;
    const budget={enabled:false,dailyCalls:0,monthlyCalls:0};
    const usage=await fetch(usagePath,{method:'PUT',headers,body:JSON.stringify(budget)});
    expect(usage.status).toBe(200);
    expect(await usage.json()).toEqual({budget,calls:{daily:0,monthly:0},events:[],estimatedFee:null});
    expect(await (await fetch(usagePath,{headers})).json()).toMatchObject({budget});
    expect(await (await fetch(base+'/api/settings/desk/funds/'+identity.id,{headers})).json())
      .toMatchObject({id:identity.accountId,initial:1_000_000,status:'running'});
    const ledgerPath=join(fundBotPaths(root,identity.id).fund,'account.json');
    const before=readFileSync(ledgerPath);
    const revisionPath=base+'/api/settings/desk/fund-bot-revisions?botId='+identity.id;
    const revision=(body:unknown)=>fetch(revisionPath,{headers,method:'POST',body:JSON.stringify(body)});
    const task=app.store.tasks.create({botId:identity.id,startedAt:new Date().toISOString()});
    const source=app.store.messages.append({id:randomUUID(),botId:identity.id,taskId:task.id,role:'user',kind:'text',
      content:'请把机械策略的最长持仓调整为八个交易日。',createdAt:new Date().toISOString()});
    const internal=(body:unknown,depth=0,botId=identity.id)=>fetch(base+'/api/internal/fund/revision',{
      method:'POST',headers:{...headers,Authorization:'Bearer '+app.sessions.issue({botId,taskId:task.id,depth})},
      body:JSON.stringify(body),
    });
    const read=await internal({action:'read'});
    expect(read.status).toBe(200);
    const current=await read.json();
    const chatProposal={action:'propose',base:current.base,quote:source.content,reason:'按用户原话提议最长持仓',
      edits:{mechanical:{...current.strategy.mechanical,maxHoldingSessions:8}}};
    expect((await internal(chatProposal,1)).status).toBe(403);
    expect((await internal(chatProposal,0,'advisor')).status).toBe(403);
    expect((await internal({...chatProposal,quote:'并非本轮用户提出的调整'})).status).toBe(403);
    expect((await internal({...chatProposal,edits:{trade:{code:'600000.SH',side:'买入'}}})).status).toBe(400);
    expect((await internal({action:'approve'})).status).toBe(400);
    const chatResponse=await internal(chatProposal);
    expect(chatResponse.status,await chatResponse.clone().text()).toBe(200);
    const chatDraft=await chatResponse.json();
    expect(await (await internal(chatProposal)).json()).toEqual(chatDraft);
    expect(await (await fetch(revisionPath+'&proposal='+chatDraft.id,{headers})).json()).toMatchObject({
      source:{kind:'conversation',taskId:task.id,messageId:source.id},package:{strategy:{mechanical:{maxHoldingSessions:8}}},
    });
    expect((await revision({action:'approve',id:chatDraft.id})).status).toBe(409);
    expect(readFileSync(ledgerPath)).toEqual(before);
    const revisionState=await (await fetch(revisionPath,{headers})).json();
    const propose=(changes:unknown)=>revision({action:'propose',
      proposal:{base:revisionState.digest,reason:'明确说明信号对照方式',changes}});
    const draftResponse=await propose({persona:'观察趋势时逐项解释信号。'});
    const draft=await draftResponse.json();
    expect(draftResponse.status,JSON.stringify(draft)).toBe(200);
    expect(app.registry.roleText(identity.id)).toBe(packageFixture().persona);
    const conflicting=await (await propose({duties:'备选职责'})).json();
    expect((await revision({action:'approve',id:draft.id})).status).toBe(200);
    expect((await revision({action:'approve',id:draft.id})).status).toBe(200);
    expect((await revision({action:'approve',id:conflicting.id})).status).toBe(409);
    expect(app.registry.roleText(identity.id)).toBe('观察趋势时逐项解释信号。');
    const exportPath=base+'/api/settings/desk/fund-bot-export';
    const query='?botId='+identity.id;
    const oldPreview=await (await fetch(exportPath+'-preview'+query,{headers})).json();
    expect(oldPreview.contents.package.persona).toBe('观察趋势时逐项解释信号。');
    const rollback=await (await revision({action:'rollback',target:null})).json();
    expect((await revision({action:'approve',id:rollback.id})).status).toBe(200);
    expect(app.registry.roleText(identity.id)).toBe(packageFixture().persona);
    expect(readFileSync(ledgerPath)).toEqual(before);
    const history=await (await fetch(revisionPath,{headers})).json();
    expect(history.revisions.map((row:{id:string})=>row.id)).toEqual([draft.id,rollback.id]);
    expect((await fetch(exportPath+query+'&digest='+oldPreview.digest,{headers})).status).toBe(409);
    expect((await fetch(exportPath+query,{headers})).status).toBe(409);
    const preview=await (await fetch(exportPath+'-preview'+query,{headers})).json();
    const exportResponse=await fetch(exportPath+query+'&digest='+preview.digest,{headers});
    expect(exportResponse.status).toBe(200);
    const exported=await exportResponse.json();
    expect(fundPackageSchema.parse(exported.package)).toEqual({...packageFixture(),
      cards:{profileTab:'memory',performancePeriod:'近1月',boardStage:'watch'}});
    expect(Object.keys(exported).sort()).toEqual(['format','lineage','package']);
    expect(JSON.stringify(exported)).not.toContain(identity.accountId);
    expect((await revision({action:'approve',id:conflicting.id})).status).toBe(409);
    const replacement=packageFixture().strategy;
    replacement.mechanical!.maxHoldingSessions=7;
    const ruleDraft=await (await propose({strategy:replacement})).json();
    expect((await revision({action:'approve',id:ruleDraft.id})).status).toBe(409);
    expect((await revision({action:'approve-rules',id:ruleDraft.id,receipt:'f'.repeat(64)})).status).toBe(409);
    expect(readFileSync(ledgerPath)).toEqual(before);

    const standard=packageFixture();
    const {mechanical,...common}=standard.strategy;
    const composite={version:'v1',components:[
      {id:'fast',label:'日线突破',weight:60,cadence:'daily',rule:mechanical},
      {id:'weekly',label:'周线确认',weight:40,cadence:'weekly',validSessions:2,rule:mechanical},
    ],buy:{mode:'weighted',points:70,matches:2},sell:{mode:'any'},veto:['fast']};
    const compositePackage={...standard,name:'双线潮',id:'confirmation_fund',ruleCases:retainedCaseFixture([
      '2026-12-04','2026-12-07','2026-12-08','2026-12-09',
    ]),
      strategy:{...common,id:'confirmation_case',botId:'confirmation_fund',name:'双线潮',composite}};
    const bad=await post({requestId:randomUUID(),package:{...compositePackage,
      strategy:{...compositePackage.strategy,composite:{...composite,veto:['missing']}}}});
    expect(bad.status).toBe(400);
    const shortGuide={requestId:randomUUID(),package:{...compositePackage,guide:'甲'.repeat(299)}};
    for(const preview of [true,false]){
      const rejected=await post(shortGuide,preview);
      expect(rejected.status).toBe(400);
      expect(await rejected.text()).toContain('至少需要 300 个汉字');
    }
    const combinedRequest={requestId:randomUUID(),package:compositePackage};
    const noDates=await post({...combinedRequest,package:{...compositePackage,ruleCases:caseFixture()}},true);
    expect(noDates.status).toBe(400);
    expect(await noDates.text()).toContain('须提供交易日日历');
    const previewCombined=await post(combinedRequest,true);
    expect(previewCombined.status,await previewCombined.clone().text()).toBe(200);
    const expectedCases=[
      {kind:'entry',entry:true,retained:[{date:'2026-12-04',age:1,eligible:true}]},
      {kind:'skip',entry:false,retained:[{cadence:'weekly',validSessions:2}]},
      {kind:'exit',exit:true,entry:false},
      {kind:'missing',missingEntryInput:true,entry:false,retained:[{eligible:null}]},
    ];
    expect((await previewCombined.json()).ruleCases).toMatchObject(expectedCases);
    const monthly=fundPackageSchema.parse({...compositePackage,ruleCases:retainedCaseFixture([
      '2026-11-30','2026-12-01','2026-12-02','2026-12-03',
    ]),strategy:{...compositePackage.strategy,composite:{...composite,
      components:[composite.components[0],{...composite.components[1],cadence:'monthly'}],
    }}});
    expect(verifyFundRuleCases(repoRoot,monthly.strategy,monthly.ruleCases!)).toMatchObject([
      {kind:'entry',retained:[{cadence:'monthly',date:'2026-11-30',age:1}]},
      {kind:'skip',retained:[{cadence:'monthly',validSessions:2}]},
      {kind:'exit',exit:true,entry:false},
      {kind:'missing',missingEntryInput:true},
    ]);
    const combined=await post(combinedRequest);
    expect(combined.status,await combined.clone().text()).toBe(200);
    const combinedIdentity=await combined.json();
    expect(combinedIdentity.accountId).not.toBe(identity.accountId);
    expect(app.registry.get('confirmation_fund')?.strategies).toEqual(['confirmation_fund']);
    const receipt=JSON.parse(readFileSync(join(root,'bots','confirmation_fund','strategy','tests','receipt.json'),'utf8'));
    expect(receipt).toMatchObject({packageDigest:combinedIdentity.packageDigest,results:expectedCases});
    const monthId='monthly_mix_fund',monthName='月频者';
    const monthCreation=await post({requestId:randomUUID(),package:{...monthly,id:monthId,name:monthName,
      strategy:{...monthly.strategy,id:'monthly_mix',botId:monthId,name:monthName}}});
    expect(monthCreation.status,await monthCreation.clone().text()).toBe(200);
    expect(app.registry.get(monthId)?.strategies).toEqual([monthId]);
    const monthReceipt=JSON.parse(readFileSync(join(root,'bots',monthId,'strategy','tests','receipt.json'),'utf8'));
    expect(monthReceipt.results[0].retained).toMatchObject([{date:'2026-11-30',age:1}]);

  } finally {
    app.sse.closeAll();await closeServer(app.server);await app.close();
  }
  const restarted=createApp({config,startSchedulers:false});
  try {
    expect(restarted.registry.isHired(identity.id)).toBe(true);
    expect(restarted.registry.get(identity.id)?.strategies).toEqual([identity.id]);
    expect(restarted.registry.isHired('confirmation_fund')).toBe(true);
    const {fullId,...persisted}=identity;
    expect(fullId).toBeNull();
    expect(JSON.parse(readFileSync(fundBotPaths(root,identity.id).identity,'utf8'))).toEqual(persisted);
  } finally {
    await restarted.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('binds an offline Bot once using the host registration receipt and preserves its original creation request',async()=>{
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,testConfig,officialFixtureBots}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-fund-owner-'));
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const config={...testConfig(root),botsDir:officialFixtureBots()};
  let mode:'conflict'|'official'|'success'='conflict';
  let calls=0;
  const receiptId=randomUUID();
  const app=createApp({config,startSchedulers:false,fundOwner:{claim:async ({fundId,instanceId})=>{
    calls++;
    if(mode==='conflict')throw Error('平台已有同名 Bot');
    return {ownerId:mode==='official'?'chives':'registered_owner',receiptId,instanceId,fundId};
  }}});
  const main=await listen(app.server);
  try{
    const pkg=packageFixture(),request={requestId:randomUUID(),package:pkg};
    const post=(route:string,data:unknown)=>fetch(main+'/api/settings/desk/'+route,{
      method:'POST',headers,body:JSON.stringify(data),
    });
    const created=await (await post('fund-bot-install',request)).json();
    expect(created.fullId).toBeNull();
    const account=join(fundBotPaths(root,pkg.id).fund,'account.json');
    const before=readFileSync(account);
    const bind=(body:unknown={id:pkg.id})=>post('fund-bot-owner',body);
    expect((await bind({id:pkg.id,ownerId:'chives'})).status).toBe(400);
    expect((await bind()).status).toBe(409);
    expect(readInstalledFund(root,pkg.id).identity.ownerId).toBeNull();
    mode='official';
    expect((await bind()).status).toBe(409);
    mode='success';
    const updated=await bind();
    expect(updated.status,await updated.clone().text()).toBe(200);
    const bound=await updated.json();
    expect(bound).toMatchObject({instanceId:created.instanceId,accountId:created.accountId,requestId:request.requestId,
      fullId:pkg.id+'@registered_owner',ownerBinding:{receiptId,ownerId:'registered_owner'}});
    expect(await (await bind()).json()).toEqual(bound);
    expect(calls).toBe(3);
    expect(await (await post('fund-bot-install',request)).json()).toEqual(bound);
    expect(await (await post('fund-bot-install-preview',request)).json()).toMatchObject({fullId:bound.fullId,existing:true});
    const profile=await (await fetch(main+'/api/bots/'+pkg.id+'/profile')).json();
    expect(profile.fundIdentity.fullId).toBe(bound.fullId);
    expect(readFileSync(account)).toEqual(before);
  }finally{
    app.sse.closeAll();await closeServer(app.server);await app.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('each official strategy installs into a new identity with its original executor',async()=>{
  const {fundCatalog}=await import('../src/strategies/catalog.js');
  const {readInstalledFund}=await import('../src/bots/fund-install.js');
  const {repoRoot}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-20-executors-'));
  try{
    const template=withoutField(packageFixture(),'ruleCases');
    const specs=fundCatalog(repoRoot);
    expect(specs).toHaveLength(20);
    const context={installationRoot:root,ownerId:'xiongxiang',reservedIds:specs.map(spec=>spec.botId),
      reservedNames:[],now:new Date('2026-12-10T10:00:00Z')};
    const accounts=new Set<string>();
    for(const spec of specs){
      const pkg=fundPackageSchema.parse({...template,id:spec.botId,name:spec.name,strategy:spec});
      const source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:fundPackageDigest(pkg)};
      const identity=existingFund({requestId:randomUUID(),package:pkg},
        {...context,provenance:{origin:source,parent:source}});
      expect(identity.id).toBe(spec.botId+'2');
      const installed=readInstalledFund(root,identity.id);
      expect(installed.strategy).toMatchObject({id:identity.id,executor:spec.id,cadence:spec.cadence});
      const account=new WaveFund(root,root,identity.id,identity.id,true,installed.strategy,identity.accountId,installed.paths.fund);
      expect(account.report()).toMatchObject({id:identity.accountId,initial:1_000_000,days:0,status:'running'});
      accounts.add(identity.accountId);
    }
    expect(accounts.size).toBe(20);
  }finally{rmSync(root,{recursive:true,force:true});}
},15_000); // All twenty instances are written and flushed to disk independently.

it('applies official authorship only in explicitly configured source development',async()=>{
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,testConfig,officialFixtureBots}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-fund-author-'));
  const app=createApp({config:{...testConfig(root),botsDir:officialFixtureBots(),developerFundAuthor:'chives'},
    startSchedulers:false});
  const base=await listen(app.server);
  const request={requestId:randomUUID(),package:packageFixture()};
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const post=(suffix:string)=>fetch(base+'/api/settings/desk/fund-bot-install'+suffix,{
    method:'POST',headers,body:JSON.stringify(request),
  });
  try{
    expect(await (await post('-preview')).json()).toMatchObject({ownerId:'chives',fullId:'breakout_fund@chives'});
    const response=await post('');
    const installed=await response.json();
    expect(response.status,JSON.stringify(installed)).toBe(200);
    expect(installed).toMatchObject({ownerId:'chives',fullId:'breakout_fund@chives'});
    const stored=JSON.parse(readFileSync(fundBotPaths(root,'breakout_fund').identity,'utf8'));
    expect(stored).toMatchObject({ownerId:'chives',accountId:installed.accountId});
    expect(stored).not.toHaveProperty('fullId');
  }finally{
    app.sse.closeAll();await closeServer(app.server);await app.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('retries activation after the installed files are committed and the scanner catalog cannot be written',async()=>{
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,testConfig,officialFixtureBots}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-fund-activation-retry-'));
  const config={...testConfig(root),botsDir:officialFixtureBots()};
  const app=createApp({config,startSchedulers:false});
  const base=await listen(app.server);
  const request={requestId:randomUUID(),package:packageFixture()};
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const post=()=>fetch(base+'/api/settings/desk/fund-bot-install',{
    method:'POST',headers,body:JSON.stringify(request),
  });
  const catalog=join(config.dataDir,'fund-strategy-catalog.json');
  try{
    mkdirSync(catalog);
    expect((await post()).status).toBe(500);
    expect(app.registry.get(request.package.id)).toBeUndefined();
    const paths=fundBotPaths(root,request.package.id);
    const persisted=JSON.parse(readFileSync(paths.identity,'utf8'));
    const ledger=join(paths.fund,'account.json');
    expect(existsSync(ledger)).toBe(true);
    rmdirSync(catalog);
    const retried=await Promise.all([post(),post()]);
    const identities=await Promise.all(retried.map(response=>response.json()));
    expect(retried.map(response=>response.status)).toEqual([200,200]);
    expect(identities).toEqual([expect.objectContaining(persisted),expect.objectContaining(persisted)]);
    expect(app.registry.isHired(request.package.id)).toBe(true);
    expect(installedFundIds(root)).toEqual([request.package.id]);
    const saved=readFileSync(ledger);
    const derived=join(paths.workspace,'经营记录.json');
    rmSync(derived);
    rmSync(catalog);
    const repaired=await fetch(base+'/api/settings/desk/fund-bot-repair',{method:'POST',headers,
      body:JSON.stringify({id:request.package.id})});
    expect(repaired.status,await repaired.clone().text()).toBe(200);
    expect(await repaired.json()).toMatchObject({identity:persisted,status:'running'});
    expect(readFileSync(derived,'utf8')).toContain(persisted.accountId);
    expect(readFileSync(catalog,'utf8')).toContain(request.package.id);
    expect(readFileSync(ledger)).toEqual(saved);
  }finally{
    app.sse.closeAll();await closeServer(app.server);await app.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('installs a verified market purchase over the normal HTTP service and retries delivery without double charges',async()=>{
  const {generateKeyPairSync,sign}=await import('node:crypto');
  const {FundMarket,fundReleaseSignatureInput}=await import('../src/bots/fund-market.js');
  const {SimulatedFundPayments}=await import('./fund-market-fixture.js');
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,repoRoot,testConfig,officialFixtureBots}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-market-install-'));
  const pkg=packageFixture();
  const source={id:pkg.id,publisherId:'creator',release:pkg.release,digest:fundPackageDigest(pkg)};
  const listing={offerId:'first_offer',pricingVersion:'p1',workId:'first_work',releaseId:'release_1',
    source,origin:source,name:pkg.name,summary:'市场简介',currency:'leekcoin' as const,amount:1000,creatorBps:6000,
    expires:'2027-01-01T00:00:00Z',rights:{use:true as const,modify:false,republish:false}};
  const free={...listing,offerId:'free_offer',amount:0};
  const paymentPath=join(root,'mock-wallet.sqlite');
  let payments=new SimulatedFundPayments(paymentPath,[listing,free]);
  payments.credit('buyer',1500);
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const signed={workId:listing.workId,releaseId:listing.releaseId,source,origin:source};
  const signature=sign(null,fundReleaseSignatureInput(signed),privateKey).toString('base64');
  let badPackage=true,offline=false;
  const market=new FundMarket({
    catalog:{list:async()=>{if(offline)throw Error('offline');return [listing,free];}},
    entitlements:{purchase:(request,owner,at)=>payments.purchase(request,owner,at)},
    packages:{download:async()=>({...signed,package:badPackage?{...pkg,guide:'文件被改动'}:pkg,signature})},
    trustedKey:publicKey,
  });
  const at=new Date('2026-12-10T10:00:00Z');
  const app=createApp({config:{...testConfig(root),botsDir:officialFixtureBots()},startSchedulers:false,
    now:()=>at,fundMarket:{service:market,ownerId:'buyer'}});
  const base=await listen(app.server);
  const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const endpoint=base+'/api/settings/desk/fund-market';
  const post=(body:unknown)=>fetch(endpoint,{headers,method:'POST',body:JSON.stringify(body)});
  try{
    const order={requestId:randomUUID(),offerId:listing.offerId,pricingVersion:listing.pricingVersion};
    const visible=await (await fetch(endpoint,{headers})).json();
    expect(visible.status).toBe('available');
    expect(visible.offers[0]).not.toHaveProperty('package');
    expect(visible.offers[0]).not.toHaveProperty('persona');
    offline=true;
    expect(await (await fetch(endpoint,{headers})).json()).toEqual({...visible,status:'offline'});
    expect((await post({...order,ownerId:'forged-user'})).status).toBe(409);
    expect((await post({...order,pricingVersion:'invalid'})).status).toBe(409);
    expect((await post(order)).status).toBe(409);
    expect(app.registry.get(pkg.id)).toBeUndefined();
    expect(payments.balance('buyer')).toBe(500);
    // Reopen the simulated wallet before retrying an already purchased release.
    payments.close();
    payments=new SimulatedFundPayments(paymentPath,[listing,free]);
    badPackage=false;
    const response=await post(order);
    const identity=await response.json();
    expect(response.status,JSON.stringify(identity)).toBe(200);
    expect(identity).toMatchObject({ownerId:'buyer',parent:source,
      market:{workId:listing.workId,releaseId:listing.releaseId,rights:listing.rights}});
    expect(await (await post(order)).json()).toEqual(identity);
    const edit=await fetch(base+'/api/settings/desk/fund-bot-revisions?botId='+identity.id,{
      headers,method:'POST',body:JSON.stringify({action:'rollback',target:null}),
    });
    expect(edit.status).toBe(403);
    const forbiddenExport=await fetch(base+'/api/settings/desk/fund-bot-export?botId='+identity.id,{headers});
    expect(forbiddenExport.status).toBe(403);
    expect((await fetch(base+'/api/settings/desk/fund-bot-export-preview?botId='+identity.id,{headers})).status).toBe(403);
    const orderFile=join(root,'free-order.json');
    writeFileSync(orderFile,JSON.stringify({requestId:randomUUID(),offerId:free.offerId,pricingVersion:free.pricingVersion,
      name:'追势客'}));
    const cloned=await promisify(execFile)(process.execPath,[
      join(repoRoot,'scripts/fund-bot-create.mjs'),'--clone',orderFile,new URL(base).port,
    ]);
    const review=JSON.parse(cloned.stdout).historyReview;
    expect(review.allowed).toBe(true);
    const confirmed=await promisify(execFile)(process.execPath,[join(repoRoot,'scripts/fund-bot-create.mjs'),'--clone',orderFile,new URL(base).port,'--reviewed='+review.receipt]);
    const gifted=JSON.parse(confirmed.stdout);
    expect(gifted).toMatchObject({id:pkg.id+'2',ownerId:'buyer',fullId:pkg.id+'2@buyer'});
    expect(gifted.accountId).not.toBe(identity.accountId);
    expect(payments.balance('buyer')).toBe(500);
    expect(payments.balance('creator')).toBe(600);
    expect(payments.balance('simulated-platform')).toBe(400);
    const draftOrder={...order,requestId:randomUUID()};
    payments.credit('buyer',1000);
    badPackage=true;
    expect((await post(draftOrder)).status).toBe(409);
    payments.refund(draftOrder.requestId);
    payments.refund(draftOrder.requestId);
    expect(payments.balance('buyer')).toBe(1500);
    expect(payments.balance('creator')).toBe(600);
    expect(payments.balance('simulated-platform')).toBe(400);
    expect((await post(draftOrder)).status).toBe(409);
  }finally{
    payments.close();app.sse.closeAll();await closeServer(app.server);await app.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('isolates same-name releases from distinct publishers and re-clones a revised package without private state',async()=>{
  const {generateKeyPairSync,sign}=await import('node:crypto');
  const {FundMarket,fundReleaseSignatureInput}=await import('../src/bots/fund-market.js');
  const {SimulatedFundPayments}=await import('./fund-market-fixture.js');
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,testConfig}=await import('./support.js');
  const root=mkdtempSync(join(tmpdir(),'chives-fund-market-forks-'));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  function release(publisherId:string,pkg:ReturnType<typeof packageFixture>,rootSource?:ReturnType<typeof releaseSource>){
    const source=releaseSource(publisherId,pkg);
    const workId='work_'+publisherId,releaseId='release_'+publisherId;
    const packet={workId,releaseId,source,origin:rootSource??source};
    return {offer:{...packet,offerId:workId,pricingVersion:'v1',name:pkg.name,summary:pkg.introduction,
      currency:'leekcoin' as const,amount:0,creatorBps:0,expires:'2027-01-01T00:00:00Z',
      rights:{use:true as const,modify:true,republish:true}},
    signed:{...packet,package:pkg,signature:sign(null,fundReleaseSignatureInput(packet),privateKey).toString('base64')}};
  }
  function releaseSource(publisherId:string,pkg:ReturnType<typeof packageFixture>){
    return {publisherId,id:pkg.id,release:pkg.release,digest:fundPackageDigest(pkg)};
  }
  const initial=packageFixture(),alternative=packageFixture();
  for(const pkg of [initial,alternative]){
    pkg.id='value_fund';
    pkg.strategy.botId=pkg.id;
  }
  alternative.strategy.mechanical!.buy[0]!.right=25;
  alternative.ruleCases=caseFixture(26);
  const offers=[release('chives',initial),release('xionglaoshi',alternative)];
  const quotes=offers.map(row=>row.offer);
  const payments=new SimulatedFundPayments(join(root,'wallet.sqlite'),quotes);
  const market=new FundMarket({catalog:{list:async()=>quotes},trustedKey:publicKey,
    entitlements:{purchase:(request,owner,at)=>payments.purchase(request,owner,at)},
    packages:{download:async approval=>offers.find(row=>row.offer.offerId===approval.offerId)?.signed}});
  const config=testConfig(root);
  const app=createApp({config:{...config,legacyFundTemplates:false,botsDir:join(config.repoRoot,'bots')},startSchedulers:false,
    now:()=>new Date('2026-12-10T10:00:00Z'),fundMarket:{service:market,ownerId:'xiongxiang'}});
  const base=await listen(app.server), headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
  const request=async(path:string,body?:unknown)=>{
    const response=await fetch(base+'/api/settings/desk/'+path,{headers,
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    const result=await response.json();
    expect(response.status,JSON.stringify(result)).toBe(200);
    return result;
  };
  const clone=(index:number,name?:string)=>request('fund-market',{requestId:randomUUID(),
    offerId:quotes[index]!.offerId,pricingVersion:'v1',...(name?{name}:{})});
  try{
    const first=await clone(0),second=await clone(1,'追势客');
    expect(first).toMatchObject({id:'value_fund',fullId:'value_fund@xiongxiang',parent:{publisherId:'chives'}});
    expect(second).toMatchObject({id:'value_fund2',fullId:'value_fund2@xiongxiang',parent:{publisherId:'xionglaoshi'}});
    expect(await request('funds/'+first.id)).toMatchObject({backtestAccuracyKey:null});
    expect(await request('funds/'+second.id)).toMatchObject({backtestAccuracyKey:null});
    const profile=await (await fetch(base+'/api/bots/'+second.id+'/profile')).json();
    expect(profile.fundIdentity).toEqual({fullId:second.fullId,origin:'value_fund@xionglaoshi',
      parent:'value_fund@xionglaoshi',release:'1.0.0',strategyVersion:'v1'});
    const meetingPost=async(path:string,body:unknown)=>{
      const response=await fetch(base+path,{method:'POST',headers:{...headers,'x-chives-meeting':'1'},body:JSON.stringify(body)});
      const value=await response.json();
      expect(response.ok,JSON.stringify(value)).toBe(true);
      return value.meeting;
    };
    const meeting=await meetingPost('/api/meetings',{});
    const invite='/api/meetings/'+meeting.id+'/invite';
    await meetingPost(invite,{bot:first.id});
    expect((await meetingPost(invite,{bot:second.id})).attendees).toEqual(['advisor',first.id,second.id]);
    expect((await meetingPost('/api/meetings/'+meeting.id+'/remove',{bot:second.id})).attendees)
      .toEqual(['advisor',first.id]);
    const at='2026-12-10T10:00:00Z';
    for(const identity of [first,second]){
      const task=app.store.tasks.create({botId:identity.id,startedAt:at});
      app.notifications.completed(task.id,identity.id,task.id,'独立实例验收',identity.id,null);
      const response=await fetch(base+'/api/notifications?botId='+identity.id);
      expect(await response.json()).toMatchObject([{botId:identity.id,taskId:task.id,body:identity.id}]);
    }
    const change=async(id:string,persona:string)=>{
      const path='fund-bot-revisions?botId='+id;
      const {digest}=await request(path);
      const draft=await request(path,{action:'propose',proposal:{base:digest,reason:'独立调整研判表达',changes:{persona}}});
      return request(path,{action:'approve',id:draft.id});
    };
    const firstPaths=fundBotPaths(root,first.id),secondPaths=fundBotPaths(root,second.id);
    for(const [identity,threshold] of [[first,11],[second,25]] as const){
      const {strategy}=readInstalledFund(root,identity.id);
      expect(strategy).toMatchObject({id:identity.id,botId:identity.id,mechanical:{buy:[{right:threshold}]}});
    }
    const accountBytes=readFileSync(join(firstPaths.fund,'account.json'));
    await change(first.id,'第一份只看趋势持续。');
    await change(second.id,'第二份先核对放量后的回落。');
    expect(app.registry.roleText(first.id)).toBe('第一份只看趋势持续。');
    expect(app.registry.roleText(second.id)).toBe('第二份先核对放量后的回落。');
    expect(readFileSync(join(firstPaths.fund,'account.json'))).toEqual(accountBytes);
    expect(readFileSync(join(firstPaths.workspace,'经营记录.json'),'utf8')).toContain(first.accountId);
    expect(readFileSync(join(secondPaths.workspace,'经营记录.json'),'utf8')).toContain(second.accountId);
    const query='?botId='+second.id;
    const beforeCards=await request('fund-bot-export-preview'+query);
    writeFileSync(join(secondPaths.root,'cards','profile.json'),JSON.stringify({format:1,defaultTab:'capabilities'}));
    writeFileSync(join(secondPaths.root,'cards','performance.json'),JSON.stringify({format:1,defaultPeriod:'近3月'}));
    writeFileSync(join(secondPaths.root,'cards','board.json'),JSON.stringify({format:1,defaultStage:'risk'}));
    expect((await fetch(base+'/api/settings/desk/fund-bot-export'+query+'&digest='+beforeCards.digest,{headers})).status).toBe(409);
    const preview=await request('fund-bot-export-preview'+query);
    const exported=await request('fund-bot-export'+query+'&digest='+preview.digest);
    expect(preview.contents).toEqual(exported);
    expect(exported.package.cards).toEqual({profileTab:'capabilities',performancePeriod:'近3月',boardStage:'risk'});
    expect(JSON.stringify(exported)).not.toContain(second.accountId);
    const republished=release('xiongxiang',fundPackageSchema.parse(exported.package),exported.lineage.origin);
    offers.push(republished);quotes.push(republished.offer);
    const third=await clone(2,'辨势者');
    expect(third).toMatchObject({id:'value_fund3',parent:{publisherId:'xiongxiang',id:'value_fund2'},
      origin:{publisherId:'xionglaoshi',id:'value_fund'}});
    const report=await request('funds/'+third.id);
    expect(report).toMatchObject({id:third.accountId,initial:1_000_000,days:2,trades:[]});
    expect(new Set([first.accountId,second.accountId,third.accountId]).size).toBe(3);
    expect(app.registry.roleText(third.id)).toBe('第二份先核对放量后的回落。');
    const {readFundCards}=await import('../src/bots/fund-instance-files.js');
    expect(readFundCards(fundBotPaths(root,third.id).root)).toEqual(exported.package.cards);
    expect(readFundCards(firstPaths.root)).toEqual(readFundCards());
  }finally{
    app.sse.closeAll();await closeServer(app.server);await app.close();payments.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('freezes a season snapshot apart from the personal account and records only forward advice',async()=>{
  const {prepareSeasonSnapshot,readSeasonSnapshot,appendSeasonAdvice}=await import('../src/strategies/fund-season.js');
  const {fundPackageDigest}=await import('../src/bots/fund-package.js');
  const root=mkdtempSync(join(tmpdir(),'chives-fund-season-'));
  try{
    const pkg=packageFixture(),at=new Date('2026-12-10T10:00:00Z');
    const personal=existingFund({requestId:randomUUID(),package:pkg},{
      installationRoot:root,ownerId:'buyer',reservedNames:[],reservedIds:[],now:at,
    });
    const personalLedger=join(fundBotPaths(root,personal.id).fund,'account.json');
    const before=readFileSync(personalLedger);
    const rules={seasonId:'winter',entryId:'entry_1',from:'2026-12-11',through:'2026-12-22',
      executionPolicy:'visible-book-v1',accountCurrency:'CNY',startingCapital:1_000_000};
    const snapshot=prepareSeasonSnapshot(root,rules,pkg,at);
    expect(snapshot.accountId).not.toBe(personal.accountId);
    expect(snapshot.packageDigest).toBe(fundPackageDigest(pkg));
    expect(()=>prepareSeasonSnapshot(root,rules,pkg,at)).toThrow('不可变');
    expect(()=>prepareSeasonSnapshot(root,{...rules,entryId:'../entry'},pkg,at)).toThrow();
    const current=readSeasonSnapshot(root,'winter','entry_1');
    expect(current.report).toMatchObject({id:snapshot.accountId,days:0,initial:1_000_000,trades:[]});
    expect(current.evidence).toMatchObject({scope:{kind:'season',seasonId:'winter',entryId:'entry_1'},verification:'local-unverified'});
    const advised={id:randomUUID(),received:'2026-12-11T02:00:00Z',decided:'2026-12-11T02:30:00Z',
      content:'提高筛选要求。',resolution:'accepted',revisionDigest:'a'.repeat(64),
      decisionId:randomUUID(),effectiveDay:'2026-12-14'};
    const calendar=['2026-12-11','2026-12-14','2026-12-15'];
    expect(()=>appendSeasonAdvice(root,'winter','entry_1',{...advised,effectiveDay:'2026-12-11'},calendar)).toThrow();
    expect(()=>appendSeasonAdvice(root,'winter','entry_1',{...advised,resolution:'rejected'},calendar)).toThrow();
    expect(appendSeasonAdvice(root,'winter','entry_1',advised,calendar)).toEqual(advised);
    expect(appendSeasonAdvice(root,'winter','entry_1',advised,calendar)).toEqual(advised);
    expect(()=>appendSeasonAdvice(root,'winter','entry_1',{...advised,content:'篡改已写入内容'},calendar)).toThrow();
    expect(readSeasonSnapshot(root,'winter','entry_1')).toEqual(current);
    expect(readFileSync(personalLedger)).toEqual(before);
    const wrongScope=new WaveFund(root,root,pkg.id,pkg.strategy.id,false,pkg.strategy,
      snapshot.accountId,join(root,'fund-season-snapshots','winter','entry_1','fund'));
    expect(()=>wrongScope.report()).toThrow();
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('moves installed instances into recovery when user data is reset, while keeping official files intact',async()=>{
  const {mkdirSync,readdirSync,writeFileSync}=await import('node:fs');
  const {resetWorkspaceIfUserDataIsMissing}=await import('../src/settings/reset-workspace.js');
  const root=mkdtempSync(join(tmpdir(),'chives-reset-funds-'));
  try{
    const identity=existingFund({requestId:randomUUID(),package:packageFixture()},{
      installationRoot:root,ownerId:null,reservedNames:[],reservedIds:[],now:new Date(),
    });
    const original=join(fundBotPaths(root,identity.id).fund,'account.json');
    const bytes=readFileSync(original);
    const advisor=join(root,'bots','advisor','bot.yaml');
    mkdirSync(join(root,'bots','advisor'),{recursive:true});
    writeFileSync(advisor,'fixture');
    resetWorkspaceIfUserDataIsMissing(join(root,'user-data'),join(root,'workspace'));
    expect(existsSync(original)).toBe(false);
    expect(readFileSync(advisor,'utf8')).toBe('fixture');
    const [backup]=readdirSync(join(root,'runtime'));
    expect(readFileSync(join(root,'runtime',backup!,'bots',identity.id,'fund','account.json'))).toEqual(bytes);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it.each(['conversation','settlement-review'] as const)('evolves custom rules after covered profitable validation for %s',async kind=>{
  const {hypothesis,rulesOnly,evolutionVerdict}=await import('../src/strategies/fund-evolution.js');
  const pkg=packageFixture(),mechanical=pkg.strategy.mechanical!;
  const strategy=withoutField(pkg.strategy,'mechanical');
  const composite=fundPackageSchema.parse({...pkg,strategy:{...strategy,composite:{version:'v1',components:[
    {id:'fast',label:'日线突破',weight:60,cadence:'daily',rule:mechanical},
    {id:'slow',label:'周线确认',weight:40,cadence:'weekly',rule:mechanical}],
    buy:{mode:'weighted',points:70,matches:2},sell:{mode:'any'},veto:[]}}});
  expect(hypothesis(composite,1)?.changes.strategy?.composite?.buy).toMatchObject({points:71});
  expect(hypothesis(pkg,1)?.changes.strategy?.mechanical?.rank.order).toBe('ascending');
  expect(rulesOnly(pkg,{...pkg,persona:'仅修改人格'})).toBe(false);
  const root=mkdtempSync(join(tmpdir(),'chives-evolution-'));
  try{
    const dates=Array.from({length:42},(_,i)=>new Date(Date.UTC(2026,8,1+i)).toISOString().slice(0,10));
    const now=new Date(dates[39]+'T16:00:00+08:00');
    const identity=existingFund({requestId:randomUUID(),package:pkg},{installationRoot:root,ownerId:null,reservedIds:[],reservedNames:[],now});
    const fund=readInstalledFund(root,identity.id);
    const run=(gain:number)=>({
      checks:dates.slice(0,40).map(date=>({date,priced:true,strategyData:true,decisionComplete:true,valuationHash:'f'.repeat(64)})),
      observations:dates.slice(1,40).map(date=>({date,planned:0,unquoted:0,origin:'missing'})),
      settledDays:40,requestedDays:40,metrics:{completedSales:6},
      curve:dates.slice(0,40).map((date,i)=>({date,equity:1e6+gain*i-(i===8?20000:0)})),
    });
    const baseline=run(100);
    expect(evolutionVerdict({baseline,proposal:run(-1)}).issue).toBeTruthy();
    expect(evolutionVerdict({baseline,proposal:run(90)}).issue).toBeTruthy();
    expect(evolutionVerdict({baseline,proposal:{...run(200),metrics:{completedSales:1}}}).issue).toBeTruthy();
    const idea=hypothesis(pkg,1)!;
    const draft=fund.revisions.propose({base:fund.activeDigest,...idea},now,kind==='conversation'?
      {kind,messageId:randomUUID(),taskId:randomUUID()}:
      {kind,from:'2026-08-20',through:'2026-08-31',evidence:'a'.repeat(64)});
    expect(rulesOnly(pkg,draft.package)).toBe(true);
    const save=(gain:number)=>fund.revisions.saveReplay(draft.id,dates[0]!,dates[39]!,
      {baseline,proposal:run(gain)} as unknown as Parameters<typeof fund.revisions.saveReplay>[3],now);
    const rejected=save(-1);
    expect(rejected.readyForApproval).toBe(false);
    expect(()=>approveInstalledFundRules(fund,draft.id,rejected.receipt,now)).toThrow('持续盈利');
    const good=save(200);
    expect(good.readyForApproval).toBe(true);
    expect(approveInstalledFundRules(fund,draft.id,good.receipt,now).status).toBe('scheduled');
    const account=new WaveFund(root,root,identity.id,identity.id,true,fund.strategy,identity.accountId,fund.paths.fund);
    const daily=join(root,'evolution.sqlite');
    const db=new DatabaseSync(daily);
    db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
    db.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run('600000.SH',dates[39]);
    db.close();
    await account.tick(()=>now,dates,async date=>({date,generated:date,version:identity.id+'-v1',picks:[],stocks:[],
      coverage:{expected:1,valid:1,status:'complete' as const}}),daily,async()=>[],async()=>[]);
    expect(applyScheduledFundRules(fund,account,dates,new Date(dates[40]+'T08:30:00+08:00'))).toBe(true);
    expect(readInstalledFund(root,identity.id).strategy.mechanical?.rank.order).toBe('ascending');
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('creates an independently named portal clone and retains its verified origin',()=>{
 const root=mkdtempSync(join(tmpdir(),'chives-portal-'));
 try{
   const pkg=packageFixture(1);
   const source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:fundPackageDigest(pkg)};
   const cloneProfile={id:'new_portal_fund',portrait:'man-01',introduction:'独立测试说明'};
   const context={installationRoot:root,ownerId:'local',reservedNames:[],reservedIds:[],cloneProfile,
     provenance:{origin:source,parent:source},now:new Date('2026-12-10T10:00:00Z')};
   const identity=existingFund({requestId:randomUUID(),package:pkg,name:'新观察员'},context);
   expect(identity.id).toBe(cloneProfile.id);
   expect(identity.parent).toEqual(source);
   const bot=readInstalledFund(root,identity.id);
   expect(bot.introduction).toBe(cloneProfile.introduction);
   expect(bot.manifest.portrait_id).toBe(cloneProfile.portrait);
   expect(bot.strategy.botId).toBe(identity.id);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// tests/clone_native.py supplies a disposable loopback Hub. Use the same short
// market as the installation tests, then let the real supervisor reopen the
// accounts. Only the model responses and historical input data are fixtures.
const cloneDir=process.env.CHIVES_TEST_CLONE_DIR;
if(cloneDir)it('reviews native clones against the loopback market',async()=>{
  const {createApp}=await import('../src/app.js');
  const {closeServer,listen,repoRoot,testConfig}=await import('./support.js');
  const {publicationReply}=await import('./fixtures/publication.js');
  const {HostDriver}=await import('../src/harness/host.js');
  const {endpoint,requests}=JSON.parse(readFileSync(join(cloneDir,'cases.json'),'utf8'));
  expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const home=join(cloneDir,'client');
  mkdirSync(home); // Never reuse an existing profile.
  const data=join(home,'user-data');
  mkdirSync(data);
  vi.stubEnv('CHIVESMCP_HUB',endpoint);
  vi.stubEnv('CHIVESMCP_AGENT','codex');
  vi.stubEnv('CODEX_HOME',cloneDir);
  writeFileSync(join(cloneDir,'models_cache.json'),JSON.stringify({models:[{
    slug:'fixture',priority:1,visibility:'list',supported_reasoning_levels:[{effort:'xhigh'}],
  }]}),{flag:'wx'});
  const model=vi.spyOn(HostDriver.prototype,'workshopTurn').mockImplementation(async q=>{
    const answer=publicationReply(q);
    if(!answer)throw Error('Unexpected model request');
    return answer;
  });
  const app=createApp({config:{...testConfig(data),botsDir:join(repoRoot,'bots'),legacyFundTemplates:false,harness:'host'},startSchedulers:false});
  try{
    const base=(await listen(app.server))+'/api/chivesmcp/market/';
    const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
    const post=async(path:string,body:object,extra:Record<string,string>={},status=200)=>{
      const r=await globalThis.fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
      const result=await r.json();
      expect(r.status,JSON.stringify(result.error)).toBe(status);
      return result;
    };
    const {uid,endpoint:target}=await (await globalThis.fetch(base+'status',{headers})).json();
    expect(target).toBe(endpoint);
    const ids:string[]=[];
    for(const body of requests){
      if(!ids.length){
        const missing=await post('clone',{...body,execution:undefined},{},400);
        expect(missing.error.message).toContain('单票上限');
        expect((await post('clone',body,{},400)).error.message).toContain('先进行历史模拟');
      }
      const {historyReview:review,publication,error}=await post('clone',body,{'X-Chives-Simulate':'3'});
      expect(review?.allowed,body.bot+' '+(error?.message??review?.reason)).toBe(true);
      expect(publication.duties).toContain('## 经营目标');
      expect(publication.persona).toContain('## 价值取向');
      if(!ids.length){
        const stale=await post('clone',body,{'X-Chives-Reviewed':'unapproved'},400);
        expect(stale.error.message).toContain('历史模拟确认已过期');
      }
      const botRoot=join(home,'bots');
      const installed=existsSync(botRoot)?readdirSync(botRoot).filter(id=>existsSync(join(botRoot,id,'identity.json'))):[];
      expect(installed.sort()).toEqual([...ids].sort());
      const result=await post('clone',body,{'X-Chives-Reviewed':review.receipt});
      expect(result.id).toBeTruthy();
      ids.push(result.id);
      for(const field of ['duties','persona','introduction']){
        expect(readFileSync(join(home,'bots',result.id,field+'.md'),'utf8').trim()).toBe(publication[field]);
      }
    }
    expect((await post('sync',{})).pending).toBe(0);
    writeFileSync(join(cloneDir,'result.json'),JSON.stringify({uid,ids}),{flag:'wx'});
  }finally{
    app.sse.closeAll();
    await closeServer(app.server);
    await app.close();
    model.mockRestore();
    vi.unstubAllEnvs();
  }
},120000);
