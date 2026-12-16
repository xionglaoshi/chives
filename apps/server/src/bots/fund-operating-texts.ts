import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { FundPackage } from './fund-package.js';
import type { FundStrategy } from '../strategies/catalog.js';
import { fundThinkingPolicy } from '../strategies/fund-thinking.js';

const text=z.string().trim().min(20).max(2000);
const operatingText=z.strictObject({duties:text,review:text,thinking:fundThinkingPolicy.optional(),personaPractice:text.optional()});
type OperatingText=z.infer<typeof operatingText>;

export function loadFundOperatingTexts(repoRoot:string):Readonly<Record<string,OperatingText>>{
  const file=join(repoRoot,'config','fund-operating-texts.json');
  return existsSync(file)?z.record(z.string(),operatingText).parse(JSON.parse(readFileSync(file,'utf8'))):{};
}

export function expandLegacyFundOperatingText(pkg:Pick<FundPackage,'duties'|'review'|'strategy'>,defaults:OperatingText|undefined){
  if(!defaults)return {duties:pkg.duties,review:pkg.review};
  return {duties:pkg.duties===pkg.strategy.summary?defaults.duties:pkg.duties,
    review:pkg.review===pkg.strategy.reviewFocus.title?defaults.review:pkg.review};
}

export function expandLegacyFundReviewFocus(focus:FundStrategy['reviewFocus'],defaults:OperatingText|undefined){
  if(focus.thinking||!defaults?.thinking)return focus;
  const metrics={...focus.metrics};
  if(defaults.thinking.rules.some(rule=>rule.metric==='adjusted'))metrics.adjusted??='复权收盘';
  if(defaults.thinking.rules.some(rule=>!Object.hasOwn(metrics,rule.metric)
    ||rule.relativeTo&&!Object.hasOwn(metrics,rule.relativeTo)))return focus;
  return {...focus,thinking:defaults.thinking,metrics};
}

export function expandLegacyFundPersona(persona:string,original:string,defaults:OperatingText|undefined){
  if(persona!==original||!defaults?.personaPractice)return persona;
  return `${persona.trimEnd()}\n\n## 我怎样核对自己的判断\n\n${defaults.personaPractice}\n`;
}
