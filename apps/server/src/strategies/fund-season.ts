import {lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {fundPackageDigest,fundPackageSchema} from '../bots/fund-package.js';
import {openingExecutionPolicy} from './fund-execution.js';
import {WaveFund,localTime} from './fund.js';

const pathId=z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.iso.date();
const rules=z.strictObject({
  seasonId:pathId,entryId:pathId,from:day,through:day,
  accountCurrency:z.literal('CNY'),
  executionPolicy:z.literal(openingExecutionPolicy),
  startingCapital:z.literal(1_000_000),
}).refine(value=>value.from<=value.through,'赛季日期顺序无效');
const snapshotSchema=z.strictObject({rules,fund:fundPackageSchema,
  packageDigest:hash,instanceId:z.uuid(),accountId:z.uuid(),
});

function readJson(path:string){
  if(!lstatSync(path).isFile())throw Error('参赛快照必须是普通文件');
  return JSON.parse(readFileSync(path,'utf8')) as unknown;
}

function directory(root:string,seasonId:string,entryId:string){
  if(!isAbsolute(root))throw Error('参赛快照须指定本机绝对目录');
  return join(root,'fund-season-snapshots',pathId.parse(seasonId),pathId.parse(entryId));
}

/** Local isolated snapshot contract for future competition services. */
export function prepareSeasonSnapshot(root:string,rawRules:unknown,rawFund:unknown,now:Date){
  const rule=rules.parse(rawRules),fund=fundPackageSchema.parse(rawFund);
  if(localTime(now).slice(0,10)>=rule.from)throw Error('参赛快照须在首个赛季交易日之前生成');
  const path=directory(root,rule.seasonId,rule.entryId);
  const parent=join(root,'fund-season-snapshots',rule.seasonId);
  for(const segment of [join(root,'fund-season-snapshots'),parent]){
    mkdirSync(segment,{recursive:true,mode:0o700});
    if(!lstatSync(segment).isDirectory())throw Error('参赛目录无效');
  }
  const stage=mkdtempSync(join(parent,'_snapshot-'));
  try{
    if(lstatSync(path,{throwIfNoEntry:false}))throw Error('席位已有不可变参赛快照');
    const account=new WaveFund(root,stage,fund.id,fund.strategy.id,false,fund.strategy,undefined,join(stage,'fund'),{kind:'season',seasonId:rule.seasonId,entryId:rule.entryId});
    account.change('clone',now);
    const snapshot=snapshotSchema.parse({rules:rule,fund,packageDigest:fundPackageDigest(fund),instanceId:randomUUID(),
      accountId:account.report().id});
    writeFileSync(join(stage,'snapshot.json'),JSON.stringify(snapshot,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    mkdirSync(join(stage,'advice'),{mode:0o700});
    renameSync(stage,path);
    return snapshot;
  }finally{rmSync(stage,{recursive:true,force:true});}
}

export function readSeasonSnapshot(root:string,seasonId:string,entryId:string){
  const path=directory(root,seasonId,entryId);
  for(const candidate of [join(root,'fund-season-snapshots'),join(root,'fund-season-snapshots',seasonId),path,join(path,'fund')]){
    if(!lstatSync(candidate).isDirectory())throw Error('参赛目录无效');
  }
  const snapshot=snapshotSchema.parse(readJson(join(path,'snapshot.json')));
  if(snapshot.rules.seasonId!==seasonId||snapshot.rules.entryId!==entryId||
     fundPackageDigest(snapshot.fund)!==snapshot.packageDigest)
    throw Error('参赛版本或席位不一致');
  const fund=snapshot.fund;
  const account=new WaveFund(root,path,fund.id,fund.strategy.id,false,fund.strategy,snapshot.accountId,join(path,'fund'),{kind:'season',seasonId,entryId});
  return {snapshot,report:account.report(),evidence:account.performanceEvidence()};
}

const adviceSchema=z.strictObject({
  id:z.uuid(),received:z.iso.datetime(),decided:z.iso.datetime(),
  content:z.string().trim().min(1).max(3000),resolution:z.enum(['accepted','rejected']),
  revisionDigest:hash,
  effectiveDay:day.optional(),decisionId:z.uuid().optional(),
}).superRefine((value,ctx)=>{
  if(Date.parse(value.decided)<Date.parse(value.received))ctx.addIssue({code:'custom',message:'不能先处理后收到建议'});
  if(value.resolution==='accepted'&&(!value.effectiveDay||!value.decisionId))
    ctx.addIssue({code:'custom',message:'采纳的建议须关联生效交易日和决策'});
  if(value.resolution==='rejected'&&(value.effectiveDay||value.decisionId))
    ctx.addIssue({code:'custom',message:'拒绝的建议没有生效交易日或执行决策'});
});

export function appendSeasonAdvice(root:string,seasonId:string,entryId:string,raw:unknown,calendar:readonly string[]){
  const {snapshot}=readSeasonSnapshot(root,seasonId,entryId);
  const entry=adviceSchema.parse(raw);
  const decided=localTime(new Date(entry.decided)).slice(0,10);
  const {from,through}=snapshot.rules;
  if(decided<from||decided>through)throw Error('建议处理时间不在赛季内');
  if(entry.effectiveDay&&(!calendar.includes(entry.effectiveDay)||entry.effectiveDay<=decided||entry.effectiveDay>through))
    throw Error('采纳的建议只能用于赛季内后续交易日');
  const advice=join(directory(root,seasonId,entryId),'advice');
  if(!lstatSync(advice).isDirectory())throw Error('参赛建议目录无效');
  const file=join(advice,entry.id+'.json');
  const encoded=JSON.stringify(entry,null,2)+'\n';
  if(lstatSync(file,{throwIfNoEntry:false})){
    if(!lstatSync(file).isFile()||readFileSync(file,'utf8')!==encoded)throw Error('赛事建议已存在且内容不同');
  }else writeFileSync(file,encoded,{flag:'wx',mode:0o600,flush:true});
  return entry;
}
