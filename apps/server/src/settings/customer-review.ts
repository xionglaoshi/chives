import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {initialStyleCards,readProfile,readStyleCards,styleCardsPath} from './interview-profile.js';
import { AppError } from '../errors.js';

export type ReviewTurn = (prompt:string)=>Promise<string>;
export type Evidence = Record<string,Record<string,unknown>>;
const references=z.array(z.string().min(1)).min(1).max(20);
const text=z.string().trim().min(1).max(400);
const note=z.object({text,refs:references});
const field=z.object({id:z.string().regex(/^A\d{2}$/),value:z.union([z.null(),z.boolean(),z.number(),z.string(),z.array(z.string())]),refs:references,reason:text,verifiedBehavior:z.boolean().optional(),explicitFact:z.boolean().optional()});
const themeTitle=z.string().transform(value=>value.replace(/[、，,：:；;]/gu,' ').replace(/ +/g,' ').trim())
  .pipe(z.string().regex(/^[\p{L}\p{N}（）() ·_-]{1,48}$/u));
const theme=note.extend({category:z.enum(['关注的证券','研究委托','投资观点','投资复盘']),title:themeTitle});
const output=z.object({overview:z.string().trim().min(1).max(1500),attributes:z.array(field).max(37),recent:z.array(note).max(12),
  preferences:z.array(note).max(8),longTerm:z.array(theme).max(12),
  styleCards:z.array(note.extend({id:z.string().regex(/^C(?:0[1-9]|[12][0-9]|3[0-2])$/),verifiedBehavior:z.boolean().optional()})).max(32).default([]),
  staff:z.array(note.extend({bot:z.string(),quote:z.string().min(2).max(220),title:z.string().min(1).max(70)})).max(20).default([]),
  resolved:z.array(z.string()).max(40).default([]),
  closures:z.array(note.extend({id:z.string().min(1).max(120)})).max(40).default([]),
  retire:z.array(z.object({bot:z.string(),slug:z.string(),reason:text})).max(40).default([])});
export type Review = Omit<z.infer<typeof output>,'closures'|'styleCards'> & {closures?:z.infer<typeof output>['closures'];styleCards?:z.infer<typeof output>['styleCards']};
export interface ReviewJob {id:string;kind:'intake'|'daily';at:string;evidence:Evidence;document?:unknown;preset?:string;supplementRefs?:string[];baseRevision?:string;review:Review}

export function readJson<T>(path:string):T {return JSON.parse(readFileSync(path,'utf8')) as T;}
export class CustomerReviewer {
  constructor(readonly dir:string,readonly repo:string,private turn:ReviewTurn) {}
  dictionary(){
    const dir=join(this.repo,'presets/user-attributes');
    return readdirSync(dir).filter(name=>/^A\d\d-.*\.json$/.test(name)).sort().map(name=>readJson<{id:string;key:string;label:string;scale:string;domain:unknown;bot_use:string;review_when:string}>(join(dir,name)));
  }
  preset(kind:'intake'|'daily'){
    return readFileSync(join(this.repo,'presets/style-assessment',kind==='intake'?'投资顾问访谈归档.md':'投资顾问每日整理.md'),'utf8');
  }
  async review(kind:'intake'|'daily',document:unknown,evidence:Evidence,turn:ReviewTurn=this.turn,preset=this.preset(kind)):Promise<Review>{
    const dictionary=this.dictionary();
    const storedCards=readStyleCards(this.dir);
    const styleCards=(storedCards??initialStyleCards(null)).items.map(card=>({id:card.id,title:card.title,
      previous:('review' in card?card.review:undefined)??card.reading}));
    const markdown=kind==='intake'&&typeof document==='string';
    const prompt=preset+(kind==='daily'?'\n不得重建 document.deletedMemories 标记的用户已删除记忆。请按属性、时间和适用范围归并 document.conflicts 中被拦截的过期变更。在 overview 说明已解决或需要本人重新确认的冲突。过期提案不可作为变更授权，不可覆盖已确认值。':'')+(markdown?'\n\n随消息提交的 Markdown 附件全文\n\n'+document:'')+
      '\n资料包（JSON）\n'+JSON.stringify({asOf:new Date().toISOString(),dictionary,styleCards,...(markdown?{}:{document}),evidence});
    let feedback='';
    for(let attempt=0;attempt<(kind==='daily'?3:2);attempt++){
      const response=await turn(prompt+feedback);
      try {
        const result=output.parse(JSON.parse(response.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')));
        const ids=new Set(result.attributes.map(row=>row.id));
        if(ids.size!==result.attributes.length||dictionary.length!==37||dictionary.some(f=>kind==='intake'&&!ids.has(f.id))) throw Error('请为 A01 至 A37 各给一个结果。');
        if(new Set(result.styleCards.map(card=>card.id)).size!==result.styleCards.length)throw Error('倾向卡编号不得重复。');
        const invalidRefs:string[]=[];
        for(const key of ['styleCards','attributes','recent','preferences','longTerm','staff','closures'] as const){
          result[key].forEach((item,index)=>{
            if(item.refs.some(ref=>!Object.hasOwn(evidence,ref)))invalidRefs.push(`${key}[${index}].refs`);
          });
        }
        if(invalidRefs.length)throw Error(`${invalidRefs.join('、')} 含无效编号。refs 只可逐字复制资料包 evidence 的键，不能用任务 ID、旧事项 ID、股票代码或旧资料引用。没有有效证据时省略该记录。`);
        return result;
      }catch(e){feedback='\n上次结构未通过：'+(e instanceof z.ZodError ? e.issues.map(issue=>issue.path.join('.')+' '+issue.code).join('、').slice(0,650) : e instanceof Error?e.message.slice(0,650):'字段错误')+'。请从同一份资料重新返回完整 JSON。';}
    }
    throw new AppError(422,'review_incomplete','总顾问的整理结果尚未通过核验，资料已保留，可以重试。');
  }
  migrateStyleCards(refreshPrevious=false){
    if(!refreshPrevious&&existsSync(join(this.dir,styleCardsPath)))return;
    const previous=readProfile(this.dir);
    if(previous||existsSync(join(this.dir,'user/reviews/interview-result.json')))
      this.runWriter(initialStyleCards(previous),[refreshPrevious?'refresh-legacy-cards':'init-style-cards']);
  }
  publish(job:ReviewJob){
    this.migrateStyleCards();
    return this.runWriter(job);
  }
  private runWriter(payload:unknown,args:string[]=[]){
    const local=(process.platform==='win32'?'python':'python3');
    const python=process.env.CALENDAR_PYTHON??(existsSync(local)?local:'python3');
    try{return JSON.parse(execFileSync(python,[join(this.repo,'scripts/customer_archive.py'),this.dir,...args],{
      input:JSON.stringify(payload),encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe']}));}
    catch(e){const err=e as {stderr?:string};throw new AppError(409,'publication_failed','档案写入未完成：'+(String(err.stderr??'').split('\n').filter(Boolean).at(-1)??'请重试').slice(0,160));}
  }
}
