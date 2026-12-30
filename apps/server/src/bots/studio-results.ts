import {SelectionHistory} from '../strategies/selection-history.js';
import {gunzipSync} from 'node:zlib';
import type {WaveDay} from '../api/protocol.js';
import type {TrialSummary,verifiedCreation} from '../strategies/creation-history.js';
import {strategyWorkbenchBoard} from '../strategies/workbench-board.js';
import {fundStudySchema,type FundStudy} from './fund-study.js';
import type {FundPackage} from './fund-package.js';

export type Carry=ReturnType<typeof verifiedCreation>;
export type Ready={requestId:string;package:FundPackage};
export type Goals={years:number;ratio:number;returnPct:number|null;drawdown:number;ranking:'balanced'|'return'|'drawdown';specified:boolean;blocked:string};
export type Version={market?:ReturnType<typeof import('./creation-research.js').segmentEvidence>;key:string;round:number;label:string;value:Ready;trial:TrialSummary;group:number;
  total:number;annual:number;dd:number;score:number;gaps:string[];base?:string;gain?:number;overall?:number;reference:number;target:number|null};

export function metrics(t:TrialSummary){
  if(!t.allowed||t.days!==t.expected||t.days<2||t.equity==null||t.drawdown==null||!Number.isFinite(t.equity+t.drawdown))
    throw Error(t.reason||'逐日账本或风险指标不完整');
  const span=(Date.parse(t.through)-Date.parse(t.from))/86400000;
  if(!(span>0))throw Error('模拟日期无效');
  return {total:(t.equity-1e6)/1e4,annual:100*((t.equity/1e6)**(365.25/span)-1),dd:t.drawdown*100};
}
export function grade(t:TrialSummary,goals:Goals,reference:number,market?:Version['market']){
  const {total,annual,dd}=metrics(t);
  const target=goals.returnPct??(reference>0?goals.ratio*reference/100:null);
  const gaps:string[]=[];
  if(target===null)gaps.push('参考收益非正，请设置绝对收益目标');
  else if(total<target)gaps.push('累计收益距目标还差 '+(target-total).toFixed(2)+' 个百分点');
  if(dd>goals.drawdown)gaps.push('最大回撤超出 '+(dd-goals.drawdown).toFixed(2)+' 个百分点');
  const risk=t.stress;
  if(risk&&!t.trades)gaps.push('没有成交，尚未验证买卖闭环');
  // Keep explicit single-objective rankings intact. In balanced searches,
  // penalise a losing third and returns that disappear with one winner.
  const weakLoss=market?.down&&!market.missing?Math.max(0,-(market.weakPct??0))/market.down:0;
  const penalty=risk?.segments.length===3?
    .2*Math.max(0,-Math.min(...risk.segments))+.1*Math.max(0,-risk.withoutBestPct)+
    .1*risk.extraCostPct+.2*weakLoss:0;
  const score=goals.ranking==='drawdown'?-dd:goals.ranking==='return'?total:annual*.8-dd*.2-penalty;
  return {total,annual,dd,score,gaps,reference,target};
}
export const order=(a:Version,b:Version)=>Number(!!a.gaps.length)-Number(!!b.gaps.length)||b.score-a.score||a.dd-b.dd;
export const smallGain=(v:Version)=>v.trial.years===3&&v.gain!==undefined&&v.gain<5;
export function inspectBoard(c:Carry,pkg:FundPackage){
  const days=c.historicalClose,frames=c.selections;
  const last=days.at(-1)!,layout=pkg.cards?.layout;
  if(!frames||frames.length!==days.length||!layout?.length||frames.some((f,i)=>f.date!==days[i]?.date))
    throw Error('选股面板布局或逐日选股档案不完整');
  const exits=new Map<string,typeof last.trades[number]>();
  for(const d of days){
    if(d.equity===null||!Number.isFinite(d.equity)||d.cash<-.01||d.positions.some(p=>p.shares<=0||p.close<=0))
      throw Error(d.date+' 账本缺少有效资产或持仓');
    for(const t of d.trades)if(t.shares>0&&t.price!==null){
      if(t.side==='买入'||d.positions.some(p=>p.code===t.code))exits.delete(t.code);
      else exits.set(t.code,t);
    }
  }
  const read=(i:number)=>JSON.parse(gunzipSync(Buffer.from(frames[i]!.data,'base64')).toString()) as WaveDay;
  const current=read(-1+days.length),previous=read(days.length-2);
  if(current.date!==last.date||current.coverage.status!=='complete')throw Error('末日选股数据不完整，请检查行情或补测。');
  const account={date:last.date,pending:last.pending,positions:last.positions,trades:last.trades,exits:[...exits.values()]};
  const dates=frames.slice(-40).map(f=>f.date).reverse();
  const history=new SelectionHistory(frames);
  return layout.map(card=>{
    const board=strategyWorkbenchBoard(current,previous,account,dates,card.id,'',1,{archived:true,annual:!!pkg.strategy.turnaround,history});
    return {...card,count:board.total,examples:board.stocks.slice(0,3).map(x=>x.name)};
  });
}

// Only aggregate figures and executions from verified replays may enter a public study.
export function makeStudy(primary:Version,others:Version[],load:(v:Version)=>Carry,closes:Map<string,number>){
  const dates=load(primary).historicalClose.map(d=>d.date);
  const first=closes.get(dates[0]!);
  const benchmark=dates.map(date=>first&&closes.get(date)?Math.round(1e6*closes.get(date)!/first):0);
  const s:FundStudy={format:1,primary:primary.key,dates,benchmarkCode:'H00985',benchmark,symbols:[],trials:[],checks:[],qualified:[],grids:[]};
  const index=new Map<string,number>(),ix=new Map(dates.map((x,i)=>[x,i]));
  const symbol=(code:string,name:string)=>{
    if(!index.has(code)){index.set(code,s.symbols.length);s.symbols.push([code,name||code]);}
    return index.get(code)!;
  };
  for(const v of [primary,...others.filter(v=>v.key!==primary.key).reverse()]){
    if(v.group!==primary.group||s.trials.length===32)continue;
    const days=load(v).historicalClose;
    if(days.length!==dates.length||days.some((d,i)=>d.date!==dates[i]))continue;
    const fills:FundStudy['trials'][number]['fills']=[],profit=new Map<number,number>();
    const nav=days.map(d=>Math.round(d.equity!));
    let fees=0;
    for(const [i,d] of days.entries())for(const t of d.trades){
      if(!t.shares||t.price===null)continue;
      const j=symbol(t.code,t.name),qty=t.side==='买入'?t.shares:-t.shares;
      const signal=ix.get(t.signal)??-1;
      fills.push([i,j,(t.reason||t.side).slice(0,100),qty,t.price,t.cost,signal<i?signal:-1]);
      fees+=t.cost;
      const gross=t.matching?.gross??t.shares*t.price;
      profit.set(j,(profit.get(j)??0)+(qty<0?gross:-gross)-t.cost);
    }
    for(const p of days.at(-1)!.positions){
      const j=symbol(p.code,p.name);
      profit.set(j,(profit.get(j)??0)+p.shares*p.close);
    }
    const adjustment=days.at(-1)!.equity!-1e6-[...profit.values()].reduce((a,b)=>a+b,0);
    if(Math.abs(adjustment)>.005)profit.set(symbol('CASH','分配、应收与结算差额'),adjustment);
    const pnl:[number,number][]=[...profit].map(([j,n])=>[j,Math.round(n*100)/100]);
    const trial={id:v.key,nav,fills,pnl,locked:null};
    s.trials.push(trial);
    const checks:FundStudy['checks']=[[v.key,v.label.slice(0,100),v.total/100,v.annual/100,v.dd/100]];
    const stress=(name:string,values:number[])=>{
      let peak=1e6,dd=0;
      for(const n of values){peak=Math.max(peak,n);dd=Math.max(dd,1-n/peak);}
      const ratio=Math.max(0,values.at(-1)!/1e6);
      checks.push([v.key,name,ratio-1,ratio**(365.25*86400000/(Date.parse(dates.at(-1)!)-Date.parse(dates[0]!)))-1,dd]);
    };
    if(fees){
      let extra=0;
      stress('费用翻倍敏感性 · 固定成交',days.map(d=>{extra+=d.trades.reduce((a,t)=>a+t.cost,0);return d.equity!-extra;}));
    }
    const top=[...profit].filter(([j,n])=>n>0&&s.symbols[j]?.[0]!=='CASH').sort((a,b)=>b[1]-a[1])[0];
    if(top){
      const code=s.symbols[top[0]]![0];
      let cash=0;
      stress('剔除 '+code+' 贡献 · 不再投资',days.map(d=>{
        for(const t of d.trades)if(t.code===code&&t.shares&&t.price)
          cash+=(t.side==='买入'?-1:1)*(t.matching?.gross??t.shares*t.price)-t.cost;
        return d.equity!-cash-d.positions.filter(p=>p.code===code).reduce((a,p)=>a+p.shares*p.close,0);
      }));
    }
    s.checks.push(...checks);
    if(Buffer.byteLength(JSON.stringify(s))>810000&&s.trials.length>1){
      s.trials.pop();s.checks.splice(-checks.length);break;
    }
  }
  return fundStudySchema.parse(s);
}
