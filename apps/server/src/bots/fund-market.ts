import { verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { fundPackageDigest, fundPackageSchema, fundSourceSchema, type FundSource } from './fund-package.js';

const key=z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const owner=z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const rights=z.strictObject({use:z.literal(true),modify:z.boolean(),republish:z.boolean()})
  .refine(row=>!row.republish||row.modify,'再发布须包含修改授权');
const offerSchema=z.strictObject({
  workId:key,releaseId:key,offerId:key,pricingVersion:key,
  source:fundSourceSchema,origin:fundSourceSchema,
  name:z.string().trim().min(1).max(24),summary:z.string().trim().max(100),
  performanceRef:key.optional(),
  currency:z.literal('leekcoin'),
  amount:z.number().int().min(0).max(1_000_000_000),
  creatorBps:z.number().int().min(0).max(10_000),
  expires:z.iso.datetime(),
  rights,
});
export type FundMarketOffer=z.infer<typeof offerSchema>;
export type FundMarketRights=z.infer<typeof rights>;

const entitlementSchema=z.strictObject({
  orderId:z.uuid(),entitlementId:z.uuid(),requestId:z.uuid(),ownerId:owner,
  workId:key,releaseId:key,offerId:key,pricingVersion:key,source:fundSourceSchema,
  rights,amount:z.number().int().nonnegative(),creatorAmount:z.number().int().nonnegative(),
  platformAmount:z.number().int().nonnegative(),
}).refine(row=>row.creatorAmount+row.platformAmount===row.amount,'分成金额与成交金额不一致');
export type FundEntitlement=z.infer<typeof entitlementSchema>;

export interface CatalogProvider {
  list():Promise<unknown>;
}
export interface PackageProvider {
  download(entitlement:FundEntitlement):Promise<unknown>;
}
export interface EntitlementProvider {
  purchase(input:FundPurchase, ownerId:string, now:Date):Promise<unknown>;
}
export const fundPurchaseSchema=z.strictObject({
  requestId:z.uuid(),offerId:key,pricingVersion:key,name:z.string().trim().normalize().regex(/^\p{Script=Han}{3,10}$/u,'Bot 中文名须为 3～10 个汉字').optional(),
});
export type FundPurchase=z.infer<typeof fundPurchaseSchema>;

export const signedPackageSchema=z.strictObject({
  workId:key,releaseId:key,source:fundSourceSchema,origin:fundSourceSchema,
  package:fundPackageSchema,signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});

function signedSource(source:FundSource) {
  return [source.id,source.publisherId,source.release,source.digest];
}
export function fundReleaseSignatureInput(input:Pick<z.infer<typeof signedPackageSchema>,'workId'|'releaseId'|'source'|'origin'>) {
  return Buffer.from(JSON.stringify(['chives-fund-release-v1',input.workId,input.releaseId,
    signedSource(input.source),signedSource(input.origin)]));
}

export class FundMarket {
  private cached?:{offers:FundMarketOffer[];asOf:string};
  constructor(private readonly providers:{
    catalog:CatalogProvider; packages:PackageProvider; entitlements:EntitlementProvider; trustedKey:KeyObject;
  }){
    if(providers.trustedKey.type!=='public'||providers.trustedKey.asymmetricKeyType!=='ed25519')
      throw Error('基金市场须配置受信的 Ed25519 公钥');
  }
  async list(now:Date) {
    try {
      const offers=z.array(offerSchema).max(500).parse(await this.providers.catalog.list());
      if(new Set(offers.map(row=>row.offerId)).size!==offers.length)throw Error('市场报价重复');
      this.cached={offers,asOf:now.toISOString()};
      return {...this.cached,status:'available' as const};
    } catch {
      return {...(this.cached??{offers:[],asOf:null}),status:'offline' as const};
    }
  }
  async fetch(raw:unknown,ownerId:string,now:Date) {
    const request=fundPurchaseSchema.parse(raw), buyer=owner.parse(ownerId);
    const approval=entitlementSchema.parse(await this.providers.entitlements.purchase(request,buyer,now));
    if(approval.ownerId!==buyer||approval.requestId!==request.requestId||approval.offerId!==request.offerId||
      approval.pricingVersion!==request.pricingVersion)throw Error('订单与本次购买请求不一致');
    const release=signedPackageSchema.parse(await this.providers.packages.download(approval));
    if(release.workId!==approval.workId||release.releaseId!==approval.releaseId||
       JSON.stringify(signedSource(release.source))!==JSON.stringify(signedSource(approval.source))||
       release.package.id!==release.source.id||release.package.release!==release.source.release||
       fundPackageDigest(release.package)!==release.source.digest||
       !verify(null,fundReleaseSignatureInput(release),this.providers.trustedKey,Buffer.from(release.signature,'base64')))
      throw Error('基金发行包授权、摘要或签名校验失败');
    return {request,approval,package:release.package,provenance:{origin:release.origin,parent:release.source}};
  }
}
