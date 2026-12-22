import {createHash, randomUUID} from 'node:crypto';
import {linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {z} from 'zod';
import {fundBoardStages, fundPerformancePeriods, fundProfileTabs, type FundCardDefaults} from '../api/protocol.js';
import {boardLayout,type FundIdentity} from './fund-package.js';

const packageFile='versions/initial-package.json';
const legacyFile='versions/legacy-bot.yaml';
const cardSchemas={
  profile:z.strictObject({format:z.literal(1),defaultTab:z.enum(fundProfileTabs)}),
  performance:z.strictObject({format:z.literal(1),defaultPeriod:z.enum(fundPerformancePeriods)}),
  board:z.strictObject({format:z.literal(1),defaultStage:z.enum(fundBoardStages),layout:boardLayout.optional()}),
};
type Card=keyof typeof cardSchemas;
const cardKeys=['profile','performance','board'] as const;
const cardPath=(card:Card)=>'cards/'+card+'.json';
const templateRoot=new URL('../../../../presets/fund-components/',import.meta.url);
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const inventorySchema=z.strictObject({
  format:z.literal(1),
  instanceId:z.uuid(),
  packageDigest:digest,
  files:z.strictObject({[packageFile]:digest,[legacyFile]:digest.optional()}),
  cards:z.tuple([z.literal('cards/profile.json'),z.literal('cards/performance.json'),z.literal('cards/board.json')]),
});
type Basis=Pick<FundIdentity,'instanceId'|'packageDigest'|'legacy'>;

function bytes(file:string){
  if(!lstatSync(file).isFile())throw Error('基金 Bot 文件必须为普通文件');
  return readFileSync(file);
}
function sha(file:string){
  return createHash('sha256').update(bytes(file)).digest('hex');
}
function json(file:string){
  return JSON.parse(bytes(file).toString('utf8')) as unknown;
}
function writeMissing(file:string,value:unknown){
  if(lstatSync(file,{throwIfNoEntry:false}))return;
  const temporary=join(dirname(file),'.'+randomUUID()+'.tmp');
  try{
    writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    try{linkSync(temporary,file);}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  }finally{rmSync(temporary,{force:true});}
}
function cardTemplate<T>(kind:Card,schema:z.ZodType<T>){
  return schema.parse(JSON.parse(readFileSync(new URL(kind+'.json',templateRoot),'utf8')));
}
function readCard<T extends object>(root:string,kind:Card,schema:z.ZodType<T>){
  const directory=lstatSync(join(root,'cards'),{throwIfNoEntry:false});
  if(directory&&!directory.isDirectory())throw Error('基金 Bot 卡片目录必须为实体目录');
  const file=join(root,cardPath(kind));
  const defaults=cardTemplate(kind,schema);
  if(!lstatSync(file,{throwIfNoEntry:false}))return defaults;
  const data=json(file);
  return schema.parse(typeof data==='object'&&data!==null&&!Array.isArray(data)?{...defaults,...data}:data);
}

export function readFundCards(root?:string,legacyTemplate=false):FundCardDefaults {
  const {defaultTab}=root?readCard(root,'profile',cardSchemas.profile):cardTemplate('profile',cardSchemas.profile);
  const {defaultPeriod}=root?readCard(root,'performance',cardSchemas.performance):cardTemplate('performance',cardSchemas.performance);
  const {defaultStage,layout}=root?readCard(root,'board',cardSchemas.board):cardTemplate('board',cardSchemas.board);
  // Migrated managers persisted the former template even without a card override.
  const performancePeriod=legacyTemplate&&defaultPeriod==='今年以来'?fundPerformancePeriods[0]:defaultPeriod;
  return {profileTab:defaultTab,performancePeriod,boardStage:defaultStage,...(layout?{layout}:{})};
}

export function verifyFundInventory(root:string,identity:Basis){
  const file=join(root,'manifest.json');
  if(!lstatSync(file,{throwIfNoEntry:false}))return;
  const manifest=inventorySchema.parse(json(file));
  if(manifest.instanceId!==identity.instanceId||manifest.packageDigest!==identity.packageDigest||
     Boolean(manifest.files[legacyFile])!==Boolean(identity.legacy)||
     Object.entries(manifest.files).some(([name,hash])=>sha(join(root,name))!==hash))
    throw Error('基金 Bot 文件清单与原始资料不一致');
}

export function prepareFundInstanceFiles(root:string,identity:Basis,cards?:FundCardDefaults){
  verifyFundInventory(root,identity);
  const directory=join(root,'cards');
  mkdirSync(directory,{recursive:true,mode:0o700});
  if(!lstatSync(directory).isDirectory())throw Error('基金 Bot 卡片目录必须为实体目录');
  writeMissing(join(root,cardPath('profile')),cards?{format:1,defaultTab:cards.profileTab}:cardTemplate('profile',cardSchemas.profile));
  writeMissing(join(root,cardPath('performance')),cards?{format:1,defaultPeriod:cards.performancePeriod}:cardTemplate('performance',cardSchemas.performance));
  writeMissing(join(root,cardPath('board')),cards?{format:1,defaultStage:cards.boardStage,...(cards.layout?{layout:cards.layout}:{})}:cardTemplate('board',cardSchemas.board));
  if(!lstatSync(join(root,'manifest.json'),{throwIfNoEntry:false})){
    writeMissing(join(root,'manifest.json'),inventorySchema.parse({
      format:1,instanceId:identity.instanceId,packageDigest:identity.packageDigest,
      files:{[packageFile]:sha(join(root,packageFile)),...(identity.legacy?{[legacyFile]:sha(join(root,legacyFile))}:{})},
      cards:cardKeys.map(cardPath),
    }));
  }
}
