import { createHash } from 'node:crypto';
import {fundStudySchema} from './fund-study.js';
import { z } from 'zod';
import { fundBoardStages, fundCreationLimits, fundPerformancePeriods, fundProfileTabs } from '../api/protocol.js';
import { fundStrategySchema } from '../strategies/catalog.js';
import { fundRuleCases } from '../strategies/fund-rule-cases.js';
import { fundHistoryCases } from '../strategies/fund-history-cases.js';
import { isLocalFundId } from './fund-paths.js';
import { fundIntroVideo } from './fund-intro-video.js';

const id = z.string().refine(isLocalFundId, '基金 Bot ID 无效');
const owner = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const title = z.string().trim().normalize().regex(/^\p{Script=Han}{3,10}$/u,'Bot 中文名须为 3～10 个汉字');
const text = z.string().trim().min(1).max(100_000);
const introduction = text.refine(value => {
  const count = Array.from(value.replace(/\s/gu, '')).length;
  return count >= fundCreationLimits.introductionMin && count <= fundCreationLimits.introductionMax;
}, `简介必须为${fundCreationLimits.introductionMin}至${fundCreationLimits.introductionMax}字`);

export const currentFundPackageFormat = fundCreationLimits.packageFormat;

export const fundSourceSchema = z.strictObject({
  id, publisherId: owner, release: version, digest: hash,
});

export const boardLayout=z.array(z.strictObject({
  id:z.enum(fundBoardStages),label:z.string().trim().min(1).max(10),
})).min(3).max(7).refine(items=>new Set(items.map(item=>item.id)).size===items.length&&
  new Set(items.map(item=>item.label)).size===items.length,'选股卡片和名称不得重复');
export const fundPackageSchema = z.strictObject({
  format: z.union([z.literal(1), z.literal(currentFundPackageFormat), z.literal(3)]),
  id,
  name: title,
  release: version,
  portrait: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/),
  introduction,
  persona: text,
  duties: text,
  review: text,
  guide: text,
  introVideo:fundIntroVideo.optional(),
  research:fundStudySchema.optional(),
  cards:z.strictObject({profileTab:z.enum(fundProfileTabs),performancePeriod:z.enum(fundPerformancePeriods),
    boardStage:z.enum(fundBoardStages),layout:boardLayout.optional()})
    .refine(c=>!c.layout||c.layout.some(item=>item.id===c.boardStage),'默认页必须包含在工作台中').optional(),
  strategy: fundStrategySchema,
  ruleCases:fundRuleCases.optional(),
  historyCases:fundHistoryCases.optional(),
}).superRefine((value, ctx) => {
  if (value.strategy.botId !== value.id || value.strategy.name !== value.name) {
    ctx.addIssue({code:'custom',path:['strategy'],message:'策略须登记在同一个 Bot ID 和中文名下'});
  }
  if(value.ruleCases&&value.historyCases)
    ctx.addIssue({code:'custom',path:['historyCases'],message:'每个创建包选用一种案例输入格式'});
  if((value.format===3)!==!!value.strategy.assessment)
    ctx.addIssue({code:'custom',message:'带模型审查的策略需要格式 3，禁止降级丢失审查规则'});
  if (value.format >= currentFundPackageFormat) {
    const required = fundCreationLimits.guideHan[value.strategy.composite ? 'composite' : 'single'];
    const count = value.guide.match(/\p{Script=Han}/gu)?.length ?? 0;
    if (count < required) {
      ctx.addIssue({code:'custom',path:['guide'],message:'策略详解至少需要 '+required+' 个汉字，当前 '+count+' 个'});
    }
  }
});

export type FundPackage = z.infer<typeof fundPackageSchema>;
export type FundSource = z.infer<typeof fundSourceSchema>;

export function fundPackageDigest(value: FundPackage): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input === null || typeof input !== 'object') return input;
    return Object.fromEntries(Object.entries(input).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, field]) => [key, normalize(field)]));
  };
  return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
}

export const fundMarketReferenceSchema=z.strictObject({
  orderId:z.uuid(),entitlementId:z.uuid(),workId:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  releaseId:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  rights:z.strictObject({use:z.literal(true),modify:z.boolean(),republish:z.boolean()}),
});

export const fundIdentitySchema = z.strictObject({
  format: z.literal(1),
  id,
  name: title,
  ownerId: owner.nullable(),
  instanceId: z.uuid(),
  requestId: z.uuid(),
  accountId: z.uuid(),
  installedAt: z.iso.datetime(),
  packageDigest: hash,
  release: version,
  origin: fundSourceSchema.optional(),
  parent: fundSourceSchema.optional(),
  market:fundMarketReferenceSchema.optional(),
  restoredPrivate:z.literal(true).optional(),
  legacy:z.literal(true).optional(),
  ownerBinding:z.strictObject({
    receiptId:z.uuid(),ownerId:owner,at:z.iso.datetime(),
  }).optional(),
});

export type FundIdentity = z.infer<typeof fundIdentitySchema>;

export function canExportFund(identity:FundIdentity):boolean {
  return identity.market?.rights.republish??!identity.parent;
}

export function fundFullId(identity:Pick<FundIdentity,'id'|'ownerId'>):string|null {
  return identity.ownerId===null?null:identity.id+'@'+identity.ownerId;
}
