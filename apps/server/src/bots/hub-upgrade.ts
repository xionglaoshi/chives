import {isDeepStrictEqual as same} from 'node:util';
import {z} from 'zod';
import {fundPackageDigest,fundPackageSchema,type FundPackage} from './fund-package.js';
import type {readInstalledFund} from './fund-install.js';
import type {FundMarket} from './fund-market.js';
import {rulesOnly} from '../strategies/fund-evolution.js';

type Installed=ReturnType<typeof readInstalledFund>;
type Delivery=Awaited<ReturnType<FundMarket['fetch']>>;
const hash=z.hash('sha256');
const request=z.strictObject({offerId:z.uuid(),botId:z.string().optional(),confirm:z.strictObject({base:hash,candidate:hash,release:hash}).optional()});

export function mergeRules(previous:FundPackage,current:FundPackage,update:FundPackage){
 const a=previous.strategy,b=current.strategy,c=update.strategy;
 if([a,b].some(s=>s.id!==c.id||s.executor!==c.executor||s.cadence!==c.cadence))
  throw Error('策略执行器或周期已变化，请单独克隆');
 const strategy=structuredClone(b);
 const changes:{field:string;before:unknown;after:unknown;conflict:boolean}[]=[];
 function accept(field:string,base:unknown,local:unknown,next:unknown){
  if(same(base,next)||same(local,next))return false;
  const conflict=!same(base,local);
  changes.push({field,before:local,after:next,conflict});
  return !conflict;
 }
 if(a.nativeParameters&&b.nativeParameters&&c.nativeParameters){
  if(!same(Object.keys(a.nativeParameters).sort(),Object.keys(c.nativeParameters).sort()))throw Error('参数结构变化，请单独克隆');
  for(const key of Object.keys(c.nativeParameters)){
   if(accept(key,a.nativeParameters[key],b.nativeParameters[key],c.nativeParameters[key]))
    strategy.nativeParameters![key]=c.nativeParameters[key]!;
  }
 }else if(a.mechanical&&b.mechanical&&c.mechanical){
  // A changed metric can alter every rule referencing it. Keep such updates atomic.
  const shared=({observe,buy,sell,rank,...rest}:NonNullable<typeof a.mechanical>)=>rest;
  if(same(shared(a.mechanical),shared(b.mechanical))&&same(shared(a.mechanical),shared(c.mechanical))){
   const labels={observe:'观察规则',buy:'买入规则',sell:'卖出规则',rank:'排序规则'};
   for(const key of ['observe','buy','sell','rank'] as const){
    if(accept(labels[key],a.mechanical[key],b.mechanical[key],c.mechanical[key]))
     Object.assign(strategy.mechanical!,{[key]:c.mechanical[key]});
   }
  }else if(accept('机械规则',a.mechanical,b.mechanical,c.mechanical))strategy.mechanical=c.mechanical;
 }else if(a.composite&&b.composite&&c.composite){
  if(accept('复合规则',a.composite,b.composite,c.composite))strategy.composite=c.composite;
 }else throw Error('策略类型不兼容');
 const pkg=fundPackageSchema.parse({...current,strategy});
 const blocked=changes.some(row=>row.conflict);
 return {pkg,changes,ready:!blocked&&rulesOnly(current,pkg)};
}

export async function upgrade(input:unknown,owner:string,funds:Map<string,Installed>,
 fetchRelease:(offerId:string)=>Promise<Delivery>,now:Date){
 const {offerId,botId,confirm}=request.parse(input);
 const incoming=await fetchRelease(offerId);
 const {approval,package:pkg}=incoming;
 if(approval.releaseId!==offerId||approval.ownerId!==owner||!approval.rights.modify)throw Error('版本或授权不符');
 const matches=[...funds.values()].filter(f=>(botId===undefined||f.identity.id===botId)&&f.identity.ownerId===owner&&f.identity.market?.workId===approval.workId);
 if(matches.length>1&&!confirm)return {targets:matches.map(f=>f.identity.id)};
 if(matches.length!==1)throw Error(matches.length?'本机有多个副本，请先选择目标':'尚未克隆此作品');
 const fund=matches[0]!,identity=fund.identity;
 if(!identity.market?.rights.modify||!identity.parent||identity.parent.publisherId!==approval.source.publisherId||
   identity.parent.id!==approval.source.id)throw Error('发行来源或修改权限不符');
 const {revisions}=fund;
 const prior=revisions.history().map(r=>revisions.get(r.id).source).reverse().find(s=>s?.kind==='market-update');
 const previousId=prior?.releaseId??identity.market.releaseId;
 if(previousId===offerId)throw Error('本机已采用这个发行版本');
 const previous=await fetchRelease(previousId);
 if(previous.approval.workId!==approval.workId||previous.approval.source.digest!==(prior?.digest??identity.parent.digest))
  throw Error('无法核对原始发行版本');
 const old=previous.package.release.split('.').map(BigInt);
 const delta=pkg.release.split('.').map((v,i)=>BigInt(v)-old[i]!).find(v=>v!==0n);
 if(!delta||delta<0n)throw Error('只能升级到更高版本');
 if(funds.get(identity.id)!==fund||revisions.scheduled())throw Error('本机已有待生效版本，请稍后重试');
 const current=revisions.active();
 const {pkg:candidate,changes,ready}=mergeRules(previous.package,current,pkg);
 const proof={base:fundPackageDigest(current),candidate:fundPackageDigest(candidate),release:approval.source.digest};
 const preview={botId:identity.id,from:previous.package.release,to:pkg.release,changes,ready,proof};
 if(!confirm)return preview;
 if(!same(confirm,proof)||!ready)throw Error('预览已变化或存在冲突，请重新核对');
 const draft=revisions.propose({base:proof.base,reason:'市场策略升级 '+preview.from+' → '+preview.to,
  changes:{strategy:candidate.strategy}},now,{kind:'market-update',releaseId:offerId,release:pkg.release,digest:proof.release});
 return {...preview,draftId:draft.id};
}
