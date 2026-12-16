import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { callGateway, type GatewayOptions } from '../dashboard/gateway.js';
import { companyActionIndexDirectory, companyActionIndexKey, readCompanyActionIndexes,
  type ActionReviewHold, type CompanyAction, type CompanyActionCorrectionIndex } from './company-actions.js';
import type { SignalDraft } from '../events/signals.js';

const datePattern=String.raw`(\d{4})(?:年|[/.-])(\d{1,2})(?:月|[/.-])(\d{1,2})日?`;
const implementation=/(?:权益分派|分红派息|现金分红|利润分配|转增股本)(?:的)?实施|实施(?:权益分派|分红派息)/;
const rightsResult=/A股配股发行结果(?:的)?公告/;
const revisionNotice=/更正|补充|取消|终止|暂缓/;
const distributionTerms=/权益分派|分红派息|现金分红|现金红利|利润分配|转增股本/;
const isCorrection=(title:string)=>revisionNotice.test(title)
  &&(implementation.test(title)||/(权益分派|分红派息)/.test(title)&&!/预案|议案/.test(title));
const filingUrl=/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/\d+\.PDF$/;
const day=(at:Date)=>new Date(+at+28800000).toISOString().slice(0,10);
const compact=(text:string)=>text.normalize('NFKC').replace(/\s+/g,'').replace(/[，、]/g,',');
const symbols=(codes:readonly string[])=>[...new Set(codes)].filter(code=>/^\d{6}\.(SH|SZ|BJ)$/.test(code));
const correctionReview='更正、补充或撤销公告待复核';

type Filing={date:string;title:string;url:string};
type Document={url:string;content_sha256:string;truncated:boolean;text:string};
type Normalized={action:CompanyAction}|{pending:string;hold?:ActionReviewHold};

function parsedDate(match:RegExpMatchArray,from=1){
  const raw=[match[from]!,match[from+1]!.padStart(2,'0'),match[from+2]!.padStart(2,'0')].join('-');
  const time=Date.parse(raw);
  if(Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===raw)return raw;
}

function labeledDates(text:string,before:string,after=''){
  const matches=Array.from(text.matchAll(new RegExp(before+datePattern+after,'g')));
  return [...new Set(matches.flatMap(match=>parsedDate(match)??[]))];
}

function oneDate(...groups:string[][]){
  const values=new Set(groups.flat());
  return values.size===1?[...values][0]:undefined;
}

function ratios(text:string,expression:RegExp){
  return [...new Set(Array.from(text.matchAll(expression),match=>Number(match[2])/Number(match[1]||1)))];
}

function dilutedStockTerms(text:string,cashPerShare:number,stockPerShare:number){
  // Standard holdings qualify when the implementation excludes only the issuer's buyback account.
  const recipients=text.match(/分派对象:(.{1,700}?)(?=3[.、])/)?.[1]??'';
  if(!/全体股东[。.]?\(公司回购专用证券账户除外\)/.test(text)
    &&!(recipients.includes('登记在册的本公司全体股东。')
      &&recipients.endsWith('公司通过回购专用证券账户所持有的本公司股份,不参与本次权益分派。')
      &&!recipients.includes('除外')))return;
  const readings=Array.from(text.matchAll(
    /\((?:前收盘价格?|股权登记日收盘价)[-−](\d+(?:\.\d+)?)\)(?:÷|\/)\(1\+(\d+(?:\.\d+)?)\)/g));
  if(!readings.length)return;
  const cashForReference=Number(readings[0]![1]),stockForReference=Number(readings[0]![2]);
  if(readings.some(match=>Number(match[1])!==cashForReference||Number(match[2])!==stockForReference))return;
  if(cashForReference>cashPerShare||(cashPerShare>0)!==(cashForReference>0)
    ||!(stockForReference>0&&stockForReference<=stockPerShare))return;
  return {cashForReference,stockForReference};
}

function officialSource(code:string,filing:Filing){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(filing.date))return;
  const filingDay=new Date(filing.date+'T00:00:00+08:00');
  if(!Number.isFinite(+filingDay)||day(filingDay)!==filing.date)return;
  if(filingUrl.test(filing.url)&&filing.url.includes('/'+filing.date+'/'))return filing.url;
  const link=URL.parse(filing.url);
  if(!link||!['http:','https:'].includes(link.protocol)||link.host!=='www.cninfo.com.cn'
      ||link.pathname!=='/new/disclosure/detail'||link.username||link.password||link.hash
      ||link.searchParams.get('stockCode')!==code.slice(0,6))return;
  const ids=link.searchParams.getAll('announcementId');
  const days=link.searchParams.getAll('announcementTime');
  if(ids.length!==1||!/^\d+$/.test(ids[0]!)||days.length!==1||days[0]!.slice(0,10)!==filing.date)return;
  return `https://static.cninfo.com.cn/finalpage/${filing.date}/${ids[0]}.PDF`;
}

export function normalizeDistribution(code:string,filing:Filing,document:Document,knownAt:Date):Normalized {
  const source=officialSource(code,filing),revision=document.content_sha256;
  const text=compact(document.text);
  const title=compact(filing.title),corrective=isCorrection(title);
  const rights=rightsResult.test(title);
  if(!source||document.url!==filing.url||!/^[a-f0-9]{64}$/.test(revision)||document.truncated
      ||!text.slice(0,270).includes('证券代码:'+code.slice(0,6))
      ||(rights?!rightsResult.test(text):corrective?!distributionTerms.test(text):!implementation.test(title))
      ||filing.date>day(knownAt)){
    return {pending:'原始公告身份、日期或完整性待核'};
  }
  if(rights){
    const recordDate=oneDate(labeledDates(text,'股权登记日[:(]?'),labeledDates(text,'','\\(股权登记日\\)'));
    const exDate=oneDate(labeledDates(text,'本公告刊登当日\\(','.{0,85}?除权基准日'),
      labeledDates(text,'A股股票自','日起?复牌'));
    const prices=new Set(Array.from(text.matchAll(/每股人民币(\d+(?:\.\d+)?)元的价格|配股价格(?:为|:)(\d+(?:\.\d+)?)元\/股/g),
      match=>Number(match[1]??match[2])));
    const subscriptionPrice=[...prices][0],offer=ratios(text,/每(\d+)股配售(\d+(?:\.\d+)?)股/g);
    const offeredRatio=offer[0];
    const confirmed=/(?:故|因此|确认)本次[^。]{0,32}A股配股发行成功。/.test(text);
    if(!revisionNotice.test(title)&&confirmed&&code.endsWith('.SH')&&recordDate&&exDate&&recordDate<exDate
      &&filing.date<=exDate&&prices.size===1&&subscriptionPrice!==undefined&&Number.isFinite(subscriptionPrice)&&subscriptionPrice>0
      &&offer.length===1&&offeredRatio!==undefined&&Number.isFinite(offeredRatio)&&offeredRatio>0){
      return {action:{type:'rights-reference',id:code+'@'+exDate,code,recordDate,exDate,
        knownAt:knownAt.toISOString(),source,revision,subscriptionPrice,offeredRatio:Number(offeredRatio.toPrecision(15))}};
    }
    const reason='配股结果、登记日或除权参考条款待核';
    return {pending:reason,hold:{code,...(exDate?{exDate}:{}),filingDate:filing.date,
      knownAt:knownAt.toISOString(),revision,reason,rights:true}};
  }
  const adjustments=text.replace(/差异化分红送转[:：]否/g,'');
  const differential=/差异化(?:分红送转|分红方案|权益分派)|(?:除权前|现有|公司)总股本(?:折算|摊薄)|按(?:公司)?(?:现有)?总股本折算/.test(adjustments);
  const table=Array.from(text.matchAll(new RegExp(String.raw`股权登记日最后交易日(?:除权\(息\)日)?现金红利发放日(?:除权\(息\))?日?A股`+
    datePattern+String.raw`(?:[-—－]|(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}))`+datePattern+datePattern,'g')));
  const tableDates=(start:number)=>table.flatMap(row=>parsedDate(row,start)??[]);
  const stockTable=Array.from(text.matchAll(new RegExp(String.raw`(?:新增无限售条件流通股份股权登记日除权\(息\)日上市日|股权登记日除权\(息\)日新增无限售条件流通股份上市日|新增无限售条件流通股股权登记日除权\(息\)日份上市日)`+
    datePattern+datePattern+datePattern,'g')));
  const stockDates=(start:number)=>stockTable.flatMap(row=>parsedDate(row,start)??[]);
  const combinedTable=Array.from(text.matchAll(new RegExp(String.raw`(?:股权登记日除权\(息\)日新增无限售条件流通股份上市日现金红利发放日|新增无限售条件流股权登记日除权\(息\)日现金红利发放日通股份上市日)`+
    datePattern+datePattern+datePattern+datePattern,'g')));
  const combinedDates=(start:number)=>combinedTable.flatMap(row=>parsedDate(row,start)??[]);
  const recordDate=oneDate(labeledDates(text,'股权登记日(?:为:?|:)'),tableDates(1),stockDates(1),combinedDates(1));
  const exDate=oneDate(labeledDates(text,'除权(?:除息|\\(息\\))日(?:为:?|:)'),tableDates(4),stockDates(4),combinedDates(4));
  const unresolved=(reason:string,protect:boolean):Normalized=>({pending:reason,...(protect?{hold:{
    code,...(exDate&&!corrective?{exDate}:{}),filingDate:filing.date,knownAt:knownAt.toISOString(),revision,reason,
  }}:{})});
  // A date in a correction may be the replacement date. It cannot prove which earlier entitlement still applies.
  if(corrective)return unresolved(correctionReview,true);
  if(!recordDate||!exDate||filing.date>recordDate||exDate<=recordDate){
    return unresolved('股权登记日或除权日缺失、冲突',!!exDate);
  }
  const amounts=ratios(text,/每(\d*)股(?:(?:人民币)?(?:派发?|分配)(?:现金(?:红利|股利))?|现金(?:红利|股利))(?:人民币)?(\d+(?:\.\d+)?)元(?:人民币现金|人民币)?\(含税/g);
  const bonus=ratios(text,/每(\d*)股(?:派)?送(?:红股|股利)?(\d+(?:\.\d+)?)股/g);
  const transfers=ratios(text,/每(\d*)股转增(?:股份?)?(\d+(?:\.\d+)?)股/g);
  if([amounts,bonus,transfers].some(values=>values.length>1)){
    return unresolved('公告列出多组分派比例',true);
  }
  const cashPerShare=amounts[0]??0;
  const stockPerShare=(bonus[0]??0)+(transfers[0]??0);
  const referenceCash=[...new Set(Array.from(text.matchAll(
    /股权登记日收盘价[-−](\d+(?:\.\d+)?)元\/(?:股|份)/g),match=>Number(match[1])))];
  const diluted=differential&&stockPerShare?dilutedStockTerms(text,cashPerShare,stockPerShare):undefined;
  if(differential&&(stockPerShare?!diluted:referenceCash.length!==1||!(referenceCash[0]!>0&&referenceCash[0]!<=cashPerShare))){
    return unresolved('差异化分派需核对交易所调整口径',true);
  }
  if(!stockPerShare&&/(?:同时以资本公积金|不派发现金红利|转增后(?:公司)?总股本增至)/.test(text)&&!/(?:不转增|不以(?:资本)?公积金转增)/.test(text)){
    return unresolved('送转比例未能核实',true);
  }
  if(!cashPerShare&&!stockPerShare)return unresolved('普通现金或送转比例待核',true);
  const stockOnly=!!stockTable.length&&text.includes('转增股本方案')&&text.includes('转增股本实施办法')&&!/现金|派息/.test(text);
  if(!cashPerShare&&stockPerShare&&!stockOnly&&!/不(?:派发|分配)现金(?:股利|红利)|不进行现金分红/.test(text)){
    return unresolved('分派是否包含现金尚待核实',true);
  }
  const paymentDate=cashPerShare?oneDate(labeledDates(text,'现金红利(?:发放日(?:为:?|:)|将于)'),
    labeledDates(text,'现金红利于'),tableDates(7),combinedDates(10)):exDate;
  if(!paymentDate||paymentDate<exDate)return unresolved('现金红利发放日缺失、冲突',true);
  const base={id:code+'@'+exDate,code,recordDate,exDate,paymentDate,knownAt:knownAt.toISOString(),cashPerShare,source,revision};
  if(!stockPerShare)return {action:{...base,type:'cash-dividend',
    ...(differential?{cashForReference:referenceCash[0]!}:{})}};
  const listingDate=oneDate(labeledDates(text,'(?:流通股(?:的)?起始交易日|新增(?:无限售条件流通)?股份(?:的)?上市(?:流通)?日|流通股(?:的)?上市起始日)(?:为:?|:)'),stockDates(7),combinedDates(7));
  if(!listingDate||listingDate<exDate)return unresolved('送转上市或可交易日期待核',true);
  return {action:{...base,type:'stock-distribution',stockPerShare,listingDate,...diluted}};
}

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
