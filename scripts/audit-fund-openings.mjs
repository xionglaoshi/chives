import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lstatSync,readFileSync } from 'node:fs';
import { fundCatalog } from '../apps/server/dist/strategies/catalog.js';
import { installedFundIds } from '../apps/server/dist/bots/fund-install.js';
import { fundIdentitySchema } from '../apps/server/dist/bots/fund-package.js';
import { fundBotPaths,fundInstallationRoot } from '../apps/server/dist/bots/fund-paths.js';
import { auditFundOpenings,auditFundSession,openingQuoteReceipts } from '../apps/server/dist/strategies/fund.js';
import { readOpeningEvidence } from '../apps/server/dist/strategies/opening-evidence.js';

const datePattern=/^\d{4}-\d{2}-\d{2}$/;
function usage(){
  process.stderr.write('用法 node scripts/audit-fund-openings.mjs <本机模拟账户账本> [交易日]\n'
    +'或 node scripts/audit-fund-openings.mjs --all <本机数据目录> <交易日> [--require-fill <Bot ID>]\n');
  process.exit(2);
}

const [file,date,...extra]=process.argv.slice(2);
let report;
if(file==='--all'){
  const [session,flag,required,...rest]=extra;
  if(!date||!datePattern.test(session??'')||rest.length||flag!==undefined&&(flag!=='--require-fill'||!required))usage();
  const root=dirname(dirname(fileURLToPath(import.meta.url)));
  const data=resolve(date),archived=join(data,'fund-opening-evidence');
  const installation=fundInstallationRoot(data);
  const installed=new Set(installedFundIds(installation));
  const catalog=new Map(fundCatalog(root).map(spec=>[spec.botId,spec]));
  const legacyFile=id=>join(data,'funds',id,'account.json');
  const ids=new Set([...installed,...[...catalog.keys()].filter(id=>lstatSync(legacyFile(id),{throwIfNoEntry:false}))]);
  if(required&&!ids.has(required))usage();
  let observations=[],evidenceError;
  try{observations=readOpeningEvidence(archived,session)??[];}
  catch(error){evidenceError=String(error.message??error);}
  const received=openingQuoteReceipts(session,observations);
  const accounts=[...ids].sort().map(botId=>{
    const spec=catalog.get(botId);
    const paths=fundBotPaths(installation,botId);
    const canonical=installed.has(botId);
    const info={botId,name:spec?.name??botId,strategy:spec?.id??null,ledgerSource:canonical?'实例目录':'迁移前账本'};
    try{
      let accountId;
      if(canonical){
        if(!lstatSync(paths.identity).isFile()||!lstatSync(paths.fund,{throwIfNoEntry:false})?.isDirectory())
          throw Error('实例身份或账本目录无效');
        const identity=fundIdentitySchema.parse(JSON.parse(readFileSync(paths.identity,'utf8')));
        if(identity.id!==botId)throw Error('实例身份与目录不一致');
        accountId=identity.accountId;
        info.name=identity.name;
        if(!identity.legacy)info.strategy=botId;
      }else if(lstatSync(join(paths.fund,'account.json'),{throwIfNoEntry:false})){
        throw Error('实例账本缺少身份登记');
      }
      const ledger=canonical?join(paths.fund,'account.json'):legacyFile(botId);
      const file=lstatSync(ledger,{throwIfNoEntry:false});
      if(!file)return {...info,phase:'没有模拟账户账本',complete:false};
      if(!file.isFile())throw Error('账本必须是普通文件');
      const audit=auditFundSession(ledger,session,received);
      if(accountId&&audit.account!==accountId)throw Error('账本账户与实例身份不一致');
      return {...info,...audit};
    }
    catch(error){return {...info,phase:'账本待核',complete:false,reason:String(error.message??error)};}
  });
  const requiredFillMet=required?!!accounts.find(row=>row.botId===required)?.confirmedFills:undefined;
  report={session,registered:accounts.length,archivedBatches:observations.length,
    confirmedFills:accounts.reduce((sum,row)=>sum+(row.confirmedFills??0),0),
    complete:!evidenceError&&accounts.length>0&&accounts.every(row=>row.complete)&&requiredFillMet!==false,
    ...(evidenceError?{evidenceError}:{}),...(required?{requiredBot:required,requiredFillMet}:{}),accounts};
}else{
  if(!file||extra.length||date&&!datePattern.test(date))usage();
  report=auditFundOpenings(resolve(file),date);
}
process.stdout.write(JSON.stringify(report,null,2)+'\n');
if(!report.complete)process.exitCode=1;
