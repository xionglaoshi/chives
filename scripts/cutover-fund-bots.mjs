#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fundCatalog} from '../apps/server/dist/strategies/catalog.js';
import {copyLegacyFund} from '../apps/server/dist/bots/fund-migration.js';
import {readInstalledFund} from '../apps/server/dist/bots/fund-install.js';
import {legacyLaunchPackage} from './stage-fund-market-drafts.mjs';

const repo=dirname(dirname(fileURLToPath(import.meta.url)));
const [mode,rawRoot,rawPrevious,...rest]=process.argv.slice(2);
if(!['prepare','apply','revert'].includes(mode)||!isAbsolute(rawRoot??'')||rest.length||
  (mode==='prepare'&&rawPrevious&&!isAbsolute(rawPrevious)))
  throw Error('用法：node scripts/cutover-fund-bots.mjs <prepare|apply|revert> <安装根或迁移回执绝对目录> [旧程序绝对目录]');
const root=realpathSync(resolve(rawRoot));
const userDir=installation=>join(installation,'user-data');
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const write=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
const ledger=(installation,id)=>join(userDir(installation),'funds',id,'account.json');
const active=(installation,id)=>join(installation,'bots',id);
const hasIdentity=path=>existsSync(join(path,'identity.json'));

if(mode==='prepare'){
  const previous=rawPrevious?realpathSync(rawPrevious):repo;
  const migrations=join(root,'runtime');
  mkdirSync(migrations,{recursive:true,mode:0o700});
  const bundle=mkdtempSync(join(migrations,'fund-cutover-'));
  const staged=join(bundle,'staged');
  const specs=fundCatalog(repo);
  const rows=[];
  for(const spec of specs){
    if(!existsSync(ledger(root,spec.botId))||hasIdentity(active(root,spec.botId)))continue;
    const {pkg,manifestPath}=legacyLaunchPackage(spec,previous);
    const row=copyLegacyFund({repoRoot:repo,sourceData:userDir(root),
      sourceWorkspace:join(root,'workspace','bots',spec.botId),targetRoot:staged,
      package:pkg,manifestPath,now:new Date()});
    readInstalledFund(staged,spec.botId);
    rows.push({...row,templateOnTarget:existsSync(active(root,spec.botId))});
  }
  mkdirSync(join(bundle,'legacy-templates'),{mode:0o700});
  mkdirSync(join(bundle,'reverted-instances'),{mode:0o700});
  write(join(bundle,'plan.json'),{installation:root,rows});
  console.log(bundle);
}else{
  const plan=JSON.parse(readFileSync(join(root,'plan.json'),'utf8'));
  const installation=realpathSync(plan.installation);
  const pathFromRoot=relative(join(installation,'runtime'),root);
  if(!/^fund-cutover-[a-zA-Z0-9]+$/.test(pathFromRoot)||pathFromRoot.includes(sep))
    throw Error('迁移回执目录无效');
  const known=new Set(fundCatalog(repo).map(spec=>spec.botId));
  if(!Array.isArray(plan.rows)||new Set(plan.rows.map(row=>row.id)).size!==plan.rows.length||
    plan.rows.some(row=>!known.has(row.id)||!/^[a-f0-9]{64}$/.test(row.sha256)))throw Error('迁移回执行无效');
  if(installation===realpathSync(repo)){
    const port=process.env.CHIVES_PORT??'8880';
    if(!/^\d{1,5}$/.test(port))throw Error('本机后端端口无效');
    const reachable=await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(1200)})
      .then(()=>true,()=>false);
    if(reachable)throw Error('Chives 正式后端仍在运行，请在维护窗口停止写入后再切换');
  }
  mkdirSync(join(installation,'bots'),{recursive:true,mode:0o700});
  if(!lstatSync(join(installation,'bots')).isDirectory())throw Error('目标 Bot 路径不能是链接');

  if(mode==='apply'){
    // All source accounts must still match the prepared files before any cutover.
    for(const row of plan.rows){
      if(sha(ledger(installation,row.id))!==row.sha256)throw Error('旧账本已有更新，需重新准备 '+row.id);
      const target=active(installation,row.id);
      const source=active(join(root,'staged'),row.id);
      if(hasIdentity(target)){
        if(sha(join(target,'fund/account.json'))!==row.sha256)throw Error('在用实例已有新记录 '+row.id);
      }else{
        if(sha(join(source,'fund/account.json'))!==row.sha256)throw Error('暂存账本摘要不符 '+row.id);
        readInstalledFund(join(root,'staged'),row.id);
      }
    }
    for(const row of plan.rows){
      const target=active(installation,row.id),source=active(join(root,'staged'),row.id);
      if(hasIdentity(target))continue;
      const old=join(root,'legacy-templates',row.id);
      if(existsSync(target))renameSync(target,old);
      renameSync(source,target);
      readInstalledFund(installation,row.id);
    }
  }else{
    for(const row of plan.rows){
      const target=active(installation,row.id);
      const old=join(root,'legacy-templates',row.id);
      if(hasIdentity(target)){
        // Automatic reversal is allowed only while the target ledger is still an exact copy.
        if(sha(join(target,'fund/account.json'))!==row.sha256||sha(ledger(installation,row.id))!==row.sha256)
          throw Error('切换后账本已有新记录，需先保全增量 '+row.id);
      }else if(existsSync(old)&&existsSync(target))throw Error('无法覆盖现有目标 '+row.id);
    }
    for(const row of [...plan.rows].reverse()){
      const target=active(installation,row.id),old=join(root,'legacy-templates',row.id);
      if(hasIdentity(target))renameSync(target,join(root,'reverted-instances',row.id));
      if(existsSync(old))renameSync(old,target);
    }
  }
  console.log(JSON.stringify({mode,accounts:plan.rows.length,recovery:root}));
}
