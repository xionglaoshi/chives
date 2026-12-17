import {mergeRules} from "../src/bots/hub-upgrade.js";
import {hypothesis,rulesOnly} from '../src/strategies/fund-evolution.js';
import {packageFixture} from './hub-fixture.js';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createApp} from '../src/app.js';
import {readInstalledFund} from '../src/bots/fund-install.js';
import {testConfig,listen,closeServer} from './support.js';

const profile=process.env.CHIVES_STAGE_TEST_DEVICE;
it.skipIf(!profile)('验证预发布市场从桌面 API 下载、拒绝损坏 ZIP、独立开户与重启读回',async()=>{
 const settings=JSON.parse(readFileSync(profile!,'utf8'));
 expect(settings.origin).toBe('http://127.0.0.1:18649');
 expect(settings.ownerId).toBe('trialuser');
 const root=mkdtempSync(join(tmpdir(),'chives-market-endpoint-'));
 const config=testConfig(root);
 vi.stubEnv('CHIVES_HUB_PROFILE',profile);
 const launch=()=>createApp({config:{...config,legacyFundTemplates:false,botsDir:join(config.repoRoot,'bots')},startSchedulers:false});
 const headers={'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'};
 const known=new Map<string,string>();
 try{
  for(const boot of [0,1]){
   const app=launch();
   const base=await listen(app.server);
   try{
    const post=async(section:string,body?:unknown,status=200)=>{
     const response=await fetch(base+'/api/settings/desk/'+section,{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})});
     const value=await response.json();
     expect(response.status,JSON.stringify(value).slice(0,180)).toBe(status);
     return value;
    };
    if(!boot){
     const profileData=await post('hub-profile');
     expect(profileData.owner).toBe('trialuser');
     await post('hub-profile',{owner:'chives',nickname:'改名',revision:profileData.revision},409);
     expect(await post('hub-profile')).toEqual(profileData);
     const scope=await post("hub-closure",{action:"preview",owner:"trialuser"});
     expect(scope.challenge).toHaveLength(43);
     expect(scope.bots).toBeGreaterThan(0);
     await post("hub-closure",{action:"preview",owner:"chives"},409);
     const sessions=await post('hub-devices');
     expect(sessions.owner).toBe('trialuser');
     expect(sessions.devices.filter((d:{current:boolean})=>d.current)).toHaveLength(1);
     await post('hub-devices',{device:sessions.devices.find((d:{current:boolean})=>d.current).id},409);
     await post('hub-devices',{device:randomUUID()},409);
     if(process.env.CHIVES_STAGE_SECOND_DEVICE){
      const second=JSON.parse(readFileSync(process.env.CHIVES_STAGE_SECOND_DEVICE,'utf8'));
      expect(second.origin).toBe(settings.origin);
      const check=()=>fetch(second.origin+'/v1/devices',{headers:{authorization:'Bearer '+second.token}});
      const other=(await (await check()).json() as {id:string;current:boolean}[]).find(x=>x.current)!;
      expect(await post('hub-devices',{device:other.id})).toEqual({revoked:true});
      expect((await check()).status).toBe(401);
      expect((await post('hub-devices')).devices.some((d:{id:string})=>d.id===other.id)).toBe(false);
     }
     const path='fund-publications';
     const library=await post(path);
     expect(library.owner).toBe('trialuser');
     expect(library.reviews).toEqual([]);
     const work=library.mine[0];
     expect(work).toMatchObject({requested_auto:null,auto_publish:false,already_issued:false});
     const command={botId:work.id,digest:work.digest};
     await post(path,{action:'approve',...command},409);
     await post(path,{action:'submit',...command,digest:'0'.repeat(64),auto:true},409);
     try{
      expect((await post(path,{action:'submit',...command,auto:true})).pending).toBe(true);
      expect((await post(path)).mine[0].requested_auto).toBe(true);
     }finally{await post(path,{action:'cancel-review',botId:work.id});}
     expect((await post(path)).mine[0].requested_auto).toBeNull();
     const created=await post('fund-bot-install',{requestId:randomUUID(),package:packageFixture()});
     expect(created.fullId).toBe('breakout_fund@trialuser');
     expect(readInstalledFund(root,created.id).identity.ownerId).toBe('trialuser');
    }
    const {rows}=await post('fund-hub');
    expect(rows.length).toBe(20);
    for(const {offerId,pricingVersion,source} of rows){
     if(!boot){
      const {data}=await post('fund-hub',{requestId:randomUUID(),offerId,pricingVersion});
      await post('fund-market?source=zip',{archive:data.slice(0,-8)},409);
      const prompt='请从 Chives 官方市场安装 '+source.id+'@'+source.publisherId+' 版本 '+source.release+'，核验签名并创建独立模拟账户。';
      const advisor='fund-market?source=advisor';
      if(!known.size){
       await post(advisor,{prompt:'解释一下'+prompt},409);
       await post(advisor,{prompt:prompt.replace(source.release,'995.0.0')},409);
       await post(advisor,{prompt:prompt.replace('@chives','@trialuser')},409);
      }
      const clone=!known.size?await post(advisor,{prompt,name:'试验田'}):
       known.size%2?await post('fund-market?source=zip',{archive:data}):await post(advisor,{prompt});
      if(!known.size){
       expect(readInstalledFund(root,source.id).identity.name).toBe('试验田');
       await post(advisor,{prompt,name:'另一名'},400);
      }
      expect((await post(advisor,{prompt})).accountId).toBe(clone.accountId);
      expect(clone.fullId).toEqual(source.id+'@trialuser');
      expect((await post('fund-market',{requestId:randomUUID(),offerId,pricingVersion})).accountId).toBe(clone.accountId);
      expect((await post("hub-upgrade",{offerId},409)).error.message).toContain("已采用这个发行版本");
      const retry=await post('fund-market?source=zip',{archive:data});
      expect(clone.accountId).toEqual(retry.accountId);
      known.set(source.id,clone.accountId);
     }
     expect(readInstalledFund(root,source.id).identity.accountId).toBe(known.get(source.id));
     const fund=readInstalledFund(root,source.id);
     const active=fund.revisions.active();
     const candidate=hypothesis(active,1);
     expect(candidate,source.id).toBeDefined();
     if(!boot){
      const proposal=fund.revisions.propose({...candidate,base:fund.activeDigest},new Date());
      const merged=mergeRules(active,active,proposal.package);
      expect(merged.ready,source.id).toBe(true);
      expect(merged.pkg).toEqual(proposal.package);
      expect(rulesOnly(active,proposal.package)).toBe(true);
      expect(proposal.package.strategy.nativeParameters).not.toEqual(active.strategy.nativeParameters);
     }
     expect(fund.revisions.drafts()).toHaveLength(1);
     expect(fund.revisions.active().strategy.nativeParameters).toEqual(active.strategy.nativeParameters);
     const report=await post('funds/'+source.id);
     expect(report.fundNetAssetValue).toBe(1);
    }
    expect(new Set(known.values()).size).toBe(20);
   }finally{app.sse.closeAll();await closeServer(app.server);await app.close();}
  }
  await exerciseAccounts(root,[...known.keys()]);
 }finally{vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});}
},120000);

import {FundOperations} from '../src/strategies/fund-operations.js';
import {fundRuleVersions} from '../src/strategies/fund.js';
import {DatabaseSync} from 'node:sqlite';
import {fixtureBook} from './fund-fixtures.js';

// Synthetic qualified signals isolate dispatch, matching and durable account ownership.
async function exerciseAccounts(root:string,ids:string[]){
 const funds=new Map(ids.map(id=>[id,readInstalledFund(root,id)]));
 const operations=()=>new FundOperations([...funds.values()].map(f=>f.strategy),'',root,false,
  id=>funds.get(id)!.identity.accountId,id=>funds.get(id)!.paths.fund);
 const ops=operations(),daily=join(root,'test-bars.db');
 const first=new Date();
 first.setUTCDate(first.getUTCDate()+8-first.getUTCDay());
 const calendar=[0,1,2,3,4].map(i=>new Date(+first+i*86400000).toISOString().slice(0,10));
 const code=(id:string)=>'600'+String(ids.indexOf(id)).padStart(3,'0')+'.SH';
 const db=new DatabaseSync(daily);
 db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
 for(const day of calendar)for(const id of ids)db.prepare('INSERT INTO bars VALUES(?,?,10,1,3000000)').run(code(id),day);
 db.close();
 const scanned=new Set<string>(),failed:unknown[]=[];
 async function run(index:number,time:string){
  const now=()=>new Date(calendar[index]+'T'+time+'+08:00');
  await ops.run({now,calendar,daily,enabled:()=>true,review:async()=>({}),
   board:async(spec,date)=>{
    scanned.add(spec.botId);
    return {date,generated:date,version:fundRuleVersions(spec.id,spec).boardVersion??'v1',picks:[],
     coverage:{expected:1,valid:1,status:'complete'},stocks:[{code:code(spec.botId),name:'样本',round:1,
      evidence:{reportPeriod:'2025-12-31',...(index===1?{earningsCorrections:{
       '2025-12-31':{id:'revision',publishedAt:now().toISOString(),sue:-1}}}:{})},
      events:index===0?['启动','可买入']:index===1?['主升浪移出','策略退出']:[],price:10,change:0,gap:0,volumeRatio:1}]};
   },
   corporateActions:(date,_at,codes)=>date<calendar[2]! ? [] : codes.map(code=>({
    id:code+'@'+calendar[2],code,type:'cash-dividend' as const,recordDate:calendar[1]!,exDate:calendar[2]!,
    paymentDate:calendar[3]!,knownAt:calendar[0]+'T01:00:00Z',source:'https://example.org/distribution',
    revision:'a'.repeat(64),cashPerShare:.1})),
   quotes:async codes=>codes.map(code=>({code,quote_time:now().toISOString(),price:10,prev_close:index===2?9.9:10,
    limit_up:11,limit_down:9,volume_shares:3000000,order_book:fixtureBook(10)})),
   plan:async(_,input)=>input.candidates.map(row=>({code:row.code,budget:10000,reason:'独立模拟账户撮合验收'})),
   finished:()=>{},failed:(s,e)=>failed.push([s.botId,String(e)])});
  expect(failed).toEqual([]);
 }
 await run(0,'16:00');
 expect(scanned).toEqual(new Set(ids));
 await run(1,'09:30:05');
 await run(1,'09:30:10');
 const reopened=operations();
 for(const id of ids){
  expect(ops.lastCheck(id)?.outcome).toBe('checked');
  const day=reopened.accounts.get(id)!.report().last;
  expect(day?.positions.map(p=>p.code),id).toEqual([code(id)]);
  expect(day?.trades,id).toHaveLength(1);
  expect(day!.cash).toBeLessThan(1000000);
 }

 await run(1,'16:00');
 await run(2,'09:30:05');
 await run(2,'16:00');
 const cash=new Map<string,number>();
 for(const id of ids){
  const day=ops.accounts.get(id)!.report().last!;
  expect(day.positions,id).toEqual([]);
  expect(day.trades,id).toMatchObject([{code:code(id),side:'卖出'}]);
  expect(day.receivables?.[0]?.amount,id).toBeCloseTo(day.trades[0]!.shares*.1,2);
  cash.set(id,day.cash+day.receivables![0]!.amount);
 }
 await run(3,'16:00');
 await run(3,'17:00');
 const settled=operations();
 const {project,audit}=await import('../../../market/ledger.mjs');
 for(const id of ids){
  const report=settled.accounts.get(id)!.report();
  const file=join(funds.get(id)!.paths.fund,'account.json');
  const records=audit(JSON.parse(readFileSync(file,'utf8')).state.days.map(project));
  expect(records,id).toHaveLength(4);
  expect(records.map((r:{dividends:number})=>r.dividends),id).toEqual([0,0,0,report.corporateActions.find(e=>e.stage==='paid')!.amount]);
  expect(records[1].rebalance.after,id).toEqual(records[2].rebalance.before);
  expect(records[2].rebalance.after,id).toEqual({});
  expect(records[3].nav,id).toBeCloseTo(cash.get(id)!/1000000,8);
  expect(report.last!.cash,id).toBeCloseTo(cash.get(id)!,2);
  expect(report.corporateActions.filter(e=>e.stage==='paid'),id).toHaveLength(1);
 }
}
