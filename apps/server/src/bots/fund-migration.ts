import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {WaveFund} from '../strategies/fund.js';
import {fundPackageDigest,fundPackageSchema,fundIdentitySchema} from './fund-package.js';
import {fundBotPaths} from './fund-paths.js';
import {parseBotManifest} from './manifest.js';
import {prepareFundInstanceFiles} from './fund-instance-files.js';

function regular(path:string) {
  if(!lstatSync(path).isFile())throw Error('迁移来源必须是普通文件 '+path);
  return readFileSync(path);
}

function digest(bytes:Buffer){return createHash('sha256').update(bytes).digest('hex');}

/** Copies data, not the capability links generated from the manifest. */
function copyVerifiedDirectory(origin:string,destination:string,ignored:ReadonlySet<string>=new Set()):number {
  const stat=lstatSync(origin,{throwIfNoEntry:false});
  if(!stat)return 0;
  if(!stat.isDirectory())throw Error('迁移目录不能是链接 '+origin);
  mkdirSync(destination,{recursive:true,mode:0o700});
  let files=0;
  for(const row of readdirSync(origin,{withFileTypes:true})){
    const from=join(origin,row.name),to=join(destination,row.name);
    if(ignored.has(row.name)){
      // Only the top-level generated skill registry is excluded.
      if(!row.isDirectory())throw Error('旧技能目录无效 '+from);
      continue;
    }
    if(row.isDirectory()){files+=copyVerifiedDirectory(from,to);continue;}
    const content=regular(from);
    writeFileSync(to,content,{flag:'wx',mode:0o600,flush:true});
    if(!regular(from).equals(content)||!regular(to).equals(content))throw Error('迁移期间发生文件变化 '+from);
    files++;
  }
  return files;
}

export function copyLegacyFund(input:{
  repoRoot:string;sourceData:string;sourceWorkspace:string;
  targetRoot:string;package:unknown;manifestPath:string;now:Date;
}){
  const pkg=fundPackageSchema.parse(input.package),spec=pkg.strategy,id=pkg.id;
  const paths=fundBotPaths(input.targetRoot,id);
  if(lstatSync(paths.root,{throwIfNoEntry:false}))throw Error('目标 Bot 目录已存在');
  const manifestBytes=regular(input.manifestPath);
  const manifest=parseBotManifest(manifestBytes.toString('utf8'),input.manifestPath);
  if(manifest.id!==id||manifest.name!==pkg.name||manifest.strategies?.length!==1||manifest.strategies[0]!==spec.id)
    throw Error('原有 Bot 与策略登记不一致');
  const sourceLedger=join(input.sourceData,'funds',id,'account.json');
  const originalBytes=regular(sourceLedger);
  const original=new WaveFund(input.repoRoot,input.sourceData,id,spec.id,true,spec);
  const report=original.report();
  if(!report.id||!report.created)throw Error('未发现可以迁移的原有账户');
  const botDir=dirname(paths.root);
  mkdirSync(botDir,{recursive:true,mode:0o700});
  if(!lstatSync(botDir).isDirectory())throw Error('Bot 目录不能是链接');
  const staging=mkdtempSync(join(botDir,'_fund-migrate-'));
  try{
    const put=(file:string,data:string|Buffer)=>writeFileSync(join(staging,file),data,{flag:'wx',mode:0o600,flush:true});
    put('duties.md',pkg.duties);
    put('review.md',pkg.review);
    put('introduction.md',pkg.introduction);
    for(const dir of ['fund','strategy','versions'])mkdirSync(join(staging,dir),{mode:0o700});
    put('versions/legacy-bot.yaml',manifestBytes);
    put('strategy/strategy.md',pkg.guide);
    put('strategy/strategy.json',JSON.stringify(spec,null,2)+'\n');
    put('versions/initial-package.json',JSON.stringify(pkg,null,2)+'\n');
    put('fund/account.json',originalBytes);
    const profileFiles=copyVerifiedDirectory(join(input.sourceData,'bots',id),staging,new Set(['skills','workspace']));
    const workspaceFiles=copyVerifiedDirectory(input.sourceWorkspace,join(staging,'workspace'));
    const restored=new WaveFund(input.repoRoot,input.sourceData,id,spec.id,true,spec,report.id,join(staging,'fund'));
    if(!isDeepStrictEqual(restored.report(),report)||!regular(sourceLedger).equals(originalBytes))
      throw Error('迁移账本与来源不一致');
    const identity=fundIdentitySchema.parse({
      format:1,id,name:pkg.name,ownerId:'chives',legacy:true,instanceId:randomUUID(),requestId:randomUUID(),
      accountId:report.id,installedAt:input.now.toISOString(),packageDigest:fundPackageDigest(pkg),release:pkg.release,
    });
    put('identity.json',JSON.stringify(identity,null,2)+'\n');
    prepareFundInstanceFiles(staging,identity);
    renameSync(staging,paths.root);
    return {id,sha256:digest(originalBytes),profileFiles,workspaceFiles,
      accountMatched:true,status:report.status,settledDays:report.days};
  }finally{rmSync(staging,{recursive:true,force:true});}
}
