// Local operator only. No HTTP endpoint accepts an externally supplied personal ledger.
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {isAbsolute,join} from 'node:path';
import {fundPackageSchema,fundPackageDigest} from '../apps/server/dist/bots/fund-package.js';
import {installFundPackage,readInstalledFund} from '../apps/server/dist/bots/fund-install.js';
import {checkPublicRules} from '../apps/server/dist/market-sync.js';
import {marketDefense} from '../apps/server/dist/strategies/turnaround.js';
import {WaveFund} from '../apps/server/dist/strategies/fund.js';

const repo=fileURLToPath(new URL('../',import.meta.url));
const [file,ledger,flag,confirmation]=process.argv.slice(2);
assert(file&&ledger&&isAbsolute(file)&&isAbsolute(ledger)&&(!flag||flag==='--confirm'),
  '用法：node scripts/fund-study-install.mjs <创建请求绝对路径> <历史账本绝对路径> [--confirm 摘要]');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const request=read(file),pkg=fundPackageSchema.parse(request.package),rows=read(ledger);
checkPublicRules(pkg);
const study=pkg.research,policy=pkg.strategy.turnaround;
assert(study&&policy&&pkg.strategy.executor==='fscore'&&!pkg.strategy.assessment&&pkg.strategy.botId===pkg.id);
const primary=study.trials.find(t=>t.id===study.primary);
assert.equal(rows.length,study.dates.length);
const stamp=digest([request.requestId,fundPackageDigest(pkg),rows]);
const near=(v,w,tolerance=.005)=>assert(Number.isFinite(v)&&Number.isFinite(w)&&Math.abs(v-w)<=tolerance,String(v)+' ≠ '+w);
const history=[],holdings=new Map(),closes=[];
let cash=1e6,top=cash,drawdown=0,fills=0,adjustments=0;
for(const [i,row] of rows.entries()){
  const {date,benchmark,positions,trades,equity,replayAdjustments}=row;
  assert.equal(date,study.dates[i]);
  assert(benchmark>0&&equity>0&&row.cash>=0&&positions.length<=10);
  near(benchmark/rows[0].benchmark*1e6,study.benchmark[i],.501);
  for(const a of replayAdjustments){
    const h=holdings.get(a.code);
    assert(h&&a.after>0);near(h.qty,a.before,.00001);h.qty=a.after;adjustments++;
  }
  for(const t of trades){
    const [day,sym,why,qty,price,fee,trigger]=primary.fills[fills++];
    assert(day===i&&why===t.reason&&t.date===date&&t.signal<date&&t.status==='已成交');
    assert.deepEqual(study.symbols[sym],[t.code,t.name]);
    assert(t.side===(qty>0?'买入':'卖出')&&t.shares>0);
    if(trigger>=0)assert.equal(study.dates[trigger],t.signal);
    near(t.shares,Math.abs(qty),1e-7);near(price,t.price);near(fee,t.cost);
    const h=holdings.get(t.code)??{qty:0,cost:0};
    const paid=t.shares*t.price;
    if(qty>0){cash-=paid+t.cost;h.cost+=paid+t.cost;h.qty+=t.shares;}
    else{
      assert(h.qty+1e-6>=t.shares);
      const sold=h.cost*t.shares/h.qty;
      near(sold,t.soldCost);near(paid-t.cost-sold,t.realizedPnl);
      cash+=paid-t.cost;h.cost-=sold;h.qty-=t.shares;
    }
    if(h.qty<1e-6)holdings.delete(t.code);else holdings.set(t.code,h);
  }
  near(cash,row.cash);near(primary.nav[i],equity,.501);
  assert.equal(new Set(positions.map(p=>p.code)).size,positions.length);
  assert.equal(holdings.size,positions.length);
  let value=cash;
  for(const p of positions){
    const h=holdings.get(p.code);
    near(p.shares,h.qty,.00001);near(p.cost,h.cost);
    assert(p.close>0&&p.shares*p.close<=equity*.35);value+=p.shares*p.close;
  }
  near(value,equity);
  top=Math.max(top,equity);drawdown=Math.max(drawdown,1-equity/top);
  closes.push(benchmark);
  const prior=history.at(-1);
  history.push({date,benchmark,positions,trades,equity,cash:row.cash,replayAdjustments,
    defense:marketDefense(policy,prior?.defense??0,closes.slice(-60),1-equity/top),
    previous:prior?digest(prior):'',snapshot:digest(row),generated:new Date(date+'T15:00:00+08:00').toISOString(),
    review:['创建前历史模拟 · 复权等价股数，首五分钟均价模拟成交'],pending:[],evidence:[],omissions:[],gaps:[]});
}
assert.equal(fills,primary.fills.length);
assert.equal(holdings.size,0,'仅支持空仓结转，未平仓回放需先核实公司行动及可卖股数');
const ownerId=read(join(repo,'user-data/secrets/market/device.json')).uid;
const now=new Date();
function install(root){
  const identity=installFundPackage(request,{ownerId,installationRoot:root,repoRoot:repo,now,
    reservedNames:['总顾问'],reservedIds:['advisor'],requireLimits:true,catalogWorkshop:true,historicalClose:history});
  const {strategy,revisions}=readInstalledFund(root,identity.id);
  const dir=join(root,'bots',identity.id,'fund');
  const report=new WaveFund(repo,root,identity.id,strategy.id,true,strategy,identity.accountId,dir).report();
  assert.equal(digest(revisions.active().research),digest(study));
  assert.equal(report.replayThrough,history.at(-1).date);
  assert.equal(report.id,identity.accountId);
  assert.equal(report.status,'running');
  assert(report.days>=history.length);
  assert.equal(digest(read(join(dir,'account.json')).state.days.slice(0,history.length)),digest(history));
  return {bot:identity.id,status:report.status,through:report.replayThrough,days:report.days,fills,adjustments,cash,drawdown,stamp};
}
const scratch=mkdtempSync(join(tmpdir(),'chives-replay-'));
try{
  const preview=install(scratch);
  if(flag){assert.equal(confirmation,stamp);console.log(JSON.stringify({...install(repo),installed:true}));}
  else console.log(JSON.stringify({...preview,installed:false}));
}finally{rmSync(scratch,{recursive:true,force:true});}
