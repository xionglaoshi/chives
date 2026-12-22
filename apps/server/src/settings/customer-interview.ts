import {createHash,randomUUID} from 'node:crypto';
import {existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError} from '../errors.js';
import {writePrivateJson} from './interview-profile.js';
import {CustomerReviewer,readJson,type Evidence,type ReviewJob,type ReviewTurn} from './customer-review.js';

type Question={id:string;field:string;chapter:string;title:string;why:string;options:string[];type:'single'};
const answer=z.object({choice:z.number().int().nonnegative().optional(),note:z.string().trim().max(1500).optional()}).strict();
const material=z.object({name:z.string().trim().min(1).max(160),text:z.string().max(12000)});
const sourceMaterial=material.extend({path:z.string().optional(),sha256:z.string().optional(),type:z.string().optional(),
  relation:z.string().optional(),quote:z.string().optional(),truncated:z.boolean().optional()});
const materials=z.array(material).max(8);
const draftSchema=z.object({scope:z.literal('personal'),index:z.number().int().nonnegative(),answers:z.record(z.string(),answer),
  selfDescription:z.string().max(8000),materials,revision:z.string().nullable(),profileRevision:z.string().nullable()});
type Draft=z.infer<typeof draftSchema>;
type Document={survey:'ceo-interview.v1';questions:(Question&{answer:z.infer<typeof answer>;selected:string|null})[];selfDescription:string;materials:Draft['materials']};
type Finding={id:string;label:string;value:unknown;reason:string;refs:string[];status:string};
type Result={version:4;revision:string;updated:string;overview:string;document:Document;findings:Finding[];recent:{text:string}[];preferences:{text:string;refs:string[]}[]};

function intakeDocument(questions:Question[],draft:Draft,attachments:Draft['materials']):Document {
  return {survey:'ceo-interview.v1',selfDescription:draft.selfDescription,materials:attachments,
    questions:questions.map(item=>{
      const answer=draft.answers[item.id];
      if(!answer||(answer.choice===undefined&&!answer.note))throw new AppError(400,'incomplete','请完成「'+item.title+'」，或选择暂不适用。');
      return {...item,answer,selected:answer.choice===undefined?null:item.options[answer.choice]!};
    })};
}

function combineMaterials(previous:Draft['materials'],incoming:Draft['materials']){
  // Material numbers are permanent citations. A changed file with the same name needs a new number.
  return [...previous,...incoming.filter(file=>!previous.some(old=>old.name===file.name&&old.text===file.text))];
}

export function interviewMarkdown(doc:Document){
  const quote=(value:string)=>value.split(/\r?\n/).map(line=>'> '+line).join('\n');
  const sections=['# 客户访谈答卷', '共 '+doc.questions.length+' 题。勾选项为客户实际选择。'];
  let chapter='';
  for(const q of doc.questions){
    if(q.chapter!==chapter){chapter=q.chapter;sections.push('## '+chapter);}
    sections.push('### '+q.id+' · '+q.title,'提问理由　'+q.why,
      q.options.map((option,i)=>(i===q.answer.choice?'- [x] ':'- [ ] ')+option).join('\n'),
      '实际作答　'+(q.selected??'见客户补充'));
    if(q.answer.note)sections.push('客户补充\n\n'+quote(q.answer.note));
  }
  if(doc.selfDescription)sections.push('## S1 · 补充自述',quote(doc.selfDescription));
  doc.materials.forEach((m,i)=>sections.push('## M'+(i+1)+' · '+m.name,quote(m.text)));
  return sections.join('\n\n')+'\n';
}

export type InterviewTurn={markdown?:string;source?:string;preset:string;review:ReviewTurn;assertActive:()=>void};

export class CustomerInterview {
  readonly questions:Question[];
  private pending=new Map<string,Promise<unknown>>();
  private path:string;
  private resultPath:string;
  constructor(private reviewer:CustomerReviewer,private legacyRevision:()=>string|null,private allowed:()=>boolean){
    this.questions=readJson(join(reviewer.repo,'presets/style-assessment/customer-interview.json'));
    this.path=join(reviewer.dir,'profile/customer-interview-draft.json');
    this.resultPath=join(reviewer.dir,'user/reviews/interview-result.json');
  }
  get reviewingSupplement(){return this.pending.size>0;}
  result(){return existsSync(this.resultPath)?readJson<Result>(this.resultPath):null;}
  view(){
    const r=this.result(); if(!r)return null;
    return {version:4,updated:r.updated,overview:r.overview,findings:r.findings,preferences:r.preferences,recent:r.recent,
      answered:r.document.questions.length,materials:r.document.materials.map(m=>m.name)};
  }
  questionnaire(){
    const result=this.result(),revision=result?.updated??this.legacyRevision();
    const draft:Draft=existsSync(this.path)?draftSchema.parse(readJson(this.path)):{scope:'personal',index:0,
      answers:result?Object.fromEntries(result.document.questions.map(q=>[q.id,q.answer])):{},
      materials:[],selfDescription:result?.document.selfDescription??'',revision:null,profileRevision:revision};
    return {questions:this.questions,currentRevision:revision,draft,previousMaterials:result?.document.materials.map(m=>m.name)??[]};
  }
  save(body:unknown){
    const next=draftSchema.parse(body),current=this.questionnaire();
    if(next.revision!==current.draft.revision||next.profileRevision!==current.currentRevision)throw new AppError(409,'stale','问卷或用户画像已更新，请重新打开核对。');
    if(next.index>this.questions.length)throw new AppError(400,'invalid_page','无效页码');
    for(const [key,a] of Object.entries(next.answers)){
      const q=this.questions.find(q=>q.id===key);
      if(!q||(a.choice===undefined?!a.note:a.choice>=q.options.length))throw new AppError(400,'invalid_answer','无效的访谈题号或选项。');
    }
    const revision=randomUUID();writePrivateJson(this.path,{...next,revision});return {revision};
  }
  attachment(revision:string){
    const {draft,currentRevision}=this.questionnaire();
    if(revision!==draft.revision||currentRevision!==draft.profileRevision)throw new AppError(409,'stale','答卷或画像已更新，请重新打开核对。');
    const combined=combineMaterials(this.result()?.document.materials??[],draft.materials);
    return interviewMarkdown(intakeDocument(this.questions,draft,combined));
  }
  async submit(revision:unknown,addition?:unknown,turn?:InterviewTurn){
    if(!this.allowed())throw new AppError(403,'archive_permissions','请在权限设置中允许读取用户数据库和写入记忆后再提交。');
    const q=this.questionnaire(),previous=this.result();
    const extra=addition===undefined?[]:z.array(turn?.source?sourceMaterial:material).min(1).max(8).parse(addition);
    const supplement=addition!==undefined;
    const completed=turn?.source??(!supplement?'intake-'+revision:null);
    if(completed&&previous?.revision===completed)return this.view();
    if(typeof revision!=='string'||revision!==(supplement?previous?.updated:q.draft.revision)||(!supplement&&q.currentRevision!==q.draft.profileRevision))
      throw new AppError(409,'stale','正式画像或草稿已更新，请重新打开。');
    const source=turn?.source??(supplement?'intake-'+createHash('sha256').update(revision+JSON.stringify(extra)).digest('hex').slice(0,40):'intake-'+revision);
    const existing=this.pending.get(source);if(existing&&!turn)return existing;
    const run=async()=>{
      const incoming=supplement?extra:q.draft.materials;
      const prior=previous?.document.materials??[];
      const combined=turn?.source?[...prior,...incoming]:combineMaterials(prior,incoming);
      const document:Document=supplement?{...previous!.document,materials:combined}:intakeDocument(this.questions,q.draft,combined);
      if(turn?.markdown!==undefined&&turn.markdown!==interviewMarkdown(document))throw new AppError(409,'changed_attachment','答卷附件与提交版本不一致，请重新提交。');
      const evidence:Evidence=Object.fromEntries(document.questions.map(({id,title,selected,answer})=>[id,{title,selected,note:answer.note??''}]));
      if(document.selfDescription)evidence.S1={text:document.selfDescription};
      document.materials.forEach((m,i)=>{evidence['M'+(i+1)]=m;});
      const plan=join(this.reviewer.dir,'user-archive-state',source+'-review.json');
      let job:ReviewJob;
      if(existsSync(plan))job=readJson(plan);
      else{
        const review=await this.reviewer.review('intake',turn?.markdown??document,evidence,turn?.review,turn?.preset);
        const supplementRefs=turn?.source?incoming.map((_,i)=>'M'+(prior.length+i+1)):undefined;
        job={id:source,kind:'intake',...(supplementRefs?{supplementRefs,baseRevision:revision}:{}),preset:turn?.preset??this.reviewer.preset('intake'),at:new Date().toISOString(),document,evidence,review};
        turn?.assertActive();
        writePrivateJson(plan,job);
      }
      const latest=this.questionnaire();
      if(!this.allowed()||latest.currentRevision!==q.currentRevision||(!supplement&&latest.draft.revision!==revision))
        throw new AppError(409,'stale','整理期间授权、草稿或画像已变化，请核对后重试。');
      turn?.assertActive();
      this.reviewer.publish(job);
      if(!supplement)rmSync(this.path,{force:true});
      return this.view();
    };
    if(turn)return run();
    this.pending.set(source,run());
    try{return await this.pending.get(source);}finally{this.pending.delete(source);}
  }
}
