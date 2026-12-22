import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {it,expect} from 'vitest';
import {profilePath,interviewAnswers,validProfileFile,evaluationInput,makeProfile,reportView,readStyleCards} from '../src/settings/interview-profile.js';
import {eligibleStyles,legacyInvestmentStyle} from '../src/settings/investment-style.js';
import {CustomerReviewer} from '../src/settings/customer-review.js';
import {CustomerInterview} from '../src/settings/customer-interview.js';
import {UserArchive} from '../src/settings/user-archive.js';
const repoRoot=fileURLToPath(new URL('../../../',import.meta.url));
const fixtureText='您正在阅读自动化测试生成的占位文案。';
const fixtureSummary={
  overview:fixtureText.repeat(8),
  traits:{goal:fixtureText,style:fixtureText,risk:fixtureText,research:fixtureText,communication:fixtureText},
  encouragement:fixtureText,matches:[],cardReadings:Object.fromEntries(evaluationInput({'01':{choice:1}},[],'personal').input.cards.map(card=>[card.id,fixtureText])),
};

it('keeps the previous report readable and opens a clean versioned interview',()=>{
 const dir=mkdtempSync(join(process.env.CHIVES_TEST_DIR??tmpdir(),'previous-assessment-'));
 try{
  const original=JSON.stringify(makeProfile({'01':{choice:1}},[],'personal','2020-01-01T00:00:00Z','fixture',fixtureSummary));
  mkdirSync(join(dir,'profile'));writeFileSync(join(dir,profilePath),original);
  const saved=JSON.parse(original);
  const prior=reportView(saved);expect(prior.report.answered).toBe(1);
  expect(validProfileFile(original)).toBe(true);
  expect(interviewAnswers.safeParse({'11':{allocation:Array(11).fill(0)}}).success).toBe(false);
  const service=new CustomerInterview(new CustomerReviewer(dir,repoRoot,async()=>''),()=>saved.updated,()=>true);
  const start=service.questionnaire();expect(start.currentRevision).toBe(saved.updated);
  expect(start.questions).toHaveLength(78);expect(start.draft.answers).toEqual({});
  expect(readFileSync(join(dir,profilePath),'utf8')).toBe(original);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('resumes the current draft, sends every question and source with the preset, and recovers a failed advisor submission',async()=>{
 const dir=mkdtempSync(join(process.env.CHIVES_TEST_DIR??tmpdir(),'customer-intake-'));
 try{
  new UserArchive(dir,repoRoot).initialize();
  let fail=true;
  const reviewer=new CustomerReviewer(dir,repoRoot,async prompt=>{
   if(fail)throw Error('测试离线');
   expect(prompt).toContain('user/recent-memory.md');expect(prompt).toContain('P0');
   const pkg=JSON.parse(prompt.split('资料包（JSON）\n').at(-1)!);
   expect(pkg.document.questions).toHaveLength(78);expect(pkg.evidence.S1.text).toContain('现金流');
   expect(pkg.evidence.M1.text).toContain('账期');expect(pkg.evidence['A23-1'].note).toBe('用于养老');
   expect(pkg.document.questions.every((q:{options:string[];why:string})=>q.options.length>1&&q.why)).toBe(true);
   return JSON.stringify({overview:'仍缺记录',attributes:reviewer.dictionary().map(f=>({id:f.id,reason:'请补近期实例',value:null,refs:[f.id+'-1',f.id+'-2']})),recent:[],preferences:[],longTerm:[]});
  });
  const service=new CustomerInterview(reviewer,()=>null,()=>true),start=service.questionnaire();
  const first={...start.draft,index:1,answers:{'A23-1':{note:'用于养老'}}};
  const partial=service.save(first);expect(()=>service.save(first)).toThrow();expect(service.questionnaire().draft.answers).toEqual(first.answers);
  await expect(service.submit(partial.revision)).rejects.toThrow();
  const answers={...Object.fromEntries(start.questions.map(q=>[q.id,{choice:0}])),...first.answers};
  const final=service.save({...first,...partial,index:78,answers,selfDescription:'关注现金流',materials:[{name:'笔记',text:'需要核对账期。'}]});
  await expect(service.submit(final.revision)).rejects.toThrow('测试离线');expect(service.result()).toBeNull();
  fail=false;await service.submit(final.revision);await service.submit(final.revision);
  expect(service.view()?.findings).toHaveLength(37);
  const retest=service.questionnaire();expect(retest.draft.index).toBe(0);expect(retest.draft.answers).toEqual(answers);
  expect(retest.previousMaterials).toEqual(['笔记']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('separates the investment objective from the risk grade when reading historical answers',()=>{
 const classify=(goal:number,lottery:number,grade:number,willingness:number,asset=3)=>
  legacyInvestmentStyle({'01':{choice:goal},'09':{choice:0},'27':{choice:lottery},'92':{choice:asset}},{grade,willingness});
 expect(classify(4,3,5,100)).toBe('aggressive');
 expect(classify(4,3,1,100)).toBe('unclear');
 expect(classify(1,2,3,55)).toBe('balanced');
 expect(classify(0,1,5,85)).toBe('steady');
 expect(classify(0,0,1,0,5)).toBe('very_conservative');
 expect(classify(0,0,1,0,0)).toBe('steady');
 expect(eligibleStyles({grade:null,willingness:100})).toEqual(['unclear']);
});

it('checks a model label against the risk boundary and the available evidence before saving',()=>{
 const answers={'01':{choice:1}};
 const input=evaluationInput(answers,[],'personal','自动化测试');
 const accepts=(code:string,sources:string[])=>input.schema.safeParse({...fixtureSummary,styleAssessment:{code,sources}}).success;
 expect(accepts('aggressive',['01'])).toBe(false);
 expect(accepts('very_conservative',['01'])).toBe(false);
 expect(accepts('unclear',['M2'])).toBe(false);
 expect(accepts('unclear',[])).toBe(true);
});


it('migrates all original cards once and persists only evidence-backed daily revisions',()=>{
 const dir=mkdtempSync(join(process.env.CHIVES_TEST_DIR??tmpdir(),'personal-style-cards-'));
 try{
  const saved=makeProfile({'01':{choice:1}},[],'personal','2020-01-01T00:00:00Z','fixture',fixtureSummary);
  mkdirSync(join(dir,'profile'));writeFileSync(join(dir,profilePath),JSON.stringify(saved));
  const reviewer=new CustomerReviewer(dir,repoRoot,async()=>{throw Error('unexpected model call');});
  reviewer.migrateStyleCards();
  const before=readStyleCards(dir)!;
  const originals=reportView(saved).report.styleCards.items;
  expect(before.items).toHaveLength(32);
  expect(before.previousUpdated).toBe(saved.updated);
  expect(before.items.map(c=>c.id)).toEqual(originals.map(c=>c.id));
  expect(before.items[0]).toMatchObject(originals[0]!);
  const job={id:'daily-card-fixture',kind:'daily' as const,at:'2026-12-02T00:00:00Z',
    evidence:{m:{role:'user',text:'我更担心慢跌。'},b:{role:'bot',text:'机器人推测。'}},
    review:{overview:'逐项核对。',attributes:[],recent:[],preferences:[],longTerm:[],staff:[],retire:[],resolved:[],
       styleCards:[{id:'C06',text:'您更担心慢跌。',refs:['m']},{id:'C22',text:'机器人推测。',refs:['b']}]}
  };
  reviewer.publish(job);
  const updated=readStyleCards(dir)!;
  expect(updated.items.find(c=>c.id==='C06')?.review).toMatchObject({text:'您更担心慢跌。',rank:1,source:'sources/daily-card-fixture.json'});
  expect(updated.items.filter(c=>c.id!=='C06')).toEqual(before.items.filter(c=>c.id!=='C06'));
  reviewer.migrateStyleCards();reviewer.publish(job);expect(readStyleCards(dir)).toEqual(updated);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
