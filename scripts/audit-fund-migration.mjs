#!/usr/bin/env node
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApp} from '../apps/server/dist/app.js';
import {loadConfig} from '../apps/server/dist/config.js';
import {fundCatalog} from '../apps/server/dist/strategies/catalog.js';
import {readInstalledFund} from '../apps/server/dist/bots/fund-install.js';
import {fundPackageSchema} from '../apps/server/dist/bots/fund-package.js';
import {copyLegacyFund} from '../apps/server/dist/bots/fund-migration.js';
import {legacyLaunchPackage} from './stage-fund-market-drafts.mjs';

const [receipt,...extra]=process.argv.slice(2);
if(!receipt||extra.length)throw Error('用法：node scripts/audit-fund-migration.mjs <新的回执路径>');
const repoRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const sourceData=join(repoRoot,'user-data');
const specs=fundCatalog(repoRoot);
const targetRoot=mkdtempSync(join(tmpdir(),'chives-fund-migration-'));
const dataDir=join(targetRoot,'user-data');
mkdirSync(dataDir,{mode:0o700});
const rows=[];
function legacyInputs(strategy){
  const id=strategy.botId;
  if(!existsSync(join(repoRoot,'bots',id,'identity.json')))return legacyLaunchPackage(strategy);
  const installed=readInstalledFund(repoRoot,id);
  if(!installed.identity.legacy)throw Error('当前经理没有可核对的迁移前版本 '+id);
  const pkg=fundPackageSchema.parse(JSON.parse(readFileSync(join(installed.paths.versions,'initial-package.json'),'utf8')));
  return {pkg,manifestPath:join(installed.paths.versions,'legacy-bot.yaml')};
}
function conversationDigest(db,id){
  const hash=createHash('sha256');
  let messages=0;
  for(const row of db.prepare('SELECT id,role,kind,content,meta,seq FROM messages WHERE bot_id=? ORDER BY seq').iterate(id)){
    hash.update(JSON.stringify(row)+'\n');
    messages++;
  }
  return {messages,digest:hash.digest('hex')};
}
try{
  const sourceDb=new DatabaseSync(join(sourceData,'chives.sqlite'),{readOnly:true});
  try{await backup(sourceDb,join(dataDir,'chives.sqlite'));}
  finally{sourceDb.close();}
  const snapshot=new DatabaseSync(join(dataDir,'chives.sqlite'));
  const conversations=new Map();
  const sourceCounts=new Map();
  try{
    for(const {botId} of specs){
      const original=conversationDigest(snapshot,botId);
      sourceCounts.set(botId,original.messages);
      if(original.messages===0){
        snapshot.prepare(`INSERT INTO messages(id,bot_id,role,kind,content,created_at,seq)
          VALUES(?,?,'user','text','隔离迁移验证样本',?,1)`).run(randomUUID(),botId,new Date().toISOString());
      }
      conversations.set(botId,conversationDigest(snapshot,botId));
    }
  }finally{snapshot.close();}
  for(const strategy of specs){
    const id=strategy.botId;
    const {pkg,manifestPath}=legacyInputs(strategy);
    rows.push(copyLegacyFund({repoRoot,sourceData,sourceWorkspace:join(repoRoot,'workspace','bots',id),
      targetRoot,package:pkg,manifestPath,now:new Date()}));
  }
  const config={...loadConfig({}),repoRoot,botsDir:join(repoRoot,'bots'),dataDir,port:0,harness:'fake',classifier:'rules'};
  for(let attempt=0;attempt<2;attempt++){
    const app=createApp({config,startSchedulers:false});
    try{
      await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
      const base='http://127.0.0.1:'+app.server.address().port+'/api/settings/desk/funds/';
      for(const row of rows){
        const response=await fetch(base+row.id,{headers:{'X-Chives-Kernel-Manager':'local'}});
        const report=await response.json();
        if(!response.ok||report.status!==row.status||report.days!==row.settledDays)
          throw Error('迁移账户重启读取失败 '+row.id+': '+JSON.stringify(report.error??{}));
        const previous=conversations.get(row.id),after=conversationDigest(app.store.db,row.id);
        if(previous.digest!==after.digest)throw Error('迁移对话摘要变化 '+row.id);
        row.sourceMessageCount=sourceCounts.get(row.id);
        row.testMessageCount=after.messages-row.sourceMessageCount;
        row.messagesMatched=true;
      }
    }finally{
      app.sse.closeAll();await new Promise(resolve=>app.server.close(resolve));await app.close();
    }
  }
  writeFileSync(resolve(receipt),JSON.stringify({data:'local snapshot',sample:rows.length,restarts:2,
    updatedSource:false,rows},null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('核对 '+rows.length+' 个迁移账本，隔离服务启动并读回两次');
}finally{
  rmSync(targetRoot,{recursive:true,force:true});
}
