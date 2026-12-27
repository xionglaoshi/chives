import type {ActionReviewHold,CompanyAction} from './company-actions.js';
const datePattern=String.raw`(\d{4})(?:年|[/.-])(\d{1,2})(?:月|[/.-])(\d{1,2})日?`;
export const implementation=/(?:权益分派|分红派息|现金分红|利润分配|转增股本)(?:的)?实施|实施(?:权益分派|分红派息)/;
export const rightsResult=/A股配股发行结果(?:的)?公告/;
const revisionNotice=/更正|补充|取消|终止|暂缓/;
const distributionTerms=/权益分派|分红派息|现金分红|现金红利|利润分配|转增股本/;
export const isCorrection=(title:string)=>revisionNotice.test(title)
  &&(implementation.test(title)||/(权益分派|分红派息)/.test(title)&&!/预案|议案/.test(title));
const filingUrl=/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/\d+\.(?:PDF|pdf)$/;
export const day=(at:Date)=>new Date(+at+28800000).toISOString().slice(0,10);
export const compact=(text:string)=>text.normalize('NFKC').replace(/\s+/g,'').replace(/[，、]/g,',');
export const symbols=(codes:readonly string[])=>[...new Set(codes)].filter(code=>/^\d{6}\.(SH|SZ|BJ)$/.test(code));
export const correctionReview='更正、补充或撤销公告待复核';

export type Filing={date:string;title:string;url:string};
export type Document={url:string;content_sha256:string;truncated:boolean;text:string};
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

export function officialSource(code:string,filing:Filing){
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
      ||!new RegExp(`(?:证券|股票)代码:${code.slice(0,6)}(?![0-9])`).test(text.slice(0,270))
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
  const buybackReferences=Array.from(text.matchAll(
    /(?:除权除息价计算时|计算除息价时),每股现金红利应以(\d+(?:\.\d+)?)元\/股计算\(每股现金红利=现金分红总额÷总股本/g),m=>Number(m[1]));
  const differential=buybackReferences.length>0||/差异化(?:分红送转|分红方案|权益分派)|(?:除权前|现有|公司)总股本(?:折算|摊薄)|按(?:公司)?(?:现有)?总股本折算/.test(adjustments);
  const table=Array.from(text.matchAll(new RegExp(String.raw`股权登记日最后交易日(?:除权\(息\)日)?现金红利发放日(?:除权\(息\))?日?A股`+
    datePattern+String.raw`(?:[-—－]|(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}))`+datePattern+datePattern,'g')));
  table.push(...text.matchAll(new RegExp(String.raw`股权登记日除权\(息\)日现金红利发放日`+
    datePattern+datePattern+datePattern,'g')));
  const tableDates=(start:number)=>table.flatMap(row=>parsedDate(row,start)??[]);
  const stockTable=Array.from(text.matchAll(new RegExp(String.raw`(?:新增无限售条件流通股份股权登记日除权\(息\)日上市日|股权登记日除权\(息\)日新增无限售条件流通股份上市日|新增无限售条件流通股股权登记日除权\(息\)日份上市日)`+
    datePattern+datePattern+datePattern,'g')));
  const stockDates=(start:number)=>stockTable.flatMap(row=>parsedDate(row,start)??[]);
  const combinedTable=Array.from(text.matchAll(new RegExp(String.raw`(?:股权登记日除权\(息\)日新增无限售条件流通股份上市日现金红利发放日|新增无限售条件流股权登记日除权\(息\)日现金红利发放日通股份上市日)`+
    datePattern+datePattern+datePattern+datePattern,'g')));
  combinedTable.push(...text.matchAll(new RegExp(String.raw`(?:股份类别股权登记日最后交易日除权\(息\)日新增无限售条件流通股份上市日现金红利发放日|新增无限售股份类别股权登记日最后交易日除权\(息\)日条件流通股现金红利发放日份上市日|新增无限售现金红利发股份类别股权登记日最后交易日除权\(息\)日条件流通股放日份上市日|新增无限售现金红利股份类别股权登记日最后交易日除权\(息\)日条件流通股发放日份上市日)A股`+
    datePattern+'[-—]'+datePattern+datePattern+datePattern,'g')));
  const combinedDates=(start:number)=>combinedTable.flatMap(row=>parsedDate(row,start)??[]);
  const recordDate=oneDate(labeledDates(text,'股权登记日(?:为:?|:)'),tableDates(1),stockDates(1),combinedDates(1));
  const explicitEx=labeledDates(text,'除权(?:除息日|\\(息\\)日|日\\(除息日\\))(?:为:?|:)');
  const cashEx=labeledDates(text,'(?<!除权)除息日(?:为:?|:)');
  const exDate=oneDate(explicitEx,cashEx,tableDates(4),stockDates(4),combinedDates(4));
  const unresolved=(reason:string,protect:boolean):Normalized=>({pending:reason,...(protect?{hold:{
    code,...(exDate&&!corrective?{exDate}:{}),filingDate:filing.date,knownAt:knownAt.toISOString(),revision,reason,
  }}:{})});
  // A date in a correction may be the replacement date. It cannot prove which earlier entitlement still applies.
  if(corrective)return unresolved(correctionReview,true);
  if(!recordDate||!exDate||filing.date>recordDate||exDate<=recordDate){
    return unresolved('股权登记日或除权日缺失、冲突',!!exDate);
  }
  const cashPattern=/每(\d*)股(?:(?:人民币)?(?:派发?|分配)(?:现金(?:红利|股利))?|现金(?:红利|股利))(?:为)?(?:人民币)?(\d+(?:\.\d+)?)元(?:人民币现金|人民币)?\(含税/g;
  let amounts=ratios(text,cashPattern);
  const bonus=ratios(text,/每(\d*)股(?:派)?送(?:红股|股利)?(\d+(?:\.\d+)?)股/g);
  const transfers=ratios(text,/每(\d*)股转增(?:股份?)?(\d+(?:\.\d+)?)股/g);
  // Require both the adjusted resolution and the same gross rate on the post-buyback base.
  if(amounts.length===2&&buybackReferences.length===1&&!bonus.length&&!transfers.length&&code.endsWith('.SZ')){
    const occurrences=Array.from(text.matchAll(cashPattern),m=>Number(m[2])/Number(m[1]||1));
    const actual=Array.from(text.matchAll(
      /回购[^。;]{0,90}股后的[\d,]+(?:\.\d+)?股为基数,(?:向全体股东)?每10股派(\d+(?:\.\d+)?)元人民币现金\(含税/g),m=>Number(m[1])/10);
    if(actual.length===1&&occurrences.length===3&&occurrences[0]!==actual[0]&&
      occurrences[1]===actual[0]&&occurrences[2]===actual[0]&&buybackReferences[0]!<actual[0]!)amounts=[actual[0]!];
  }
  if([amounts,bonus,transfers].some(values=>values.length>1)){
    return unresolved('公告列出多组分派比例',true);
  }
  const cashPerShare=amounts[0]??0;
  const stockPerShare=(bonus[0]??0)+(transfers[0]??0);
  const datedCash=Array.from(text.matchAll(
    /股权登记日收盘价[-−]按公司总股本折算的每股现金红利=公司(\d{4})年(\d{1,2})月(\d{1,2})日收盘价[-−](\d+(?:\.\d+)?)元\/股/g));
  if(differential&&datedCash.some(m=>parsedDate(m)!==recordDate))return unresolved('除息参考价日期与登记日冲突',true);
  const referenceCash=[...new Set([...buybackReferences,...datedCash.map(m=>Number(m[4])),...Array.from(text.matchAll(
    /(?:除权\(息\)参考价格|÷\(1\+0\))=\(前收盘价格[-−](\d+(?:\.\d+)?)\)(?:÷\(1\+0\))?元\/股(?=。?三,相关日期)/g),m=>Number(m[1])),...Array.from(text.matchAll(
    /除权\(息\)参考价格=前收盘价格[-−](\d+(?:\.\d+)?)(?=三,相关日期)/g),match=>Number(match[1])),...Array.from(text.matchAll(
    /(?:股权登记日收盘价|前收盘价格)[-−](\d+(?:\.\d+)?)元\/(?:股|份)/g),match=>Number(match[1]))])];
  if(stockPerShare&&!oneDate(explicitEx,stockDates(4),combinedDates(4)))return unresolved('送转除权日待核',true);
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
