import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { FundDay } from './fund.js';

const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const stamp=z.string().datetime({offset:true});
const common={
  id:z.string().min(1).max(100),code:z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/),
  recordDate:day,exDate:day,knownAt:stamp,source:z.string().url().startsWith('https://'),
  revision:z.string().regex(/^[a-f0-9]{64}$/),
};
export const cashAction=z.object({...common,type:z.literal('cash-dividend'),paymentDate:day,cashPerShare:z.number().finite().positive(),
  cashForReference:z.number().finite().positive().optional(),
}).strict();
const stockAction=z.object({...common,type:z.literal('stock-distribution'),paymentDate:day,cashPerShare:z.number().finite().nonnegative(),
  stockPerShare:z.number().finite().positive(),listingDate:day,
  cashForReference:z.number().finite().nonnegative().optional(),stockForReference:z.number().finite().positive().optional(),
}).strict();
const distributionAction=z.discriminatedUnion('type',[cashAction,stockAction])
  .refine(row=>row.id===row.code+'@'+row.exDate&&row.recordDate<row.exDate&&row.exDate<=row.paymentDate
    &&(row.cashForReference===undefined||row.cashForReference<=row.cashPerShare)
    &&(row.type!=='stock-distribution'||row.listingDate>=row.exDate
      &&(row.stockForReference===undefined?row.cashForReference===undefined
        :row.stockForReference<=row.stockPerShare&&row.cashForReference!==undefined
          &&(row.cashPerShare>0)===(row.cashForReference>0))),
    '权益分派的登记、除权、发放日期或参考比例不符');
const rightsReference=z.object({...common,type:z.literal('rights-reference'),subscriptionPrice:z.number().finite().positive(),
  offeredRatio:z.number().finite().positive(),
}).strict().refine(row=>row.id===row.code+'@'+row.exDate&&row.recordDate<row.exDate&&row.code.endsWith('.SH'),
  '沪市配股须有对应的登记日、除权日与认购条款');
const action=z.union([distributionAction,rightsReference]);
export type CashAction=z.infer<typeof cashAction>;
export type CompanyAction=z.infer<typeof action>;
type Distribution=z.infer<typeof distributionAction>;
export type LockedDistribution={action:z.infer<typeof stockAction>;shares:number};
const reviewHold=z.object({code:common.code,exDate:day.optional(),filingDate:day,
  knownAt:stamp,revision:common.revision,reason:z.string().min(1),rights:z.literal(true).optional()}).strict();
export type ActionReviewHold=z.infer<typeof reviewHold>;
const correctionIndex=z.object({code:common.code,filingDate:day,knownAt:stamp,title:z.string().min(1),
  source:z.string().regex(/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/\d+\.(?:PDF|pdf)$/),
  purpose:z.literal('rights-result').optional(),
  verification:z.object({checkedAt:stamp,revision:common.revision}).strict().optional(),
}).strict();
export type CompanyActionCorrectionIndex=z.infer<typeof correctionIndex>;
export type CompanyActionIssue={code:string;exDate?:string;filingDate:string;knownAt:string;reason:string;revisions:string[];source?:string};
export type CompanyActionAssessment={actions:readonly CompanyAction[];issues:readonly CompanyActionIssue[]};
export type CompanyActionLookup=(date:string,at:Date,codes:string[])=>CompanyActionAssessment|readonly CompanyAction[];
export type ActionEvent={action:CompanyAction;stage:'confirmed'|'paid'|'shares-pending'|'shares-credited';date:string;shares:number;amount:number};
export type Receivable={action:Distribution;shares:number;amount:number};

const fmt=(stamp:Date)=>new Date(+stamp+28800000).toISOString().slice(0,10);
const cent=(n:number)=>Math.round((n+Number.EPSILON)*100)/100;
const stockRatio=(row:Distribution)=>row.type==='stock-distribution'?row.stockPerShare:0;
const referenceCash=(row:Distribution)=>row.cashForReference??row.cashPerShare;
const referenceStock=(row:Distribution)=>row.type==='stock-distribution'?(row.stockForReference??row.stockPerShare):0;
function sameTerms(a:CompanyAction,b:CompanyAction){
  if(a.recordDate!==b.recordDate||a.type!==b.type)return false;
  if(a.type==='rights-reference'||b.type==='rights-reference')return a.type==='rights-reference'&&b.type==='rights-reference'
    &&a.subscriptionPrice===b.subscriptionPrice&&a.offeredRatio===b.offeredRatio;
  return a.cashPerShare===b.cashPerShare&&referenceCash(a)===referenceCash(b)&&stockRatio(a)===stockRatio(b)
    &&referenceStock(a)===referenceStock(b)&&a.paymentDate===b.paymentDate
    &&(a.type!=='stock-distribution'||b.type==='stock-distribution'&&a.listingDate===b.listingDate);
}
const publicationDay=(row:CompanyAction)=>row.source.match(/\/finalpage\/(\d{4}-\d{2}-\d{2})\//)?.[1]??row.knownAt.slice(0,10);
const appliesTo=(hold:ActionReviewHold,row:CompanyAction)=>hold.code===row.code
  &&(hold.rights===true)===(row.type==='rights-reference')
  &&(hold.exDate?hold.exDate===row.exDate:row.exDate>=hold.filingDate);
const supersedes=(row:CompanyAction,hold:ActionReviewHold)=>hold.revision===row.revision||publicationDay(row)>hold.filingDate;

export const companyActionIndexDirectory=(directory:string,code:string)=>join(directory,'announcement-index',code);
export const companyActionIndexKey=(source:string)=>createHash('sha256').update(source).digest('hex');
// 已核原文仅涉及治理、章程或注册资本，没有变更股东分派实施条款。
const governanceNotices=[
  ['002320.SZ','2025-09-03','1224635246','《海南海峡航运股份有限公司利润分配管理规则》修订说明'],
  ['000895.SZ','2024-03-27','1219409395','关于调整利润分配政策及修订《公司章程》的公告'],
  ['600715.SH','2024-06-18','1220377646','文投控股股份有限公司关于修订公司《章程》及利润分配政策相关条款的公告'],
  ['688389.SH','2025-04-11','1223058459','深圳普门科技股份有限公司关于变更公司注册资本、调整利润分配政策、修订《公司章程》并办理工商变更登记的公告'],
] as const;
const governanceOnly=(row:CompanyActionCorrectionIndex)=>!row.purpose
  &&governanceNotices.some(([code,date,id,title])=>row.code===code&&row.filingDate===date
    &&row.source===`https://static.cninfo.com.cn/finalpage/${date}/${id}.PDF`&&row.title===title);
// CNINFO 2025-043 only adjusts the ex-price reference for 2025-042.
// Require both exact filings and their visibility. Never edit a booked distribution.
function reviewedReference(review:CompanyActionCorrectionIndex,rows:readonly CompanyAction[]){
  if(review.purpose||review.code!=='002029.SZ'||review.filingDate!=='2025-06-20'
    ||review.source!=='https://static.cninfo.com.cn/finalpage/2025-06-20/1223935029.PDF'
    ||review.title!=='七匹狼关于2024年年度权益分派实施的补充公告'
    ||Date.parse(review.knownAt)!==Date.parse('2025-06-20T15:59:59Z'))return;
  const matches=rows.filter(a=>a.id==='002029.SZ@2025-06-20');
  const a=matches[0];
  if(matches.length!==1||!a||a.type!=='cash-dividend'||a.code!==review.code||a.recordDate!=='2025-06-19'
    ||a.exDate!=='2025-06-20'||a.paymentDate!==a.exDate||a.cashPerShare!==0.1
    ||(a.cashForReference!==undefined&&a.cashForReference!==0.0955966)
    ||a.source!=='https://static.cninfo.com.cn/finalpage/2025-06-13/1223860679.PDF'
    ||Date.parse(a.knownAt)!==Date.parse('2025-06-13T15:59:59Z'))return;
  return {...a,cashForReference:0.0955966,knownAt:review.knownAt,source:review.source,
    revision:createHash('sha256').update(JSON.stringify([a.revision,review.source,0.0955966])).digest('hex')};
}
export function readCompanyActionIndexes(directory:string,code:string):CompanyActionCorrectionIndex[]{
  if(!common.code.safeParse(code).success)return [];
  const indexDir=companyActionIndexDirectory(directory,code);
  let files:string[];
  try{files=readdirSync(indexDir);}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
  return files.filter(file=>/^[a-f0-9]{64}\.json$/.test(file)).map(file=>{
    const row=correctionIndex.parse(JSON.parse(readFileSync(join(indexDir,file),'utf8')));
    if(row.code!==code||companyActionIndexKey(row.source)+'.json'!==file)throw Error(code+' 公司行动更正索引不符');
    return row;
  });
}

export class CompanyActionStore {
  private cache=new Map<string,{version:string; rows:CompanyAction[]; holds:ActionReviewHold[]}>();
  constructor(private directory:string){}
  forDate(date:string,now:Date,codes:readonly string[]):CompanyAction[]{
    return [...this.assess(date,now,codes).actions];
  }
  assess(date:string,now:Date,codes:readonly string[]):CompanyActionAssessment{
    if(!codes.length)return {actions:[],issues:[]};
    let files:string[];
    try{files=readdirSync(this.directory);}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {actions:[],issues:[]};throw error;}
    const owned=new Set(codes);
    const filings=new Map<string,CompanyAction[]>();
    const holds:ActionReviewHold[]=[];
    for(const file of files.filter(file=>/^\d{4}-\d{2}-\d{2}\.json$/.test(file)&&file.slice(0,10)<=date).sort()){
      const path=join(this.directory,file),version=String(statSync(path).mtimeMs);
      let snapshot=this.cache.get(path);
      if(!snapshot||snapshot.version!==version){
        const receipt=z.object({version:z.literal(1),actions:z.array(action),reviewHolds:z.array(reviewHold).default([])})
          .parse(JSON.parse(readFileSync(path,'utf8')));
        snapshot={version,rows:receipt.actions,holds:receipt.reviewHolds};
        this.cache.set(path,snapshot);
      }
      holds.push(...snapshot.holds.filter(row=>owned.has(row.code)&&Date.parse(row.knownAt)<=+now
        &&row.filingDate<=date&&(!row.exDate||row.exDate<=date)));
      for(const row of snapshot.rows){
        if(!owned.has(row.code)||Date.parse(row.knownAt)>+now||row.exDate>date)continue;
        const group=filings.get(row.id)??[];
        group.push(row);
        filings.set(row.id,group);
      }
    }
    const unresolved=[...owned].flatMap(code=>readCompanyActionIndexes(this.directory,code))
      .filter(row=>!governanceOnly(row)&&row.filingDate<=date&&Date.parse(row.knownAt)<=+now
        &&(!row.verification||Date.parse(row.verification.checkedAt)>+now));
    const pending=unresolved.filter(review=>{
      const group=filings.get(review.code+'@'+review.filingDate);
      const revised=group&&reviewedReference(review,group);
      if(!revised)return true;
      filings.set(revised.id,[revised]);
      return false;
    });
    const unresolvedCodes=new Set(pending.map(row=>row.code));
    const actions:CompanyAction[]=[],issues:CompanyActionIssue[]=pending.map(({code,filingDate,knownAt,source,purpose})=>({
      code,filingDate,knownAt,source,reason:purpose==='rights-result'?'已发现配股结果索引，原文待核':'已发现权益分派更正索引，原文待核',
      revisions:[],
    }));
    for(const rows of filings.values()){
      rows.sort((a,b)=>publicationDay(b).localeCompare(publicationDay(a))||Date.parse(b.knownAt)-Date.parse(a.knownAt));
      const latest=rows[0]!;
      if(rows.some(row=>!sameTerms(row,latest))){
        issues.push({code:latest.code,exDate:latest.exDate,filingDate:publicationDay(latest),knownAt:latest.knownAt,
          reason:'实施公告条款冲突',revisions:[...new Set(rows.map(row=>row.revision))].sort()});
      }else if(!unresolvedCodes.has(latest.code)&&!holds.some(hold=>appliesTo(hold,latest)&&!supersedes(latest,hold))){
        actions.push(latest);
      }
    }
    for(const hold of holds){
      if(actions.some(row=>appliesTo(hold,row)&&supersedes(row,hold)))continue;
      const {revision,exDate,rights:_,...issue}=hold;
      if(!issues.some(row=>row.code===issue.code&&row.exDate===exDate&&row.revisions.includes(revision)))
        issues.push({...issue,...(exDate?{exDate}:{}),revisions:[revision]});
    }
    return {actions,issues};
  }
}

const companyActionGapSuffix=' 公司行动公告待核';
export const companyActionGap=(code:string)=>code+companyActionGapSuffix;
export const isCompanyActionGap=(gap:string)=>gap.endsWith(companyActionGapSuffix);

export function blockUnverifiedActions(day:FundDay,history:readonly FundDay[],assessment:CompanyActionAssessment){
  const booked=[...history,day].flatMap(record=>record.corporateActions??[]).map(event=>event.action);
  const applies=(issue:CompanyActionIssue)=>{
    const concerns=(action:CompanyAction)=>action.code===issue.code&&(!issue.exDate||action.exDate===issue.exDate);
    return day.positions.some(p=>p.code===issue.code&&(!issue.exDate||p.bought<issue.exDate))
      ||day.pending.some(order=>order.code===issue.code&&(!issue.exDate||day.date===issue.exDate))
      ||day.receivables?.some(row=>concerns(row.action))||booked.some(concerns);
  };
  const issues=assessment.issues.filter(applies);
  for(const row of assessment.actions){
    const previous=booked.find(action=>action.id===row.id&&!sameTerms(action,row));
    if(previous)issues.push({code:row.code,exDate:row.exDate,filingDate:publicationDay(row),knownAt:row.knownAt,
      reason:'经核验条款与已记账权益不一致',revisions:[previous.revision,row.revision]});
  }
  day.gaps=day.gaps.filter(gap=>!isCompanyActionGap(gap));
  if(issues.length){
    day.gaps.push(...[...new Set(issues.map(issue=>issue.code))].map(companyActionGap));
    day.companyActionIssues=issues;
  }else delete day.companyActionIssues;
  return assessment.actions.filter(row=>!issues.some(issue=>issue.code===row.code&&(!issue.exDate||issue.exDate===row.exDate)));
}

/** Gross cash is released at settlement on the documented payment date. */
export function applyCashActions(day:FundDay,history:readonly FundDay[],actions:readonly CompanyAction[],settlement:boolean) {
  const applied=[...history,day].flatMap(prev=>prev.corporateActions??[]);
  const confirmed=new Set(applied.filter(event=>event.stage==='confirmed'||event.stage==='paid').map(event=>event.action.id));
  const recorded=new Set(applied.filter(event=>event.stage==='shares-pending'||event.stage==='shares-credited').map(event=>event.action.id));
  for(const row of actions){
    if(row.exDate>day.date||row.type==='rights-reference')continue;
    const record=history.find(prev=>prev.date===row.recordDate);
    const shares=record?.positions.find(pos=>pos.code===row.code)?.shares??0;
    if(!shares)continue;
    if(row.cashPerShare>0&&!confirmed.has(row.id)){
      const entitlement={action:row,shares,amount:cent(row.cashPerShare*shares)};
      (day.receivables??=[]).push(entitlement);
      (day.corporateActions??=[]).push({...entitlement,stage:'confirmed',date:day.date});
      confirmed.add(row.id);
    }
    if(row.type==='stock-distribution'&&!recorded.has(row.id)){
      const exact=shares*row.stockPerShare;
      const added=Math.round(exact);
      const position=day.positions.find(pos=>pos.code===row.code);
      if(!position||position.shares!==shares||Math.abs(exact-added)>1e-8){
        const gap=row.code+' 送转股份或零碎股待核';
        if(!day.gaps.includes(gap))day.gaps.push(gap);
        continue;
      }
      position.shares+=added;
      const pending=day.date<row.listingDate;
      if(pending)(position.lockedDistributions??=[]).push({action:row,shares:added});
      (day.corporateActions??=[]).push({action:row,stage:pending?'shares-pending':'shares-credited',date:day.date,shares:added,amount:0});
      recorded.add(row.id);
    }
  }
  for(const position of day.positions){
    if(!position.lockedDistributions?.length)continue;
    position.lockedDistributions=position.lockedDistributions.filter(lock=>{
      if(lock.action.listingDate>day.date)return true;
      const verified=actions.find(row=>row.id===lock.action.id&&sameTerms(row,lock.action));
      const gap=position.code+' 送转股份上市日期待核';
      if(!verified){
        if(!day.gaps.includes(gap))day.gaps.push(gap);
        return true;
      }
      day.gaps=day.gaps.filter(message=>message!==gap);
      (day.corporateActions??=[]).push({action:verified,stage:'shares-credited',date:day.date,shares:lock.shares,amount:0});
      return false;
    });
    if(!position.lockedDistributions.length)delete position.lockedDistributions;
  }
  if(!settlement)return;
  for(const receivable of day.receivables??[]){
    if(receivable.action.paymentDate>day.date)continue;
    const corroborated=actions.some(row=>row.id===receivable.action.id&&sameTerms(row,receivable.action));
    if(!corroborated)continue;
    day.cash=cent(day.cash+receivable.amount);
    (day.corporateActions??=[]).push({...receivable,stage:'paid',date:day.date});
  }
  const paid=new Set((day.corporateActions??[]).filter(event=>event.stage==='paid').map(event=>event.action.id));
  if(day.receivables)day.receivables=day.receivables.filter(row=>!paid.has(row.action.id));
}

export function exclusionReference(previous:number, actions:readonly CompanyAction[], code:string,date:string){
  const matching=actions.filter(row=>row.code===code&&row.exDate===date);
  if(matching.length!==1)return previous;
  const row=matching[0]!;
  const reference=row.type==='rights-reference'
    ?cent((previous+row.subscriptionPrice*row.offeredRatio)/(1+row.offeredRatio))
    :cent((previous-referenceCash(row))/(1+referenceStock(row)));
  return reference>0?reference:previous;
}

export function accountEquity(day:FundDay) {
  return cent(day.cash+day.positions.reduce((value,position)=>value+position.shares*position.close,0)+
    (day.receivables??[]).reduce((value,row)=>value+row.amount,0));
}

export function observationOn(date:string, now:Date){
  if(fmt(now)<=date)return now;
  return new Date(date+'T23:59:59+08:00');
}

// Server evidence is indexed once per trial. Local conflicts and pending corrections remain binding.
const historicalSource=z.string().regex(/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/\d+\.(?:PDF|pdf)$/);
const historicalPack=z.object({
  schema:z.literal('chives-distributions-v1'),through:day,
  actions:z.array(distributionAction).max(60000),
  reviews:z.array(correctionIndex).max(60000),
  missing:z.array(z.object({code:common.code,filingDate:day,exDate:day}).strict()).max(60000),
}).strict();
export function historicalDistributions(payload:unknown,local:Pick<CompanyActionStore,'assess'>,checked?:Buffer){
  const pack=historicalPack.parse(payload);
  if(checked){
    if(createHash('sha256').update(checked).digest('hex')!=='57f9cee81b4e729e5bd1640b9ea8b06ec6f61df16c6eab7889749a80d9a590b1')
      throw Error('已核分派记录摘要不符');
    const rows=z.array(distributionAction).parse(JSON.parse(checked.toString('utf8')));
    // 一心堂原公告误写派息日。两份更正文件都匹配才采用更正后的实施条款。
    const corrections=[
  {
    "code": "002727.SZ",
    "filingDate": "2026-09-19",
    "knownAt": "2026-09-19T15:59:59.000Z",
    "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572158.PDF",
    "title": "2026年中期权益分派实施公告（更正后）"
  },
  {
    "code": "002727.SZ",
    "filingDate": "2026-09-19",
    "knownAt": "2026-09-19T15:59:59.000Z",
    "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572157.PDF",
    "title": "2026年中期权益分派实施的更正公告"
  }
];
    for(const term of rows){
      const gaps=pack.missing.filter(g=>g.code===term.code&&g.exDate===term.exDate);
      const amended=term.id==='002727.SZ@2026-09-24';
      const resolved=amended?corrections.map(expected=>pack.reviews.filter(row=>
        Object.keys(row).length===Object.keys(expected).length&&
        Object.entries(expected).every(([k,v])=>row[k as keyof typeof row]===v))):[];
      if(resolved.some(group=>group.length!==1))continue;
      if(gaps.length!==1||gaps[0]!.filingDate!==(amended?'2026-09-17':publicationDay(term))||term.exDate>pack.through||
         pack.actions.some(a=>a.id===term.id))continue;
      if(amended)pack.reviews=pack.reviews.filter(row=>!resolved.some(group=>group[0]===row));
      pack.actions.push(term);
      pack.missing=pack.missing.filter(g=>g!==gaps[0]);
    }
  }
  const byCode=new Map<string,Distribution[]>(),reviews=new Map<string,CompanyActionCorrectionIndex[]>();
  function verify(source:string,date:string,at:string){
    historicalSource.parse(source);
    if(!source.includes('/'+date+'/')||date>pack.through||Date.parse(at)!==Date.parse(date+'T23:59:59+08:00'))
      throw Error('公告来源与可见时间不一致');
  }
  for(const row of pack.actions){
    const date=publicationDay(row);
    verify(row.source,date,row.knownAt);
    if(date>row.recordDate||row.exDate>pack.through)throw Error('公告或除权日超出已核范围');
    const group=byCode.get(row.code)??[];
    group.push(row);byCode.set(row.code,group);
  }
  const gaps=new Map<string,typeof pack.missing>();
  for(const row of pack.missing){
    if(row.filingDate>=row.exDate||row.exDate>pack.through)throw Error('分派缺口日期无效');
    const list=gaps.get(row.code)??[];
    list.push(row);gaps.set(row.code,list);
  }
  for(const row of pack.reviews){
    verify(row.source,row.filingDate,row.knownAt);
    if(row.verification)throw Error('公共索引不能自行解除复核');
    if(governanceOnly(row))continue;
    const group=reviews.get(row.code)??[];
    group.push(row);reviews.set(row.code,group);
  }
  return (date:string,now:Date,codes:readonly string[]):CompanyActionAssessment=>{
    const base=local.assess(date,now,codes);
    if(date>pack.through)return base;
    const issues=[...base.issues],result=new Map(base.actions.map(a=>[a.id,a]));
    for(const code of new Set(codes)){
      for(const gap of gaps.get(code)??[]){
        if(gap.exDate>date||result.has(code+'@'+gap.exDate))continue;
        issues.push({...gap,knownAt:gap.filingDate+'T15:59:59.000Z',reason:'历史分派缺少已核实施条款',revisions:[]});
      }
      const terms=byCode.get(code)??[];
      const revisions=new Map<string,Distribution>();
      for(const review of reviews.get(code)??[]){
        if(review.filingDate>date||Date.parse(review.knownAt)>+now)continue;
        const revised=reviewedReference(review,terms);
        if(revised){
          revisions.set(revised.id,revised);
          const prior=result.get(revised.id);
          if(prior&&reviewedReference(review,[prior]))result.set(revised.id,revised);
          continue;
        }
        issues.push({code,filingDate:review.filingDate,knownAt:review.knownAt,source:review.source,
          reason:'历史公告变更待核',revisions:[]});
      }
      for(const term of terms){
        const item=revisions.get(term.id)??term;
        if(item.exDate>date||Date.parse(item.knownAt)>+now)continue;
        const existing=result.get(item.id);
        if(!existing)result.set(item.id,item);
        else if(!sameTerms(existing,item))issues.push({code,exDate:item.exDate,filingDate:publicationDay(item),
          knownAt:item.knownAt,reason:'公共分派条款冲突',revisions:[existing.revision,item.revision]});
      }
    }
    return {actions:[...result.values()].filter(a=>!issues.some(i=>i.code===a.code&&(!i.exDate||a.exDate===i.exDate))),issues};
  };
}
