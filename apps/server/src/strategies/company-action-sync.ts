import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { callGateway, type GatewayOptions } from '../dashboard/gateway.js';
import { companyActionIndexDirectory, companyActionIndexKey, readCompanyActionIndexes,
  type ActionReviewHold, type CompanyAction, type CompanyActionCorrectionIndex } from './company-actions.js';
import type { SignalDraft } from '../events/signals.js';

import {implementation,rightsResult,isCorrection,day,compact,symbols,correctionReview,officialSource,normalizeDistribution,type Filing,type Document} from './distribution-notice.js';
export {normalizeDistribution} from './distribution-notice.js';

function writeAtomic(file:string,data:unknown){
  const draft=file+'.'+randomUUID()+'.tmp';
  writeFileSync(draft,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
  renameSync(draft,file);
}

function saveCorrectionIndex(directory:string,row:CompanyActionCorrectionIndex){
  const indexDir=companyActionIndexDirectory(directory,row.code);
  mkdirSync(indexDir,{recursive:true});
  writeAtomic(join(indexDir,companyActionIndexKey(row.source)+'.json'),row);
}

async function freshNotice<T>(options:GatewayOptions,args:Record<string,unknown>){
  const request=async()=>{
    const response=await callGateway<T>(options,'company_announcements',args);
    if(response.stale||response.status!=='ok'||!response.data)throw Error('公司行动公告暂缺新鲜数据');
    return response.data;
  };
  try{return await request();}
  catch{
    await delay(350);
    return request();
  }
}

export class CompanyActionSync {
  private checks=new Map<string,{nextAt:number;verified:boolean}>();
  constructor(private directory:string,private gateway:string,private now:()=>Date,
    private readonly announce?:(signals:readonly SignalDraft[])=>unknown){}
  coverage(codes:readonly string[],at=this.now()){
    const requested=symbols(codes);
    const verified=requested.filter(code=>{
      const check=this.checks.get(code);
      return check?.verified&&check.nextAt>+at;
    });
    return {expected:requested.length,verified:verified.length};
  }
  async tick(codes:readonly string[],lookbackDays=65){
    const until=this.now();
    const candidates=symbols(codes).filter(code=>(this.checks.get(code)?.nextAt??0)<=+until).slice(0,4);
    if(!candidates.length)return {checked:0,actions:0,pending:0};
    for(const code of candidates)this.checks.set(code,{nextAt:+until+5*60_000,verified:false});
    const begin=day(new Date(+until-lookbackDays*86_400_000)),end=day(until);
    const options={baseUrl:this.gateway,timeoutMs:12_000};
    const actions:CompanyAction[]=[];
    const reviewHolds:ActionReviewHold[]=[];
    const observedIndexes=new Map<string,CompanyActionCorrectionIndex>();
    const verifiedIndexes:Array<{index:CompanyActionCorrectionIndex;revision:string}>=[];
    let pending=0;
    const evidenceDir=join(this.directory,'announcement-evidence');
    mkdirSync(evidenceDir,{recursive:true});
    const outcomes=await Promise.allSettled(candidates.map(async code=>{
      let offset=0;
      const filings=new Map<string,Filing>();
      const indexes=new Map(readCompanyActionIndexes(this.directory,code).map(row=>[row.source,row]));
      while(true){
        type SearchPage={code:string;announcements:Filing[];next_offset:number|null};
        const result=await freshNotice<SearchPage>(options,{code,start:begin,end,limit:100,offset});
        const next=result.next_offset;
        if(result.code!==code||next!==null&&(!(next>offset)||next>1000))
          throw Error(code+' 公告检索结果不全');
        for(const filing of result.announcements){
          const title=compact(filing.title);
          const rights=rightsResult.test(title);
          if(!isCorrection(title)&&!rights){
            if(implementation.test(title))filings.set(filing.url,filing);
            continue;
          }
          const source=officialSource(code,filing),observed=this.now();
          if(!source||filing.date>day(observed))continue;
          if(!indexes.has(source)){
            const index:CompanyActionCorrectionIndex={code,source,filingDate:filing.date,knownAt:observed.toISOString(),
              title:filing.title,...(rights?{purpose:'rights-result'}:{})};
            // Archive the issuer's index entry before any further page or PDF request can fail.
            saveCorrectionIndex(this.directory,index);
            indexes.set(source,index);
            observedIndexes.set(code+'@'+source,index);
          }
          filings.set(source,filing);
        }
        if(next===null)break;
        offset=next;
      }
      for(const index of indexes.values()){
        if(index.verification)continue;
        observedIndexes.set(code+'@'+index.source,index);
        if(!filings.has(index.source))filings.set(index.source,{date:index.filingDate,title:index.title,url:index.source});
      }
      let missing=0,pendingForCode=0;
      for(const [filingKey,filing] of filings){
        const index=indexes.get(filingKey);
        const source=await freshNotice<Document>(options,{url:filing.url,max_chars:60000}).catch(()=>undefined);
        if(!source){missing++;continue;}
        const key=source.content_sha256;
        if(!/^[a-f0-9]{64}$/.test(key))throw Error(code+' 公告缺少原文摘要');
        const path=join(evidenceDir,key+'.json');
        const observed=this.now();
        const previous=existsSync(path)?JSON.parse(readFileSync(path,'utf8')) as
           {observedAt:string;code:string;action?:CompanyAction;hold?:ActionReviewHold}:undefined;
        const verifiedAt=previous?.code===code?Date.parse(previous.action?.knownAt??previous.hold?.knownAt??''):NaN;
        const parsed=normalizeDistribution(code,filing,source,verifiedAt<=+observed?new Date(verifiedAt):observed);
        if(!previous||!previous.action&&('action' in parsed||!previous.hold&&parsed.hold))writeAtomic(path,{code,filing,
          observedAt:previous?.observedAt??observed.toISOString(),document:source,...parsed});
        if('action' in parsed){
          actions.push(parsed.action);
          if(index&&!index.verification)verifiedIndexes.push({index,revision:key});
        }
        else {
          pending++;
          pendingForCode++;
          if(parsed.hold){
            reviewHolds.push(parsed.hold);
            if(index&&!index.verification)verifiedIndexes.push({index,revision:key});
          }else if(index&&!index.verification)missing++;
        }
      }
      if(missing)throw Error(code+` 有 ${missing} 份实施公告原文待补`);
      return pendingForCode===0;
    }));
    if(actions.length||reviewHolds.length){
      const file=join(this.directory,end+'.json');
      type Snapshot={actions:CompanyAction[];reviewHolds?:ActionReviewHold[]};
      const existing:Snapshot=existsSync(file)?JSON.parse(readFileSync(file,'utf8')) as Snapshot:{actions:[]};
      const records=readdirSync(this.directory).filter(name=>/^\d{4}-\d{2}-\d{2}\.json$/.test(name))
        .map(name=>JSON.parse(readFileSync(join(this.directory,name),'utf8')) as Snapshot);
      const archived=new Set(records.flatMap(record=>record.actions).map(row=>row.id+'@'+row.revision));
      const holdKey=(row:ActionReviewHold)=>[row.code,row.revision,row.exDate??''].join('@');
      const held=new Set(records.flatMap(record=>record.reviewHolds??[]).map(holdKey));
      const incoming=[...new Map(actions.filter(row=>!archived.has(row.id+'@'+row.revision))
        .map(row=>[row.id+'@'+row.revision,row])).values()].sort((a,b)=>a.id.localeCompare(b.id));
      const holds=[...new Map(reviewHolds.filter(row=>!held.has(holdKey(row)))
        .map(row=>[holdKey(row),row])).values()].sort((a,b)=>a.code.localeCompare(b.code));
      if(incoming.length||holds.length)writeAtomic(file,{version:1,actions:[...existing.actions,...incoming],
        reviewHolds:[...existing.reviewHolds??[],...holds]});
    }
    for(const {index,revision} of verifiedIndexes){
      saveCorrectionIndex(this.directory,{...index,verification:{checkedAt:this.now().toISOString(),revision}});
    }
    if(this.announce){
      const signals:SignalDraft[]=[
        ...[...observedIndexes.values()].map((row):SignalDraft=>({kind:'data.revised',source:'company-announcements',subject:row.code,
          key:'index@'+companyActionIndexKey(row.source),occurredAt:row.knownAt,payload:{status:'原文待核',
            filingDate:row.filingDate,source:row.source,title:row.title}})),
        ...actions.map((row):SignalDraft=>({kind:'data.ready',source:'company-announcements',subject:row.code,
          key:row.id+'@'+row.revision,occurredAt:row.knownAt,payload:{action:row.type,recordDate:row.recordDate,exDate:row.exDate,
            ...(row.type==='rights-reference'?{subscriptionPrice:row.subscriptionPrice,offeredRatio:row.offeredRatio}
              :{paymentDate:row.paymentDate}),sha256:row.revision,source:row.source}})),
        ...reviewHolds.map((row):SignalDraft=>({kind:'data.revised',source:'company-announcements',subject:row.code,
          key:row.reason===correctionReview&&!row.exDate?'correction-review@'+row.revision:row.revision,
          occurredAt:row.knownAt,payload:{status:'需复核',reason:row.reason,
            filingDate:row.filingDate,exDate:row.exDate,sha256:row.revision}})),
      ];
      try{this.announce(signals);}
      catch(error){
        for(const code of candidates)this.checks.delete(code);
        throw error;
      }
    }
    const nextAt=+this.now()+2*60*60_000;
    for(const [index,outcome] of outcomes.entries()){
      if(outcome.status==='fulfilled')this.checks.set(candidates[index]!,{nextAt,verified:outcome.value});
    }
    const failures=outcomes.filter(result=>result.status==='rejected');
    if(failures.length)throw Error(`公司行动公告同步失败 ${failures.length}/${candidates.length} · ${failures
       .map(result=>result.reason instanceof Error?result.reason.message:'来源请求失败').join('；')}`);
    return {checked:candidates.length,actions:actions.length,pending};
  }
}
