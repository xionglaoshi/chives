import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {MarketSync} from '../apps/server/src/market-sync.js';
import {WaveFund} from '../apps/server/src/strategies/fund.js';
import {simulateCreation,verifiedCreation} from '../apps/server/src/strategies/creation-history.js';
import {installedStrategy,installFundPackage,readInstalledFund,approveInstalledFundRules,applyScheduledFundRules} from '../apps/server/src/bots/fund-install.js';
import {replayFund} from '../apps/server/src/strategies/fund-replay.js';
import {packageFixture} from '../apps/server/test/hub-fixture.js';
import {fixtureBook} from '../apps/server/test/fund-fixtures.js';

const port=Number(process.argv[2]),mode=process.argv[3];
assert(Number.isSafeInteger(port)&&port>0&&port!==18973);
const endpoint='http://127.0.0.1:'+port;
const root=mkdtempSync(join(tmpdir(),'chivesmcp-rules-'));
const calendar=['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-14'];
const at=(i:number,time:string)=>new Date(calendar[i]+'T'+time+':00+08:00');
const daily=join(root,'daily.sqlite'),code='600000.SH';
let fund:ReturnType<typeof readInstalledFund>,account:WaveFund;
const open=()=>new MarketSync(root,()=>[{fund,account,model:'fixture'}],endpoint);
let market=open();
try{
 const db=new DatabaseSync(daily);
 db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
 for(const date of calendar)db.prepare('INSERT INTO bars VALUES(?,?,12,1,3000000)').run(code,date);
 db.close();
 const pkg=packageFixture();
 pkg.strategy.execution={maxSinglePct:8,maxTotalPct:50,maxPositions:5};
 const configuration=installedStrategy(pkg,pkg.id,pkg.name);
 const initialRoot=join(root,'initial');
 const result=await simulateCreation(initialRoot,'market-test',1,{configuration,calendar,from:calendar[0]!,
   through:calendar[1]!,daily,strategy:pkg.id,phase:'delivery',opening:()=>undefined,plan:async()=>[],
   load:async date=>({origin:'archived',capturedAt:date+'T16:00:00+08:00',hash:'a'.repeat(64),valuationHash:'b'.repeat(64),
     valuation:[{code,close:12,adj_factor:1,volume:3000000}],
     board:{date,generated:date,version:pkg.id+'-v1',picks:[],coverage:{status:'complete',expected:1,valid:1},stocks:[]}})});
 const carry=verifiedCreation(initialRoot,'market-test',result,calendar[1]!,'delivery');
 const identity=installFundPackage({requestId:randomUUID(),package:pkg},{
   installationRoot:root,...carry,ownerId:market.uid,reservedIds:[],reservedNames:[],now:at(2,'09:01')});
 const id=identity.id;
 const reload=()=>{
   fund=readInstalledFund(root,id);
   account=new WaveFund(root,root,id,id,true,fund.strategy,identity.accountId,fund.paths.fund);
   assert.equal(account.report().id,identity.accountId);
   market.capture(id);
 };
 reload();
 const initial=fund!.activeDigest;
 const board=(date:string,historical=false)=>({date,generated:date,version:id+'-v1',picks:[],
   coverage:{expected:1,valid:1,status:'complete' as const},
   stocks:[{code,name:'验证样本',price:12,round:0,change:null,volumeRatio:null,gap:null,
      events:date===calendar[2]?['可买入']:historical&&date===calendar[4]?['策略退出']:[],
      evidence:{atr:.5,factor:1,adjusted:12}}]});
 const tick=async(i:number,time:string)=>{
   const now=at(i,time);
   await account.tick(()=>now,calendar,async date=>board(date),daily,
     async codes=>codes.map(code=>({code,quote_time:now.toISOString(),price:12,prev_close:12,limit_up:13.2,
        limit_down:10.8,volume_shares:3000000,order_book:fixtureBook(12)})),
     async input=>input.candidates.map(row=>({code:row.code,budget:200000,reason:'模拟开仓'})),
     undefined,undefined,undefined,undefined,undefined,async(_,date)=>board(date,true));
 };
 const detail=async()=>{
   await market.flush();
   assert.equal(market.status().pending,0,JSON.stringify(market.status()));
   const res=await fetch(endpoint+'/v1/bots/'+market.uid+'/'+id);
   assert(res.ok);
   return res.json();
 };
 await tick(2,'16:00');
 assert.equal(account!.report().last?.pending.length,1);
 assert.equal(account!.report().last?.pending[0]?.budget,80000);
 await tick(3,'09:30');await tick(3,'16:00');
 const old=await detail();
 assert.equal(old.state.positions.length,1);
 assert.deepEqual(old.package.strategy.execution,pkg.strategy.execution);
 assert.equal(old.state.positions[0].shares,6600);
 assert(old.state.positions[0].shares*12<=old.state.equity*.08);
 assert.equal(old.state.trades[0].side,'买入');
 const draft=fund!.revisions.propose({base:initial,reason:'调整持仓期限',
   changes:{strategy:{...pkg.strategy,execution:{...pkg.strategy.execution,maxSinglePct:6},mechanical:{...pkg.strategy.mechanical,maxHoldingSessions:8}}}},at(3,'16:01'));
 const replay=(configuration:typeof fund.strategy)=>replayFund({configuration,calendar,from:calendar[0]!,
   through:calendar[1]!,daily,strategy:id,opening:()=>undefined,
   load:async date=>({board:board(date),origin:'reconstructed'})});
 const baseline=await replay(fund!.strategy),proposal=await replay(fund!.configuration(draft.package));
 const receipt=fund!.revisions.saveReplay(draft.id,calendar[0]!,calendar[1]!,{baseline,proposal},at(3,'16:02'));
 assert.equal(approveInstalledFundRules(fund!,draft.id,receipt.receipt,at(3,'16:03')).status,'scheduled');
 assert(!applyScheduledFundRules(fund!,account!,calendar,at(3,'16:04')));
 assert(!applyScheduledFundRules(fund!,account!,calendar,at(4,'09:00')));
 market.capture(id);
 const scheduled=await detail();
 assert.deepEqual(scheduled.versions,old.versions);
 assert.equal(scheduled.summary.seq,old.summary.seq);
 const originalFetch=globalThis.fetch;
 if(mode==='offline')globalThis.fetch=async()=>{throw Error('offline');};
 try{
   if(mode==='interrupted'){
     account!.activateRules(fund!.strategy,fund!.configuration(draft.package),calendar[4]!,calendar,receipt.receipt,at(4,'08:29'));
     assert.equal(fund!.revisions.scheduled()?.id,draft.id);
     assert.deepEqual((await detail()).versions,old.versions);
   }
   assert(applyScheduledFundRules(fund!,account!,calendar,at(4,'08:30')));
   if(mode==='offline'){
     await market.flush();
     assert.equal(market.status().pending,1);
     await market.close();
     market=open();
     assert.equal(market.status().pending,1);
   }
 }finally{globalThis.fetch=originalFetch;}
 const live=await detail();
 assert.equal(live.package.strategy.execution.maxSinglePct,6);
 assert(live.state.positions[0].shares*12>live.state.equity*.06);
 assert.deepEqual(live.versions.map((v:{version:string})=>v.version),[initial,draft.digest]);
 await market.close();
 market=open();
 reload();
 const next=await detail();
 assert.deepEqual(next.versions,live.versions);
 assert.equal(next.summary.seq,live.summary.seq);
 assert.equal(live.summary.seq,old.summary.seq+1);
 assert.deepEqual(next.versions.map((v:{version:string})=>v.version),[initial,draft.digest]);
 for(const k of ['positions','trades','curve','cash','equity'])assert.deepEqual(next.state[k],old.state[k],k);
 assert(!applyScheduledFundRules(fund!,account!,calendar,at(4,'08:31')));
 await tick(4,'16:00');
 assert.equal(account!.report().last?.pending[0]?.side,'卖出');
 await tick(5,'09:30');await tick(5,'16:00');
 const final=await detail();
 assert.deepEqual(final.versions,next.versions);
 assert.deepEqual(final.state.trades.map((t:{side:string})=>t.side),['买入','卖出']);
 assert.deepEqual(final.state.trades[0],old.state.trades[0]);
 assert.equal(final.state.positions.length,0);
 assert.equal(final.state.curve.length,4+result.days);
 console.log('verified',mode,process.env.TZ,final.state.curve.length,'sessions',final.versions.length,'versions',final.state.trades.length,'fills');
}finally{await market.close();rmSync(root,{recursive:true,force:true});}
