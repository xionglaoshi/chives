#!/usr/bin/env node
import {createHash,randomUUID} from 'node:crypto';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {createApp} from '../apps/server/dist/app.js';
import {loadConfig} from '../apps/server/dist/config.js';
import {readInstalledFund} from '../apps/server/dist/bots/fund-install.js';
import {FundOperations,saveFundMemory} from '../apps/server/dist/strategies/fund-operations.js';
import {FundStrategyScan} from '../apps/server/dist/strategies/catalog.js';
import {openingSnapshots,readOpeningEvidence} from '../apps/server/dist/strategies/opening-evidence.js';
import {auditFundSession,openingQuoteReceipts} from '../apps/server/dist/strategies/fund.js';
import {readValuationRows} from '../apps/server/dist/strategies/strategy-evidence.js';
import {FakeDriver} from '../apps/server/dist/harness/fake.js';

const [receipt,mode,...extra]=process.argv.slice(2);
const verifyExit=mode==='--verify-exit';
if(!receipt||extra.length||mode&&!verifyExit)
  throw Error('用法：node scripts/audit-fund-installed-replay.mjs <新的回执路径> [--verify-exit]');
const repoRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const root=mkdtempSync(join(tmpdir(),'chives-installed-replay-'));
const dataDir=join(root,'user-data');
const headers={'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'};
const config={...loadConfig({}),repoRoot,botsDir:join(repoRoot,'bots'),dataDir,port:0,harness:'fake',classifier:'rules'};
const calendar=['2026-12-09','2026-12-10','2026-12-11'];
const exitDate=calendar[2];
const evidenceDir=join(repoRoot,'user-data/fund-opening-evidence');
const daily=join(repoRoot,'public-data/mechanical-cache/marketdata/daily.sqlite');
const originalRecords=date=>readOpeningEvidence(evidenceDir,date)
  ?.filter(row=>row.source==='Chives 数据站 market_quote')??[];
let clock=new Date(calendar[0]+'T08:00:00+08:00');
const observe=[{left:'close',op:'gt',right:10}];
const momentum={version:'v1',metrics:{close:{kind:'close'},previous:{kind:'close',lag:1}},
  observe,buy:[...observe,{left:'close',op:'gte',right:'previous',multiplier:0.98}],
  sell:[{left:'close',op:'lt',right:'previous',multiplier:0.98}],rank:{metric:'close',order:'descending'}};
const liquidity={...momentum,metrics:{...momentum.metrics,volume:{kind:'volume_ratio',sessions:5}},
  buy:[...observe,{left:'volume',op:'gt',right:0.5}]};
const spec={botId:'history_fund',id:'history_validation',name:'价量行',title:'本机历史验收样例',
  summary:'日线收盘价格和量比条件复核。',persona:'独立按规则观察。',rules:'叠加收盘与前收盘阈值。',
  history:'隔离历史信号验收。',example:'规则满足时进入候选。',principle:'复权价格比较与量价验证。',
  sources:[{title:'本机验收说明',url:'https://example.com/strategy-fixture'}],
  cadence:'daily',reviewFocus:{title:'行情与成交',metrics:{close:'收盘',previous:'前收盘'}}};
const first={format:2,id:spec.botId,name:spec.name,release:'1.0.0',portrait:'woman-20',strategy:{...spec,mechanical:momentum},
  introduction:'我观察成交活跃且价格稳步抬高的股票，尝试赚趋势持续带来的收益。我会等待收盘站上突破线并得到量能确认后才考虑买入。若价格跌回保护线以下，说明原有趋势失效，我按规则退出并复盘当时的证据。',
  persona:'按日线数据逐项核对。',duties:'在隔离账户模拟经营。',review:'核对选股、预算及成交。',
  guide:'只用于隔离环境测试篇幅校验。'.repeat(260),ruleCases:{format:1,scenarios:[
    ['entry',[12,12,12,200]],['skip',[10,10,10,100]],['exit',[8,8,8,100]],['missing',null],
  ].map(([kind,bar])=>({kind,base:[10,10,10,100],tail:[bar],weekEnd:true,monthEnd:true}))}};
const second={...first,id:'history_mix_fund',name:'同频者',strategy:{...spec,botId:'history_mix_fund',id:'history_mix_validation',name:'同频者',
  composite:{version:'v1',components:[
    {id:'momentum',label:'收盘确认',cadence:'daily',weight:60,rule:momentum},
    {id:'liquidity',label:'量比确认',cadence:'daily',weight:40,rule:liquidity},
  ],buy:{mode:'weighted',matches:2,points:80},sell:{mode:'any'},veto:['momentum']}}};
async function withApp(body){
  const prompts=new Map(),driver=new FakeDriver();
  driver.prompt=async(bot,_session,text,sink)=>{
    prompts.set(bot.id,text);
    sink({type:'message',text:'隔离核对：已读取本经理模拟账户。'});
    return {stopReason:'end_turn'};
  };
  const app=createApp({config,driver,now:()=>clock,startSchedulers:false});
  try{
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+app.server.address().port+'/api/settings/desk/';
    return await body(async(path,input)=>{
      const response=await fetch(base+path,{headers,...(input?{method:'POST',body:JSON.stringify(input)}:{})});
      const output=await response.json();
      assert.ok(response.ok,JSON.stringify(output));
      return output;
    },app,prompts);
  }finally{app.sse.closeAll();await new Promise(resolve=>app.server.close(resolve));await app.close();}
}

async function run(){
  let exitFrames,exitEvidence,exitValuationAvailable=false;
  if(verifyExit){
    exitEvidence=originalRecords(exitDate);
    exitFrames=openingSnapshots(exitDate,exitEvidence);
    exitValuationAvailable=readValuationRows(daily,exitDate).length>0;
    if(!exitFrames.length){
      writeFileSync(resolve(receipt),JSON.stringify({exitDate,exitReplay:{verified:false,status:'缺少卖出日原始开盘盘口',
        archivedFrames:0,closingValuationAvailable:exitValuationAvailable}},null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(exitDate+' 缺少卖出日原始开盘盘口');
      process.exitCode=2;
      return;
    }
  }
  const identities=await withApp(async request=>{
    const output=[];
    for(const pkg of [first,second]){
      const identity=await request('fund-bot-install',{requestId:randomUUID(),package:pkg});
      assert.equal((await request('funds/'+identity.id)).initial,1_000_000);
      output.push(identity);
    }
    return output;
  });
  const funds=identities.map(({id})=>readInstalledFund(root,id));
  const byId=new Map(funds.map(fund=>[fund.identity.id,fund]));
  const scanner=new FundStrategyScan(repoRoot,daily,join(dataDir,'fund-strategy-catalog.json'));
  const records=originalRecords(calendar[1]);
  assert.ok(records?.length,'缺少本机开盘原始回执');
  cpSync(join(repoRoot,'user-data/fund-opening-evidence',calendar[1]),
    join(dataDir,'fund-opening-evidence',calendar[1]),{recursive:true});
  const fixedFixture=new Set(['601088.SH','600590.SH','000651.SZ','600036.SH','600519.SH','603232.SH',
    '300652.SZ','301316.SZ','002095.SZ','603162.SH','603112.SH','301252.SZ']);
  const operating=new FundOperations(funds.map(fund=>fund.strategy),repoRoot,dataDir,true,
    id=>byId.get(id)?.identity.accountId,id=>byId.get(id)?.paths.fund);
  const boardCounts={},boardErrors={};let quotes=[];
  const tick=()=>operating.run({
    now:()=>clock,calendar,daily,enabled:()=>true,
    board:async(spec,date)=>{
      const board=await scanner.load(spec.id,date).catch(error=>{
        boardErrors[spec.id]=String(error.message).slice(-1800);
        throw error;
      });
      boardCounts[spec.id]??={};
      boardCounts[spec.id][date]={candidates:board.stocks.filter(stock=>stock.events.includes('可买入')).length,coverage:board.coverage};
      return board;
    },
    quotes:async codes=>quotes.filter(row=>codes.includes(row.code)),
    plan:async(_spec,input)=>input.candidates.map(row=>({code:row.code,
      budget:fixedFixture.has(row.code)?Math.min(25_000,Math.floor(input.cash/input.candidates.length)):0,
      reason:'隔离验收预算，每只最多25000，验证原始盘口可重放'})),
    review:async()=>({}),finished:(spec,account)=>saveFundMemory(byId.get(spec.botId).paths.workspace,spec,account),
    failed:(_spec,error)=>{throw error;},
  });
  clock=new Date(calendar[0]+'T16:00:00+08:00');
  await tick();
  const planned=[...operating.accounts.values()].map(account=>account.report().last?.pending.length??0);
  assert.ok(planned.every(count=>count>0),'隔离样例没有产生买入计划 '+JSON.stringify({
    planned,boardCounts,boardErrors,checks:[...operating.accounts.values()].map(account=>{
      const report=account.report();
      return {note:report.note,days:report.days,check:report.check,latest:report.last?.date,
        omissions:report.last?.omissions.filter(row=>fixedFixture.has(row.code)),decision:report.lastDecision};
    }),
  }));
  for(const frame of records){
    clock=new Date(frame.at);quotes=frame.quotes;
    await tick();
  }
  clock=new Date(calendar[1]+'T16:00:00+08:00');quotes=[];
  await tick();
  const exitPlans=new Map([...operating.accounts].map(([id,account])=>{
    const day=account.report().last;
    return [id,{lastSettlement:day?.date,nextSession:exitDate,
      positions:day?.positions.map(({code,name,shares,bought})=>({code,name,shares,bought}))??[],
      scheduledSells:day?.pending.filter(order=>order.side==='卖出')
        .map(({code,name,signal,reason})=>({code,name,signal,reason}))??[]}];
  }));
  if(exitFrames){
    for(const frame of exitFrames){clock=frame.at;quotes=frame.quotes;await tick();}
    clock=new Date(exitDate+'T09:35:00+08:00');quotes=[];
    await tick();
    if(exitValuationAvailable){clock=new Date(exitDate+'T16:00:00+08:00');await tick();}
  }
  const results=await withApp(async(request,app,prompts)=>{
    const output=[];
    for(const [index,identity] of identities.entries()){
      const ledger=await request('funds/'+identity.id);
      assert.equal(ledger.id,identity.accountId);
      assert.ok(ledger.days>=2);
      const filled=ledger.trades.filter(row=>row.date===calendar[1]&&row.side==='买入'&&row.shares>0).length;
      assert.ok(filled>0,'没有经原始盘口验证的成交 '+identity.id);
      const path=byId.get(identity.id).paths.workspace;
      const notes=JSON.parse(readFileSync(join(path,'经营记录.json'),'utf8'));
      assert.equal(notes.account,identity.accountId);
      assert.ok(notes.recentReview);
      const task=app.store.tasks.create({botId:'advisor',startedAt:clock.toISOString()});
      const owner={botId:'advisor',taskId:task.id,depth:0};
      const started=await app.delegations.delegate(owner,{bot:identity.id,brief:'核对当前模拟账户',reportBack:false});
      assert.ok(started.id,JSON.stringify(started));
      const [answer]=await app.delegations.wait(owner,{ids:[started.id],waitSeconds:3});
      assert.equal(answer.status,'done');
      assert.match(prompts.get(identity.id),/本机模拟账本/);
      app.store.tasks.finish(task.id,'done',clock.toISOString());
      const revisions='fund-bot-revisions?botId='+identity.id;
      const current=await request(revisions);
      const proposed=structuredClone(index===0?first.strategy:second.strategy);
      const buyRules=proposed.mechanical?.buy??proposed.composite.components[0].rule.buy;
      buyRules[0].right=100_000;
      const draft=await request(revisions,{action:'propose',proposal:{base:current.digest,
        reason:'验证调高阈值后停止新增买入',changes:{strategy:proposed}}});
      const beforeReplay=await request(revisions);
      assert.equal(beforeReplay.digest,current.digest);
      assert.ok(beforeReplay.drafts.some(item=>item.id===draft.id));
      const ledgerPath=join(byId.get(identity.id).paths.fund,'account.json');
      const liveBytes=readFileSync(ledgerPath);
      const compared=await request(revisions,{action:'replay',id:draft.id,from:calendar[0],through:calendar[1]});
      assert.equal(compared.digest,draft.digest);
      assert.equal(compared.baseline.settledDays,2,JSON.stringify(compared.baseline.checks));
      assert.equal(compared.proposal.settledDays,2,JSON.stringify(compared.proposal.checks));
      assert.ok(compared.baseline.observations[0].planned>compared.proposal.observations[0].planned);
      assert.deepEqual(readFileSync(ledgerPath),liveBytes);
      assert.deepEqual(await request(revisions),beforeReplay);
      const replay={baselineOrders:compared.baseline.observations[0].planned,
        draftOrders:compared.proposal.observations[0].planned,complete:compared.proposal.complete,unchanged:true};
      const exitFollowup=exitPlans.get(identity.id);
      const buyingAudit=verifyExit?auditFundSession(ledgerPath,calendar[1],openingQuoteReceipts(calendar[1],records)):undefined;
      const openingAudit=exitEvidence?auditFundSession(ledgerPath,exitDate,openingQuoteReceipts(exitDate,exitEvidence)):undefined;
      const exits=openingAudit&&exitFollowup?.scheduledSells.map(order=>{
        const position=exitFollowup.positions.find(row=>row.code===order.code);
        const fills=openingAudit.fills.filter(row=>row.code===order.code&&row.side==='卖出'&&row.signal===order.signal);
        const shares=fills.filter(row=>row.receivedAt).reduce((sum,fill)=>sum+fill.shares,0);
        const remaining=openingAudit.positions?.find(row=>row.code===order.code)?.shares??0;
        const verified=openingAudit.complete&&!!position&&shares===position.shares&&remaining===0;
        return {...order,expectedShares:position?.shares,shares,remaining,verified,fills,
          nonfills:openingAudit.nonfills.filter(row=>row.code===order.code&&row.side==='卖出')};
      });
      const exitReplay=openingAudit&&{
        verified:buyingAudit?.complete===true&&buyingAudit.confirmedFills>=filled
          &&ledger.days===3&&ledger.last.date===exitDate&&ledger.last.equity!==null
          &&!!exits?.length&&exits.every(order=>order.verified),
        settled:ledger.days===3&&ledger.last.date===exitDate&&ledger.last.equity!==null,buyingAudit,openingAudit,exits,
      };
      output.push({id:identity.id,planning:planned[index],filled,days:ledger.days,
        positions:ledger.last.positions.length,balancesChecked:ledger.last.equity!==null,memoryChecked:true,consultationChecked:true,
        board:boardCounts[identity.id],replay,exitFollowup,...(exitReplay?{exitReplay}:{})});
    }
    return output;
  });
  const exitVerified=verifyExit&&results.every(row=>row.exitReplay?.verified);
  const report={dateRange:verifyExit?calendar:calendar.slice(0,2),marketData:'本机历史日线及真实开盘盘口归档',
    decisionSource:'固定验收策略预算样例，未调用外部模型',archivedFrames:records.length,results,
    ...(exitEvidence?{exitReplay:{verified:exitVerified,archivedFrames:exitEvidence.length,closingValuationAvailable:exitValuationAvailable,
      sha256:createHash('sha256').update(JSON.stringify(exitEvidence)).digest('hex')}}:
      {limit:'本次只重放12月10日开盘盘口，卖出使用 --verify-exit 复验'})};
  writeFileSync(resolve(receipt),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({tested:results.map(row=>({id:row.id,filled:row.filled,days:row.days})),...(verifyExit?{exitVerified}:{})}));
  if(verifyExit&&!exitVerified)process.exitCode=2;
}

try{await run();}finally{rmSync(root,{recursive:true,force:true});}
