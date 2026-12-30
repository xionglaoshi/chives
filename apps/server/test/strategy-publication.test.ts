import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {existingFund} from './fixtures/existing-fund.js';
import {readInstalledFund,readBotGuide} from '../src/bots/fund-install.js';
import {fundPackageDigest} from '../src/bots/fund-package.js';
import {articleFixture,profileText,publicationReply} from './fixtures/publication.js';
import {packageFixture} from './hub-fixture.js';
import {studyEvidence,comparisonChart,flowChart} from '../src/bots/publication-charts.js';
import {bindPublication,checkIntroduction,publicationLength,renderGuide,verifyPublication,writePublication} from '../src/bots/strategy-publication.js';
import type {FundStudy} from '../src/bots/fund-study.js';

const data=studyEvidence({dates:['2023-01-01','2026-01-01'],primary:'P1',trials:[
 {id:'P1',nav:[1200000,1080000]},{id:'P2',nav:[900000,900000]},
]} as FundStudy);
const info={pkg:packageFixture(),data};
it('writes the guide before the bio, rewrites without truncating and reviews the actual release',async()=>{
 const prompts:string[]=[];
 const copy=await writePublication(info,async q=>{
  prompts.push(q);
  if(prompts.length===2)return profileText+'不能截断这段过长的说明文字。';
  return publicationReply(q);
 },new AbortController().signal);
 expect(prompts).toHaveLength(5);
 expect(prompts[0]).toMatch(/^撰写策略详解/);
 expect(prompts[1]).toContain('## 参考文献与延伸阅读');
 expect(prompts[2]).toContain('请完整改写');
 expect(prompts[3]).toMatch(/^编写基金 Bot 职责与人格/);
 expect(prompts[3]).toContain('## 买入时机与策略');
 expect(prompts[3]).not.toContain('<svg');
 expect(prompts[4]).toContain(profileText);
 expect(prompts[4]).toContain('## 执行纪律');
 expect(prompts[4]).toContain('## 持仓与调仓');
 expect(copy.introduction).toBe(profileText);
 expect(copy.guide.match(/^## /gm)).toHaveLength(8);
 expect(copy.guide).toContain('8.00%，回撤 10.00%');
 expect(copy.guide).toContain('-10.00%，回撤 10.00%');
 expect(copy.guide).toContain('延伸阅读 · [Piotroski');
 const pkg={...info.pkg,...copy},proof=bindPublication(pkg,'a','b');
 verifyPublication(pkg,'a','b',proof);
 for(const changed of [{guide:pkg.guide+'变动'},{duties:pkg.duties+'改动。'},{persona:pkg.persona+'改动。'},{introduction:profileText.replace('财务','经营').replace('年报','月报')},
  {strategy:{...pkg.strategy,title:'另一策略'}}]){
  expect(()=>verifyPublication({...pkg,...changed},'a','b',proof)).toThrow();
 }
 expect(()=>verifyPublication(pkg,'b','b',proof)).toThrow();
 expect(()=>verifyPublication(pkg,'a','a',proof)).toThrow();
 expect(()=>verifyPublication(pkg,'a','b',undefined)).toThrow();
});
it('rejects missing reasoning, untrusted links, duplicates and invented comparison rows',()=>{
 const good=articleFixture();
 for(const bad of [{flow:['观察','等待','等待','退出']},{history:good.history.replace('P1','P3')},
   {screen:[{condition:'财务改善',why:'同上'}]},{screen:[...good.screen,...good.screen]},
   {risks:good.hold},{compare:['P2']},{compare:['P1','P9']},{references:['value','value']},
   {references:['value','https://example.org']},{sell:good.sell+'<script>'},{buy:good.buy+'保证盈利'}]){
   expect(()=>renderGuide(info,{...good,...bad})).toThrow();
 }
 expect(comparisonChart({...data,rows:[{id:'P1',gain:0,dd:0}]},['P1'])).not.toMatch(/NaN|Infinity/);
 expect(flowChart(['观察&跟踪','等待','买入','<退出>'])).toContain('&lt;退出&gt;');
});
it('enforces both length boundaries, first person and the trading lifecycle',()=>{
 const size=(n:number)=>profileText.replace('从年报中寻找','寻找').replace('同步','').replace('我擅长','我擅长'+'认真仔细耐心深入反复研究机会'.slice(0,n-88));
 for(const n of [89,90,100,101]){
   const s=size(n);expect(publicationLength(s)).toBe(n);
   if(n===90||n===100)checkIntroduction(s);else expect(()=>checkIntroduction(s)).toThrow();
 }
 for(const s of [profileText.replace('我','它'),profileText.replace('买入','观察'),profileText.replace('卖出','观望'),
  profileText.slice(0,-1),profileText.replace('改善','必赚'),profileText+'\n'])expect(()=>checkIntroduction(s)).toThrow();
});
it('denies failed reviews, malformed drafts and interruptions without returning a placeholder',async()=>{
 const denied=vi.fn(async(q:string)=>q.startsWith('独立审校')?'{"approved":false,"issues":["卖点错误"]}':publicationReply(q));
 await expect(writePublication(info,denied,new AbortController().signal)).rejects.toThrow('卖点错误');
 expect(denied.mock.calls.filter(([q])=>q.startsWith('独立审校'))).toHaveLength(2);
 await expect(writePublication(info,async()=>null,new AbortController().signal)).rejects.toThrow('宿主未返回');
 await expect(writePublication(info,async()=>'{}',new AbortController().signal)).rejects.toThrow('未通过');
 const abort=new AbortController();
 await expect(writePublication(info,async(q)=>{abort.abort(new Error('停止'));return publicationReply(q);},abort.signal)).rejects.toThrow('停止');
});

it('installs the reviewed clone text atomically and preserves the source identity and rules',async()=>{
 const root=mkdtempSync(join(tmpdir(),'chives-copy-'));
 try{
   const pkg=info.pkg,source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:fundPackageDigest(pkg)};
   const guide=renderGuide({...info,name:'新观察员',origin:pkg},articleFixture());
   expect(guide).toContain('参考了「寻势者」的 1.0.0 版');
   expect(guide).toContain('原策略列明的来源 · [规则](https://example.com/rules)');
   const context={installationRoot:root,ownerId:'local',reservedNames:[],reservedIds:[],publication:{...(await writePublication(info,async q=>publicationReply(q),new AbortController().signal)),guide,introduction:profileText},
     provenance:{origin:source,parent:source},now:new Date('2026-12-10T10:00:00Z')};
   const req={requestId:randomUUID(),package:pkg,name:'新观察员'};
   const identity=existingFund(req,context);
   expect(identity.parent).toEqual(source);
   expect(identity.packageDigest).toBe(source.digest);
   const installed=readInstalledFund(root,identity.id);
   expect(readBotGuide(installed)).toBe(guide);
   expect(readFileSync(join(installed.paths.root,'introduction.md'),'utf8')).toBe(profileText);
   expect(installed.revisions.active().strategy).toEqual(pkg.strategy);
   for(const key of ['duties','persona'] as const){
     expect(installed[key]).toBe(context.publication[key]);
     expect(readFileSync(join(installed.paths.root,key+'.md'),'utf8')).toBe(context.publication[key]);
   }
   expect(existingFund(req,context)).toEqual(identity);
   expect(installed.revisions.history()).toHaveLength(1);
 }finally{rmSync(root,{recursive:true,force:true});}
});
