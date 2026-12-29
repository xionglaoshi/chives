import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {minuteExecution,type MorningRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import type {FundDay} from './fund.js';
import type {Tick} from './fund-execution.js';
import {verifiedBook} from './fund-execution.js';
import {initialAccount,type MinuteAccount} from './minute-engine.js';
import {cashCalendar,readTape,sha,type TapeRow} from './minute-tape.js';
import {checkFactors} from './morning-factors.js';
import {advanceShadow} from './minute-shadow.js';
import {minuteNames} from './minute-archive.js';
import {auditMinuteMatches,settleMinute} from './minute-ledger.js';

type LiveInput={row:TapeRow;minute:number;morning:unknown;books:Tick[];indexClose?:number};
type Observation={version:string;day:FundDay;end:MinuteAccount;clock:string};
const hash=(x:unknown)=>sha(JSON.stringify(x));
function previous(file:string,version:string,date:string):Observation|undefined{
  if(!existsSync(file))return;
  const {body,digest}=JSON.parse(readFileSync(file,'utf8')) as {body:Observation;digest:string};
  if(hash(body)!==digest||body.version!==version||body.day.date!==date||body.end.last!==date||
    body.end.cash!==body.day.cash||!auditMinuteMatches(body.day))throw Error('上一交易日影子核验记录不符');
  return body;
}
export function overnightPair(a:FundDay,b:FundDay){
  const held=a.positions[0];
  if(!held||a.positions.length!==1||held.bought!==a.date||a.date>=b.date||b.previous!==hash(a)||
    a.trades.some(t=>t.evidenceGap)||b.trades.some(t=>t.evidenceGap)||!auditMinuteMatches(a)||!auditMinuteMatches(b))return false;
  const fills=(d:FundDay,side:string)=>d.trades.filter(t=>t.side===side&&t.code===held.code&&t.shares>0&&
    t.draw?.model==='depth-imbalance-v1'&&t.draw.filled).reduce((n,t)=>n+t.shares,0);
  return fills(a,'买入')===held.shares&&fills(b,'卖出')===held.shares&&!b.positions.some(x=>x.code===held.code);
}

// This path has no date, clock, external ledger or success flag supplied by an API.
// All verification trades remain in a separate account. Trading starts at the next open.
export async function observeMinute(input:{repo:string;directory:string;accountId:string;calendar:readonly string[];
  rule:MorningRule;limits:ExecutionPolicy;pending:boolean;last:FundDay;opening?:MinuteAccount;accepted?:string}){
  const {repo,directory,accountId,calendar,rule,pending,last}=input;
  const root=join(repo,'runtime','intraday-live'),file=join(root,'index.json');
  if(!existsSync(file))return;
  const stamp=new Date(Date.now()+28800000).toISOString(),date=stamp.slice(0,10);
  const at=Number(stamp.slice(11,13))*60+Number(stamp.slice(14,16)),i=calendar.indexOf(date);
  if(i<1||date<=last.date||date===input.accepted||!(at>=570&&at<=690||at>780&&at<=897||at===900))return;
  const {row,minute,morning,books,indexClose}=JSON.parse(readFileSync(file,'utf8')) as LiveInput;
  if(row.date!==date||minute!==at)return;
  const tape=await readTape(root,row);
  const limits=minuteExecution(input.limits,rule);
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
  const version=hash([accountId,rule,limits]),prior=calendar[i-1]!;
  const base=join(directory,'minute-clock',version,pending?'verification':'simulation'),dir=join(base,date);
  const yesterday=pending?previous(join(base,prior,'close.json'),version,prior):undefined;
  const basis=pending?yesterday?.day:last;
  if(!pending&&last.positions.length&&(!input.opening||last.date!==prior))throw Error('跨日持仓缺少上日核验，禁止自动补单');
  const opening=pending?yesterday?.end??initialAccount():input.opening??{cash:last.cash,last:last.date,positions:{}};
  const {checkpoint}=advanceShadow(dir,tape,at,depth,calendar,rule,limits,new Date(),opening);
  if(checkpoint.events.some(e=>e.gap))throw Error('实时盘口缺口，保持待核');
  if(at!==900)return;
  if(!indexClose||!Number.isFinite(indexClose)||indexClose<=0)throw Error('缺少沪深300真实收盘点位');
  const end=checkpoint.account;
  const equity=Math.round(100*(end.cash+Object.values(end.positions).reduce((s,p)=>s+p.shares*p.mark,0)))/100;
  const {day,frame}=settleMinute(tape,depth,rule,limits,minuteNames(repo),basis,checkpoint.events,end,equity,indexClose);
  if(!auditMinuteMatches(day))throw Error('实时逐笔匹配失败');
  const body={version,day,end,clock:checkpoint.key},digest=hash(body);
  const target=join(dir,'close.json');
  writeFileSync(target+'.tmp',JSON.stringify({body,digest}),{mode:0o600,flush:true});
  renameSync(target+'.tmp',target);
  if(!pending)return {day,frame,end};
  if(!yesterday||!overnightPair(yesterday.day,day)||last.positions.length||last.pending.length)return;
  return {acceptance:{buy:prior,sell:date,digest:hash([yesterday,body])}};
}
