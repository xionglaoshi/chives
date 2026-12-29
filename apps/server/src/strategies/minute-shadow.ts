import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {intradayRule,minuteExecution,type IntradayRule} from '../api/intraday.js';
import type {ExecutionPolicy} from '../api/execution.js';
import {minuteDay,initialAccount,type MinuteAccount,type MinuteEvent,type Depth} from './minute-engine.js';
import {sha,type Tape} from './minute-tape.js';
import {runMinuteStudy} from './minute-replay.js';

type Checkpoint={version:string;date:string;through:number;previous:MinuteAccount;account:MinuteAccount;
  prefix:string;events:MinuteEvent[];key:string};
function fingerprint(t:Tape,depth:Depth,limit:number){
  const h=createHash('sha256');
  if(t.cashActions)h.update(JSON.stringify(t.cashActions));
  h.update(t.benchmark??'main-equal');
  if(t.morning){
    const {schema,date,prior,model,stocks,frames}=t.morning;
    h.update(JSON.stringify([schema,date,prior,model,stocks,Object.entries(frames).filter(([m])=>Number(m)<=limit)]));
  }
  h.update(JSON.stringify(t.market.filter(([at])=>at<=limit)));
  for(const {off,count,mark,...reference} of t.stocks){
    h.update(JSON.stringify(reference));
    let n=count;
    while(n&&t.bytes.readUInt32LE(32*(off+n-1))>limit)n--;
    h.update(t.bytes.subarray(off*32,(off+n)*32));
    if(limit===900)h.update(String(mark));
  }
  for(const [key,tick] of [...depth].sort(([a],[b])=>a.localeCompare(b)))
    if(Number(key.split('@')[1])<=limit)h.update(JSON.stringify([key,tick]));
  return h.digest('hex');
}
const validMinute=(n:number)=>n>=570&&n<=690||n>780&&n<=897||n===900;
const follows=(n:number)=>n===690?781:n===897?900:n+1;

// A shadow never touches the fund ledger. Each immutable decision prefix is replayed from the
// previous close, not from yesterday plus repeated partial-day trades. Require a fresh book stream.
export function advanceShadow(dir:string,t:Tape,at:number,depth:Depth,calendar:readonly string[],
                              rule:IntradayRule,limits:ExecutionPolicy,now:Date,opening?:MinuteAccount){
  const stamp=new Date(+now+8*3600000).toISOString();
  if(depth.estimateGaps||depth.simulation)throw Error('实时影子账户不接受估算或指定模拟路径');
  for(const [key,tick] of depth){
    const m=Number(key.split('@')[1]),ms=Date.parse(tick.quote_time)-Date.parse(t.date+'T00:00:00+08:00');
    if(key!==tick.code+'@'+m||!Number.isInteger(m)||m>at||!(ms>(m-1)*60000&&ms<=m*60000))
      throw Error('盘口超出经营时钟');
  }
  if(t.date!==stamp.slice(0,10)||at!==Number(stamp.slice(11,13))*60+Number(stamp.slice(14,16))||
     !validMinute(at)||!calendar.includes(t.date)||t.estimated||!(t.benchmark==='csi300'&&at===570&&!t.market.length)&&!t.market.some(([m])=>m===at)||
     t.market.some(([m])=>m>at)||t.stocks.some(s=>at<900&&s.mark!=null||
       s.count>0&&t.bytes.readUInt32LE((s.off+s.count-1)*32)>at))throw Error('行情超出经营时钟、存在估算或缺少最新基准');
  const r=intradayRule.parse(rule),p=minuteExecution(limits,r);
  const version=sha(JSON.stringify([r,p,"depth-imbalance-v1"])),file=join(dir,'minute-shadow.json');
  const saved:Checkpoint|undefined=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):undefined;
  const same=saved?.date===t.date;
  const prefix=fingerprint(t,depth,at);
  if(saved){
    if(saved.version!==version)throw Error('研究版本改变，需另开隔离账户');
    if(same){
      if(saved.through>at||saved.prefix!==fingerprint(t,depth,saved.through))throw Error('已见行情或盘口发生变化，停止追补');
      if(saved.through===at)return {events:[],checkpoint:saved,repeated:true};
      if(follows(saved.through)!==at)throw Error('盘中时钟中断，禁止补成交');
    }else if(saved.through!==900||calendar[calendar.indexOf(t.date)-1]!==saved.date)
      throw Error('上一交易日未结算或交易日不连续');
  }
  if(!same&&at!==570)throw Error('须从开盘开始观察，不补历史委托');
  if(opening&&saved&&(!same||JSON.stringify(saved.previous)!==JSON.stringify(opening)))throw Error('日初资产与检查点不一致');
  const previous=same?saved.previous:saved?.account??opening??initialAccount();
  const {account,events}=minuteDay(t,r,p,previous,at,depth);
  const known=same?saved.events.length:0;
  if(same&&JSON.stringify(events.slice(0,known))!==JSON.stringify(saved.events))throw Error('已发事件前缀改变');
  const checkpoint={version,date:t.date,through:at,previous,account,prefix,events,key:sha(version+t.date+at+prefix)};
  mkdirSync(dir,{recursive:true,mode:0o700});
  const tmp=file+'.tmp';
  writeFileSync(tmp,JSON.stringify(checkpoint),{mode:0o600,flush:true});renameSync(tmp,file);
  return {events:events.slice(known),checkpoint,repeated:false};
}

// Weekly comparisons share one immutable tape per day, with independent simulated cash and positions.
export async function minuteReview(dir:string,dates:string[],before:IntradayRule,after:IntradayRule,
                                    execution:ExecutionPolicy,signal:AbortSignal,output?:string){
  const trials=await runMinuteStudy({dir,dates,years:3,signal,...(output?{output}:{}),binding:'weekly-research',requireBooks:before.version==='morning-v1'||after.version==='morning-v1',
    plans:[{rule:before,execution,label:'现行口径'},{rule:after,execution,label:'复盘提案'}]});
  const [base,change]=trials;
  const incomplete=trials.some(t=>t.minute!.proxies||!t.trades||t.minute!.simulation?.gaps||t.minute!.records.some(r=>r.audit.missing||r.audit.sparse||r.audit.price||r.audit.volume));
  const improved=!incomplete&&change!.equity!>base!.equity!&&change!.drawdown!<=base!.drawdown!;
  return {trials,improved,automatic:false,reason:incomplete?'证据不足':'仅供研究，未通过盘口及实时经营验收'};
}
