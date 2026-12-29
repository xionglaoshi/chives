import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {isAbsolute,join,relative,sep} from 'node:path';
import {z} from 'zod';
import {FundMarket, fundReleaseSignatureInput, type FundMarketOffer} from './fund-market.js';
import {fundPackageDigest,fundPackageSchema} from './fund-package.js';
import {isLocalFundId} from './fund-paths.js';

const inventory=z.strictObject({
  format:z.literal(1),kind:z.literal('developer-drafts'),
  rows:z.array(z.strictObject({id:z.string().refine(isLocalFundId),strategy:z.string(),packageFormat:z.union([z.literal(1),z.literal(2),z.literal(3)]).optional(),
    sha256:z.string().regex(/^[a-f0-9]{64}$/),validated:z.literal(true)})).max(500),
});
function jsonFile(path:string){
  if(!lstatSync(path).isFile())throw Error('开发制品必须是常规文件');
  return JSON.parse(readFileSync(path,'utf8')) as unknown;
}

function requestUuid(kind:string,request:string){
  const bytes=createHash('sha256').update('chives-development:'+kind+':'+request).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;
  const hex=bytes.toString('hex');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

/** An explicitly configured, local-only provider for zero-price developer drafts. */
export function developerFundMarket(repoRoot:string,root:string){
  if(!isAbsolute(root)||!lstatSync(root).isDirectory())throw Error('开发发行目录必须为绝对实体路径');
  const subpath=relative(realpathSync(repoRoot),realpathSync(root));
  if(!subpath||(subpath!=='..'&&!subpath.startsWith('..'+sep)&&!isAbsolute(subpath)))
    throw Error('开发发行目录须位于源码目录之外');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  function releases(){
    const entries=inventory.parse(jsonFile(join(root,'manifest.json'))).rows;
    const offers=new Map<string,FundMarketOffer>();
    for(const row of entries){
      const directory=join(root,row.id);
      if(!lstatSync(directory).isDirectory())throw Error('开发制品目录无效');
      const pkg=fundPackageSchema.parse(jsonFile(join(directory,'package.json')));
      if((row.packageFormat!==undefined&&row.packageFormat!==pkg.format)||pkg.id!==row.id||pkg.strategy.id!==row.strategy||fundPackageDigest(pkg)!==row.sha256)
        throw Error('开发发行包摘要不一致 '+row.id);
      const source={id:row.id,publisherId:'chives',release:pkg.release,digest:row.sha256};
      const releaseId=row.sha256,offerId='dev-'+row.sha256;
      if(offers.has(offerId))throw Error('开发发行包重复');
      offers.set(offerId,{
        offerId,workId:row.id,releaseId,pricingVersion:'local-developer-v1',source,origin:source,
        name:pkg.name,summary:pkg.introduction.replace(/\s+/gu,'').slice(0,100),
        currency:'leekcoin',amount:0,creatorBps:0,expires:'2099-01-01T00:00:00Z',
        rights:{use:true,modify:true,republish:false},
      });
    }
    return offers;
  }
  return new FundMarket({
    trustedKey:publicKey,
    catalog:{list:async()=>[...releases().values()]},
    entitlements:{purchase:async(request,ownerId,now)=>{
      const offer=releases().get(request.offerId);
      if(ownerId!=='chives'||!offer||request.pricingVersion!==offer.pricingVersion||Date.parse(offer.expires)<=+now)
        throw Error('本机开发报价或身份无效');
      return {
        ownerId,requestId:request.requestId,orderId:requestUuid('order',request.requestId),
        entitlementId:requestUuid('entitlement',request.requestId),offerId:offer.offerId,
        workId:offer.workId,releaseId:offer.releaseId,pricingVersion:offer.pricingVersion,
        source:offer.source,rights:offer.rights,amount:0,creatorAmount:0,platformAmount:0,
      };
    }},
    packages:{download:async(approval)=>{
      const offer=releases().get(approval.offerId);
      if(!offer||offer.releaseId!==approval.releaseId)throw Error('开发发行版本已变更');
      const pkg=fundPackageSchema.parse(jsonFile(join(root,offer.source.id,'package.json')));
      const signed={workId:offer.workId,releaseId:offer.releaseId,source:offer.source,origin:offer.origin};
      return {...signed,package:pkg,signature:sign(null,fundReleaseSignatureInput(signed),privateKey).toString('base64')};
    }},
  });
}
