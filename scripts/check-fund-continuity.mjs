// Local, read-only. An audit cannot create orders, equity points, or a delivery receipt.
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {fundRuleVersions,localTime} from '../apps/server/dist/strategies/fund.js';
import {replayGap} from '../apps/server/dist/strategies/fund-continuity.js';
import {minuteRoot,inventory,csi300,readTape,withCSI,cashCalendar,sha} from '../apps/server/dist/strategies/minute-tape.js';
import {factorLoader} from '../apps/server/dist/strategies/morning-factors.js';
import {bookLoader,view} from '../apps/server/dist/strategies/minute-books.js';
import {paperPath} from '../apps/server/dist/strategies/liquidity-dice.js';
import {morningSignals,morningDay} from '../apps/server/dist/strategies/morning.js';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const [id,flag,...rest]=process.argv.slice(2);
if(!/^[a-z][a-z0-9_]*_fund$/.test(id??'')||flag&&flag!=='--research'||rest.length)
  throw Error('node scripts/check-fund-continuity.mjs <bot_id> [--research]');
const read=file=>JSON.parse(readFileSync(file,'utf8'));
const folder=join(root,'bots',id);
const {state,hash}=read(join(folder,'fund','account.json'));
assert.equal(sha(JSON.stringify(state)),hash,'账户读取校验失败');
const strategy=read(join(folder,'strategy','strategy.json'));
assert.equal(strategy.botId,id);
const calendar=read(join(root,'runtime','trade_calendar.json'));
const cut=state.replayThrough;
const first=state.days.find(x=>x.date>cut);
const end=first?.date??localTime(new Date(state.created)).slice(0,10);
const gap=replayGap(first?calendar:calendar.filter(x=>x<end),cut,end,first?.date);
const audit={id,through:cut,resumed:first?.date,partial:first?.omissions.some(o=>!o.code&&o.reason.includes('部分交易时段')),
  gap:gap??null,dates:gap?calendar.filter(d=>d>=gap.from&&d<=gap.to):[],researchOnly:true};

async function investigate(){
  if(!gap||strategy.intraday?.version!=='morning-v1')return;
  const dir=minuteRoot(root),inv=inventory(dir),index=csi300(dir);
  const start=state.days[0].date;
  const factors=join(dir,'momentum',start,'manifest.json');
  const official=existsSync(factors)?read(factors):{};
  const depth=join(dir,'books','manifest.json');
  const books=existsSync(depth)?read(depth).days:{};
  audit.coverage=audit.dates.map(date=>({date,quotes:!inv.has(date)?'missing':inv.get(date).estimated?'estimated':'original',
    index:index.has(date),factors:!!official[date],bookFile:!!books[date]}));
  // No substitution without an explicit local research run.
  if(!flag&&audit.coverage.some(r=>r.quotes!=='original'||!r.index||!r.factors)){
    audit.blocked='原始分钟、同步指数或同窗口因子不全，未推算成交。';return;
  }
  assert.equal(fundRuleVersions(strategy.id,strategy).version,state.version);
  assert(!state.ruleTransitions?.length,'发生过策略切换，需要使用原版本逐段核对');
  const begin=state.days.findLastIndex(d=>d.date===cut);
  assert(begin>=0);
  let i=Math.max(0,begin-20);
  while(i>0&&state.days[i].positions.length)i--;
  const base=state.days[i];
  assert(!base.positions.length&&base.equity===base.cash,'缺少可核实的空仓起点');
  let account={cash:base.cash,positions:{},last:base.date};
  const actions=cashCalendar(dir,calendar),reader=bookLoader(join(dir,'books'));
  const primary=factorLoader(dir,calendar.filter(d=>d>=start));
  const other=flag?readdirSync(join(dir,'momentum')).filter(d=>d!==start&&d<cut&&/^\d{4}-\d\d-\d\d$/.test(d))
    .sort().reverse().map(d=>({from:d,manifest:read(join(dir,'momentum',d,'manifest.json')),load:factorLoader(dir,calendar.filter(x=>x>=d))})):[];
  const run=audit.replay=[];
  let previous,model;
  const rule=strategy.intraday,limits=strategy.execution;
  for(const date of calendar.filter(d=>d>base.date&&d<=gap.to)){
    const row=inv.get(date),benchmark=index.get(date);
    if(!row||!benchmark||row.estimated&&!flag){audit.stopped=date;break;}
    const alt=!official[date]&&date>cut?other.find(o=>o.manifest[date]):undefined;
    if(!official[date]&&!alt){audit.stopped=date;break;}
    const raw=await readTape(dir,row),t=withCSI(raw,benchmark);
    if(previous!==undefined)assert.equal(previous,benchmark.prev);
    previous=benchmark.close;
    if(actions.has(date))t.cashActions=actions.get(date);
    t.morning=(alt?.load??primary)(t);
    if(date===cut)model=t.morning.model;
    if(alt){
      assert(model?.lastTraining&&model.lastTraining<cut,'缺少可冻结的截止日模型');
      t.morning={...t.morning,model};
    }
    const quotes=reader.read(raw);
    const pool=morningSignals(t,rule,limits,900);
    const result=morningDay(t,rule,limits,account,900,view(quotes.books,paperPath,false),pool);
    const fills=result.events.filter(x=>['buy','sell'].includes(x.action));
    if(date<=cut){
      const check=state.days.find(d=>d.date===date);
      assert.equal(result.equity,check.equity);
      assert.equal(result.account.cash,check.cash);
      assert.deepEqual(fills.map(x=>[x.code,x.action==='buy'?'买入':'卖出',x.shares,x.price]),
        check.trades.filter(t=>t.shares>0).map(t=>[t.code,t.side,t.shares,t.price]));
      audit.matched=(audit.matched??0)+1;
    }else{
      const selected=result.events.find(e=>e.action==='signal');
      if(selected)assert(morningSignals(t,rule,limits,selected.time).signals.some(x=>x.s.code===selected.code&&x.time===selected.time));
      run.push({date,estimated:t.estimated,factorsFrom:alt?.from??start,frozen:!!alt,books:quotes.books.size,
        signalled:[...new Set(pool.signals.map(x=>x.s.code))],selected:selected?.code,events:result.events});
    }
    account=result.account;
  }
  audit.signals=run.filter(r=>r.signalled.length).length;
  audit.decisions=run.filter(r=>r.selected).length;
  audit.buys=run.flatMap(r=>r.events).filter(e=>e.action==='buy').length;
}
await investigate();
console.log(JSON.stringify(audit,null,2));
