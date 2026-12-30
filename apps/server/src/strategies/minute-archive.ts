import {gapNotice,replayGap} from './fund-continuity.js';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync,gzipSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
import {minuteExecution} from '../api/intraday.js';
import {creationPolicy} from '../bots/creation-policy.js';
import type {FundStrategy} from './catalog.js';
import {strategyKey,riskStudy,type Phase} from './creation-audit.js';
import type {TrialSummary} from './creation-history.js';
import {auditOpeningBalances,type FundDay} from './fund.js';
import {paperPath} from './liquidity-dice.js';
import {settleMinute,auditMinuteMatches} from './minute-ledger.js';
import {runMinuteStudy,verifyStudy} from './minute-replay.js';
import {minuteCoverage,minuteRoot,sha,csi300} from './minute-tape.js';
import type {SelectionFrame} from './selection-history.js';

type FileData={binding:string;spec:FundStrategy;dates:string[];summary:Omit<TrialSummary,'receipt'>;
  replay:TrialSummary;history:FundDay[];selections:SelectionFrame[]};
export type MinuteArchive={kind:'morning-archive-v1';asOf:string;fingerprint:string;
  paths:number;p05:number;median:number;p95:number;draws:number;assumed:number;buys:number;signals:number};
const hash=(v:unknown)=>sha(JSON.stringify(v));
export function minuteNames(repo:string){
  const map=new Map<string,{start_date:string;name:string}[]>();
  const db=new DatabaseSync(join(repo,'runtime','marketdata','daily.sqlite'),{readOnly:true});
  try{
    for(const row of db.prepare('SELECT code,start_date,name FROM names ORDER BY start_date DESC').iterate()){
      const code=String(row.code);
      if(!map.has(code))map.set(code,[]);
      map.get(code)!.push({start_date:String(row.start_date),name:String(row.name)});
    }
  }finally{db.close();}
  return (code:string,date:string)=>map.get(code)?.find(n=>n.start_date<=date)?.name??code;
}

function describe(t:TrialSummary,asOf:string):MinuteArchive{
  const m=t.minute!,s=m.simulation!;
  const values=s.nav.slice().sort((a,b)=>a-b),n=values.length;
  return {kind:'morning-archive-v1',asOf,fingerprint:hash([m.rule,m.execution,m.records]),
    paths:n,p05:values[Math.floor(n*.05)]!,median:(values[Math.floor((n-1)/2)]!+values[Math.floor(n/2)]!)/2,
    p95:values[Math.ceil(n*.95)-1]!,draws:s.draws,assumed:m.records.reduce((a,r)=>a+r.events.filter(e=>e.draw?.model==='unknown-80-v1').length,0),
    buys:s.buys[0]!,signals:m.signals};
}

function check(data:FileData,asOf:string){
  const {dates,summary:t,replay,binding,spec,history,selections}=data;
  verifyStudy(replay,dates,binding);
  const m=replay.minute!,s=m.simulation,rule=spec.intraday;
  if(!rule||rule.version!=='morning-v1'||!isDeepStrictEqual(m.rule,rule)||!isDeepStrictEqual(m.execution,minuteExecution(spec.execution,rule))||
    !s||s.seed!==paperPath.seed||s.paths!==(t.phase==='delivery'?256:1)||s.nav.length!==s.paths||s.gapCounts.some(Boolean)||
    s.allowEstimates||m.proxies||s.gaps||!s.draws||s.book!==s.draws||!s.buys[0]||s.buys[0]>=t.trades||
    !isDeepStrictEqual(describe(replay,asOf),t.minuteArchive)||!t.allowed||t.years!==3||!['delivery','candidate'].includes(t.phase??'')||
    t.id!==replay.id||t.through>asOf||t.through!==dates.at(-1)||t.from!==dates[0]||t.days!==dates.length||t.expected!==t.days||
    t.equity!==replay.equity||t.trades!==replay.trades||t.drawdown!==replay.drawdown||!isDeepStrictEqual(t.daily,replay.daily)||
    history.length!==t.days||selections.length!==t.days)throw Error('分钟回放存在估算、缺失或账户证据不一致');
  const prior:FundDay[]=[];
  for(const [i,d] of history.entries()){
    const r=m.records[i]!,p=d.minuteMatch,f=selections[i]!;
    if(!p||r.date!==d.date||d.date!==f.date||r.estimated||p.market!==r.sha||p.model!==r.factorSha||p.index!==r.benchmarkSha||
       !isDeepStrictEqual(r.events,p.events)||d.equity!==r.equity||d.cash!==r.cash||r.holdings!==d.positions.length||
       !auditMinuteMatches(d)||!auditOpeningBalances(d,prior).complete||
       hash(JSON.parse(gunzipSync(Buffer.from(f.data,'base64')).toString()))!==d.snapshot)
      throw Error('分钟账本、选股或资金核验失败 '+d.date);
    prior.push(d);
  }
}
// Only a new run from the server's own inventory can produce this receipt.
// The latest publication date is separate from the fully evidenced historical cutoff.
export async function runMinuteArchive(input:{repo:string;root:string;binding:string;spec:FundStrategy;calendar:readonly string[];
  asOf:string;years:number;phase:Phase;signal:AbortSignal;progress?:(n:number,total:number)=>void}):Promise<TrialSummary>{
  const {repo,root,binding,spec,calendar,asOf,years,phase,signal,progress}=input;
  const rule=spec.intraday,policy=creationPolicy().digest;
  if(rule?.version!=='morning-v1'||rule.benchmark!=='csi300'||years!==3||phase==='research')throw Error('仅支持独立三年早盘核账');
  const dir=minuteRoot(repo),range=minuteCoverage(dir,calendar,asOf,years,false,'csi300');
  if(!range.ready)throw Error('缺少完整分钟数据 '+range.firstGap);
  const dates=calendar.filter(d=>d>=range.from&&d<=range.through),nameOf=minuteNames(repo);
  const closes=csi300(dir);
  const execution=minuteExecution(spec.execution,rule);
  const history:FundDay[]=[],selections:SelectionFrame[]=[];
  const [replay]=await runMinuteStudy({dir,binding,years,signal,...(progress?{progress}:{}),dates,requireBooks:true,paths:phase==='delivery'?256:1,
    plans:[{rule,execution,label:'早盘独立核验'}],capture(t,books,r,end){
      const {day,frame}=settleMinute(t,books,rule,execution,nameOf,history.at(-1),r.events,end,r.equity,closes.get(t.date)!.close);
      history.push(day);selections.push(frame);
    }});
  if(!replay)throw Error('未形成独立分钟回放');
  const base:Omit<TrialSummary,'receipt'>&{receipt?:string}={...replay};
  delete base.minute;delete base.receipt;
  const summary={...base,phase,policy,minuteArchive:describe(replay,asOf),stress:riskStudy(history),
    reason:'已逐分钟核验，正式创建后自动开始模拟。历史截至 '+range.through+'。'+gapNotice(replayGap(calendar,range.through,asOf))};
  const data={binding,spec,dates,summary,replay,history,selections};
  check(data,asOf);
  signal.throwIfAborted();
  const bytes=gzipSync(JSON.stringify(data),{level:2}),result={...summary,receipt:sha(bytes)};
  const folder=join(root,result.id);
  mkdirSync(root,{recursive:true,mode:0o700});
  mkdirSync(folder,{mode:0o700});
  try{
    writeFileSync(join(folder,'morning.json.gz'),bytes,{mode:0o600,flag:'wx'});
    writeFileSync(join(folder,'summary.json'),JSON.stringify(result),{mode:0o600,flag:'wx'});
    return result;
  }catch(e){rmSync(folder,{recursive:true,force:true});throw e;}
}

export function readMinuteArchive(root:string,binding:string,t:TrialSummary,asOf:string,phase?:Phase){
  const {receipt,...summary}=t;
  if(!phase||t.phase!==phase||phase==='research'||t.minuteArchive?.asOf!==asOf||t.policy!==creationPolicy().digest||
    !/^[a-f0-9-]{36}$/.test(t.id))throw Error('分钟定稿用途、规范或日期不符');
  const folder=join(root,t.id),bytes=readFileSync(join(folder,'morning.json.gz'));
  if(sha(bytes)!==receipt||!isDeepStrictEqual(JSON.parse(readFileSync(join(folder,'summary.json'),'utf8')),t))
    throw Error('分钟回执已变更');
  const data:FileData=JSON.parse(gunzipSync(bytes).toString());
  if(data.binding!==binding||!isDeepStrictEqual(data.summary,summary))throw Error('分钟回执不属于本次定稿');
  check(data,asOf);
  return {historicalClose:data.history,selections:data.selections,rules:strategyKey(data.spec)};
}
