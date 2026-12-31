import { sessionCode } from './security-transition.js';
import {readdirSync,readFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import type {ExecutionPolicy} from '../api/execution.js';
import type {WaveStock} from '../api/protocol.js';
import type {FundDay,Position} from './fund.js';

const cents=(n:number)=>Math.round(n*100);
const cap=(base:number,pct:number)=>Math.floor(base*Math.round(pct*100)/10000);
type Reserve={code:string;budget:number;sector?:string|undefined};
export type Controls={rotation?:true;policy:ExecutionPolicy;blocked:string[];usedToday?:number;buysToday?:number};
export function controls(policy:ExecutionPolicy|undefined,calendar:readonly string[],target:string|undefined,days:readonly FundDay[]):Controls|undefined{
  if(!policy)return;
  const blocked=new Set<string>();
  const longest=Math.max(policy.cooldownSessions??0,policy.lossCooldownSessions??0);
  if(longest){
    const end=target?calendar.indexOf(target):-1;
    if(end<0)blocked.add('*');
    else for(const day of days.slice(-longest)){
      const age=end-calendar.indexOf(day.date);
      if(age<1||age>longest)continue;
      for(const t of day.trades)if(t.side==='卖出'&&t.shares>0&&
        (age<=(policy.cooldownSessions??0)||((t.realizedPnl??0)<0&&age<=(policy.lossCooldownSessions??0))))blocked.add(sessionCode(t.code,target!));
    }
  }
  if(policy.buyWeekdays&&(!target||!policy.buyWeekdays.includes(new Date(target+'T00:00:00Z').getUTCDay())))blocked.add('*');
  return {policy,blocked:[...blocked]};
}
function board(code:string){
  return code.endsWith('.BJ')?'北交所':/^68/.test(code)?'科创板':/^30/.test(code)?'创业板':'主板';
}
export function universeIssue(p:ExecutionPolicy,code:string,sector?:string){
  if(p.allowCodes&&!p.allowCodes.includes(code)||p.excludeCodes?.includes(code))return '不在允许的股票池';
  if(p.allowBoards&&!p.allowBoards.includes(board(code)))return '不在允许的板块';
  if((p.allowSectors||p.excludeSectors||p.maxSectorPct)&&!sector)return '缺少行业归属';
  if(sector&&(p.allowSectors&&!p.allowSectors.includes(sector)||p.excludeSectors?.includes(sector)))return '行业限制';
}
export function signalIssue(p:ExecutionPolicy,stock:WaveStock,rank:number){
  const issue=universeIssue(p,stock.code,stock.evidence?.sector);
  if(issue)return issue;
  if(!stock.price||!Number.isFinite(stock.price)||stock.price<=0)return '信号价缺失';
  if(stock.price<(p.minPrice??0)||stock.price>(p.maxPrice??Infinity))return '信号价格越界';
  if(p.maxRank&&rank>p.maxRank)return '超出入选名次';
  if(p.minVolumeRatio!=null&&(stock.volumeRatio==null||!Number.isFinite(stock.volumeRatio)||stock.volumeRatio<p.minVolumeRatio))return '量比不足或缺失';
  if(p.maxChangePct!=null&&(stock.change==null||!Number.isFinite(stock.change)||stock.change*100>p.maxChangePct+1e-8))return '信号涨幅超限或缺失';
}
export function room(guard:Controls,cash:number,positions:Position[],reserved:Reserve[],code:string,sector?:string,increase=false){
  const p=guard.policy;
  const deny=(reason:string)=>({budget:0,reason});
  if(guard.blocked.includes('*'))return deny('不在买入交易日或缺少交易日历');
  if(guard.blocked.includes(code))return deny('卖出后冷却期');
  const held=positions.findIndex(x=>x.code===code);
  if(held>=0&&!increase||reserved.some(x=>x.code===code))return deny('已有持仓或买单');
  if(held<0&&positions.length+reserved.filter(x=>!positions.some(h=>h.code===x.code)).length>=p.maxPositions)return deny('持股数上限');
  if((guard.buysToday??0)+reserved.length>=(p.maxDailyBuys??Infinity))return deny('每日新买数量上限');
  const values=positions.map(x=>cents(x.shares*x.close));
  if(values.some(x=>!Number.isSafeInteger(x)||x<=0))return deny('持仓估值待核');
  const invested=values.reduce((a,b)=>a+b,0);
  const pending=reserved.reduce((a,b)=>a+cents(b.budget),0);
  const nav=cents(cash)+invested;
  if(!Number.isSafeInteger(nav)||nav<=0)return deny('净值待核');
  const single=cap(nav,p.maxSinglePct);
  if(values.some(x=>x>single))return deny('已有持仓被动超过单票上限');
  const limits:[number,string][]=[
    [cents(cash)-pending,'可用现金'],[single-(values[held]??0),'单票仓位上限'],
    [cap(nav,p.maxTotalPct)-invested-pending,'总仓位上限'],
  ];
  if(p.maxDailyBuyPct)limits.push([cap(nav,p.maxDailyBuyPct)-pending-cents(guard.usedToday??0),'每日买入金额上限']);
  if(p.maxSectorPct){
    if(!sector||positions.some(x=>!x.entry?.sector)||reserved.some(x=>!x.sector))return deny('缺少行业归属');
    const exposures=new Map<string,number>();
    positions.forEach((x,i)=>exposures.set(x.entry!.sector!,(exposures.get(x.entry!.sector!)??0)+values[i]!));
    for(const x of reserved)exposures.set(x.sector!,(exposures.get(x.sector!)??0)+cents(x.budget));
    const max=cap(nav,p.maxSectorPct);
    if([...exposures.values()].some(v=>v>max))return deny('已有持仓被动超过行业上限');
    limits.push([max-(exposures.get(sector)??0),'行业仓位上限']);
  }
  const [budget,reason]=limits.sort((a,b)=>a[0]-b[0])[0]!;
  return {budget:Math.max(0,budget)/100,reason};
}

// Limits also apply to the post-fill marked portfolio, including depth slippage and fees.
export function withinLimits(p:ExecutionPolicy,cash:number,positions:Position[]){
  const invested=positions.map(pos=>cents(pos.shares*pos.close));
  const total=invested.reduce((a,b)=>a+b,0),nav=cents(cash)+total;
  if(invested.some(n=>!Number.isSafeInteger(n)||n<=0)||!Number.isSafeInteger(nav)||nav<=0||positions.length>p.maxPositions||total>cap(nav,p.maxTotalPct)||
     invested.some(v=>v>cap(nav,p.maxSinglePct)))return false;
  if(p.maxSectorPct){
    const groups=new Map<string,number>();
    for(const [i,pos] of positions.entries()){
      const key=pos.entry?.sector;
      if(!key)return false;
      const added=(groups.get(key)??0)+invested[i]!;
      if(added>cap(nav,p.maxSectorPct))return false;
      groups.set(key,added);
    }
  }
  return true;
}
export function policyExit(policy:ExecutionPolicy|undefined,pos:Position,age:number,priced:boolean){
  if(!policy)return;
  if(policy.maxHoldingSessions&&age>=policy.maxHoldingSessions)return '达到持仓期限上限';
  if(!priced||!(pos.cost>0&&pos.shares>0&&pos.close>0))return;
  const ratio=pos.close*pos.shares/pos.cost;
  if(policy.stopLossPct&&ratio<=1-policy.stopLossPct/100+1e-10)return '触发收盘止损';
  if(policy.takeProfitPct&&ratio>=1+policy.takeProfitPct/100-1e-10)return '触发收盘止盈';
  if(policy.trailingStopPct){
    pos.peakReturn=Math.max(pos.peakReturn??1,ratio);
    if(ratio<=pos.peakReturn*(1-policy.trailingStopPct/100)+1e-10)return '触发收盘高点回撤退出';
  }
}

// The same dated Shenwan snapshot used by fund_industry.py. Don't let today's
// classification leak into a prior signal, or mutate a board shared by other bots.
export function withIndustries<T extends {date:string;stocks:WaveStock[]}>(root:string,board:T,
  policy:ExecutionPolicy|undefined,at:Date):T{
  if(!root||!(policy?.maxSectorPct||policy?.allowSectors||policy?.excludeSectors))return board;
  const home=basename(dirname(root))==='releases'?dirname(dirname(root)):root;
  const dir=join(home,'public-data','mechanical-cache','fundamentals','industry');
  const end=Math.min(+at,Date.parse(board.date+'T23:59:59+08:00'));
  try{
    for(const file of readdirSync(dir).filter(f=>/^sw2021-.*\.json$/.test(f)).sort().reverse()){
      if(file.slice(7,17)>board.date)continue;
      const data=JSON.parse(readFileSync(join(dir,file),'utf8'));
      const stamp=Date.parse(data.observedAt);
      if(data.version!==1||data.taxonomy!=='SW2021'||!data.sha256||!Array.isArray(data.history)||
        !Number.isFinite(stamp)||stamp>end||end-stamp>7*86400000)continue;
      const latest=new Map<string,{version:string;industry:string}>();
      for(const row of data.history){
        if(row.effectiveDate>board.date||!(Date.parse(row.updatedAt)<=end)||!/^\d{6}$/.test(row.industry))continue;
        const old=latest.get(row.symbol);
        const version=row.effectiveDate+'/'+row.updatedAt;
        if(!old||version>old.version)latest.set(row.symbol,{version,industry:row.industry});
        else if(version===old.version&&old.industry!==row.industry)old.industry='';
      }
      return {...board,stocks:board.stocks.map(stock=>{
        if(stock.evidence?.sector)return stock;
        const sector=latest.get(stock.code.slice(0,6))?.industry.slice(0,2);
        return !sector?stock:{...stock,evidence:{...stock.evidence,sector,industryKnownAt:data.observedAt,industryRevision:data.sha256}};
      })};
    }
  }catch{/* A missing classification causes a rejected buy, never an inferred sector. */}
  return board;
}
