import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {minuteExecution,type MorningRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {FundDay} from './fund.js';
import type {Tick} from './fund-execution.js';
import {verifiedBook} from './fund-execution.js';
import {type MinuteAccount} from './minute-engine.js';
import {cashCalendar,readTape,sha,minuteRoot,inventory,type TapeRow} from './minute-tape.js';
import {checkFactors} from './morning-factors.js';
import {advanceShadow} from './minute-shadow.js';
import {minuteNames} from './minute-archive.js';
import {auditMinuteMatches,settleMinute} from './minute-ledger.js';

import {liveSession,minuteSlot,scanSummary} from './minute-session.js';
import type {GatewayOptions} from '../dashboard/gateway.js';
type LiveInput={row:TapeRow;minute:number;morning:unknown;books:Tick[];indexClose?:number};

const hash=(x:unknown)=>sha(JSON.stringify(x));
function simulationPath(directory:string,id:string,rule:MorningRule,limits:ExecutionPolicy){
  return join(directory,'minute-clock',hash([id,rule,limits]),'simulation');
}
export function previousScan(directory:string,id:string,date:string,rule:MorningRule,limits:ExecutionPolicy){
  const base=simulationPath(directory,id,rule,minuteExecution(limits,rule));
  return scanSummary(join(base,date,'session.json'),date,rule);
}
async function startingAccount(repo:string,last:FundDay,carry?:MinuteAccount){
  const held=last.positions[0];
  if(carry){
    const h=held&&carry.positions[held.code];
    if(carry.last!==last.date||carry.cash!==last.cash||Object.keys(carry.positions).length!==last.positions.length||
       held&&(!h||h.shares!==held.shares||h.mark!==held.close||h.date!==held.bought))
      throw Error('上一交易日分钟余额、持仓或买入日期不符');
    return carry;
  }
  const result:MinuteAccount={cash:last.cash,last:last.date,positions:{}};
  if(held){
    if(last.positions.length!==1||!held.entryPrice)throw Error('分钟期末持仓不完整');
    const dir=minuteRoot(repo),row=inventory(dir).get(last.date);
    if(!row||row.estimated||row.sha!==last.minuteMatch?.market)throw Error('期末持仓缺少原始收盘记录');
    const quote=(await readTape(dir,row)).stocks.find(s=>s.code===held.code);
    if(!quote?.mark||quote.mark!==held.close)throw Error('期末持仓收盘估值不符');
    result.positions[held.code]={code:held.code,shares:held.shares,mark:held.close,cost:held.cost,date:held.bought,
      entryPrice:held.entryPrice,volumes:{},delayed:held.bought<last.date,sealed:quote.mark===quote.up};
  }
  return result;
}

// The only clock is the service clock. Never transfer a research or verification account.
export async function observeMinute(input:{repo:string;directory:string;accountId:string;calendar:readonly string[];
  rule:MorningRule;limits:ExecutionPolicy;last:FundDay;opening?:MinuteAccount;gateway:GatewayOptions;
  enabled:()=>boolean;liveDate?:string;onShadow?:(date:string,stamp:number)=>void}){
  const {repo,directory,accountId,calendar,rule,last,gateway,enabled}=input;
  const root=join(repo,'runtime','intraday-live'),file=join(root,'index.json');
  const slot=minuteSlot(new Date());
  // Recover only the day actually observed. A power-off is not a licence to
  // replay unobserved signals, orders or whole sessions into the account.
  const recovery=!!input.liveDate&&input.liveDate<slot.date;
  const date=recovery?input.liveDate!:slot.date,at=recovery?900:slot.at,i=calendar.indexOf(date);
  if(at===null||i<1||date<=last.date||!enabled())return;
  if(input.liveDate&&input.liveDate!==date)throw Error('交易时钟早于当前模拟账户');
  const limits=minuteExecution(input.limits,rule);
  const base=simulationPath(directory,accountId,rule,limits),dir=join(base,date);
  const opening=await startingAccount(repo,last,input.opening);
  // If a separately supplied real-time stream started the day, never switch
  // its evidence source mid-session. A stale index cannot disable native quotes.
  const adapter=existsSync(file)?JSON.parse(readFileSync(file,'utf8')) as LiveInput:undefined;
  const external=existsSync(join(dir,'minute-shadow.json'))||
    (adapter?.row.date===date&&adapter.minute===570&&at===570&&!existsSync(join(dir,'session.json')));
  if(!external)return liveSession({repo,base,calendar,date,at,rule,limits,last,opening,enabled,gateway,recovery});
  if(!adapter||adapter.row.date!==date||adapter.minute!==at)throw Error('独立分钟源尚未更新');
  const {row,morning,books,indexClose}=adapter;
  const tape=await readTape(root,row);
  if(tape.benchmark!=='csi300'||!tape.benchmarkSha||!Array.isArray(books)||tape.estimated||!tape.stocks.length)
    throw Error('未取得合格的同步分钟截面');
  tape.morning=checkFactors(morning,tape,calendar,at);
  if(!tape.morning.model?.seal2)throw Error('缺少可用的早盘评分模型');
  const actions=cashCalendar(root,calendar).get(date);
  if(actions)tape.cashActions=actions;
  const depth=new Map<string,Tick>();
  for(const tick of books){
    const m=Math.ceil((Date.parse(tick.quote_time)-Date.parse(date+'T00:00:00+08:00'))/60000);
    const k=tick.code+'@'+m;
    if(depth.has(k)||!verifiedBook(tick)||m<571||m>at||m>690&&m<781)throw Error('实时盘口时钟、有效性或唯一性不符');
    depth.set(k,tick);
  }
  if(!enabled())return;
  const {checkpoint}=advanceShadow(dir,tape,at,depth,calendar,rule,limits,new Date(),opening);
  if(checkpoint.events.some(e=>e.gap))throw Error('实时盘口缺口，保持待核');
  if(at!==900){
    input.onShadow?.(date,Date.parse(date+'T00:00:00+08:00')/1000+at*60);
    return;
  }
  if(!indexClose||!Number.isFinite(indexClose)||indexClose<=0)throw Error('缺少沪深300真实收盘点位');
  const end=checkpoint.account;
  const equity=Math.round(100*(end.cash+Object.values(end.positions).reduce((s,p)=>s+p.shares*p.mark,0)))/100;
  const {day,frame}=settleMinute(tape,depth,rule,limits,minuteNames(repo),last,checkpoint.events,end,equity,Math.round(indexClose*100));
  if(!auditMinuteMatches(day))throw Error('实时逐笔匹配失败');
  return {day,frame,end,note:date+' 分钟模拟已结算',live:false};
}
