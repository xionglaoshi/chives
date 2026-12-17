#!/usr/bin/env node
import {existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fundCatalog,fundRuleTemplate} from '../apps/server/dist/strategies/catalog.js';
import {currentFundPackageFormat,fundPackageDigest,fundPackageSchema} from '../apps/server/dist/bots/fund-package.js';
import {readInstalledFund} from '../apps/server/dist/bots/fund-install.js';
import {expandLegacyFundOperatingText,expandLegacyFundPersona,expandLegacyFundReviewFocus,loadFundOperatingTexts} from '../apps/server/dist/bots/fund-operating-texts.js';

const repo=dirname(dirname(fileURLToPath(import.meta.url)));

export function legacyLaunchPackage(strategy,sourceRoot=repo){
  const id=strategy.botId;
  const directory=join(sourceRoot,'bots',id);
  const persona=readFileSync(join(directory,'persona.md'),'utf8');
  const guide=readFileSync(join(sourceRoot,'docs','strategy','guides',strategy.id+'.md'),'utf8');
  const manifestPath=join(directory,'bot.yaml');
  const portrait=readFileSync(manifestPath,'utf8').match(/^portrait_id: ([a-z0-9-]+)$/m)?.[1];
  const introductions=JSON.parse(readFileSync(join(sourceRoot,'apps/web/src/components/bot-introductions.json'),'utf8'));
  const pkg=fundPackageSchema.parse({format:1,id,name:strategy.name,release:'1.0.0',portrait,
    introduction:introductions[id],persona,duties:strategy.summary,review:strategy.reviewFocus.title,guide,strategy});
  return {pkg,manifestPath};
}

function stage(destination){
  const path=resolve(destination);
  const place=relative(repo,path);
  if(!isAbsolute(destination)||!place||place==='..'||(!place.startsWith('..'+sep)&&!isAbsolute(place)))
    throw Error('必须提供源码以外的新绝对目录');
  if(!lstatSync(dirname(path)).isDirectory())throw Error('制品上级目录必须为实体目录');
  const defaults=loadFundOperatingTexts(repo);
  function enrich(pkg,template,originalPersona=pkg.persona){
    return fundPackageSchema.parse({...pkg,format:currentFundPackageFormat,...expandLegacyFundOperatingText(pkg,template),
      persona:expandLegacyFundPersona(pkg.persona,originalPersona,template),
      strategy:{...fundRuleTemplate(pkg.strategy),reviewFocus:expandLegacyFundReviewFocus(pkg.strategy.reviewFocus,template)}});
  }
  const packages=fundCatalog(repo).map(strategy=>{
    const id=strategy.botId;
    const directory=join(repo,'bots',id);
    if(!defaults[strategy.id])throw Error('缺少官方策略职责与复盘范本 '+strategy.id);
    if(!existsSync(join(directory,'identity.json'))){
      const launch=legacyLaunchPackage(strategy);
      return {...launch,pkg:enrich(launch.pkg,defaults[strategy.id])};
    }
    const installed=readInstalledFund(repo,id);
    if(!installed.identity.legacy||installed.identity.ownerId!=='chives')throw Error('只能从已迁移的官方原实例生成这批草案 '+id);
    const active=installed.revisions.active();
    return {pkg:enrich(active,defaults[strategy.id],installed.originalPersona),
      manifestPath:join(directory,'versions','legacy-bot.yaml')};
  });
  mkdirSync(path,{mode:0o700});
  const rows=[];
  for(const {pkg,manifestPath} of packages){
    const folder=join(path,pkg.id);
    mkdirSync(folder,{mode:0o700});
    const original=readFileSync(manifestPath);
    writeFileSync(join(folder,'legacy-bot.yaml'),original,{flag:'wx',mode:0o600,flush:true});
    const output=join(folder,'package.json');
    const hash=fundPackageDigest(pkg);
    writeFileSync(output,JSON.stringify(pkg,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    if(fundPackageDigest(fundPackageSchema.parse(JSON.parse(readFileSync(output,'utf8'))))!==hash||
       !readFileSync(join(folder,'legacy-bot.yaml')).equals(original))
      throw Error('制品读回不一致 '+pkg.id);
    rows.push({id:pkg.id,strategy:pkg.strategy.id,packageFormat:pkg.format,sha256:hash,validated:true});
  }
  writeFileSync(join(path,'manifest.json'),JSON.stringify({format:1,kind:'developer-drafts',rows},null,2)+'\n',
    {flag:'wx',mode:0o600,flush:true});
  console.log('已校验 '+rows.length+' 份源码外发行草案');
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==3)throw Error('用法：node scripts/stage-fund-market-drafts.mjs <源码之外的新绝对目录>');
  stage(process.argv[2]);
}
