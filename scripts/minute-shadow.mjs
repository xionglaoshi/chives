// Accept a current, licensed, end-stamped local snapshot. No past clock or live broker override.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {checkFactors} from '../apps/server/dist/strategies/morning-factors.js';
import {cashCalendar,readTape,sha} from '../apps/server/dist/strategies/minute-tape.js';
import {neededQuotes,captureNext,archivedQuotes} from '../apps/server/dist/strategies/shadow-quotes.js';
import {DEFAULT_GATEWAY_URL} from '../apps/server/dist/config.js';
import {advanceShadow} from '../apps/server/dist/strategies/minute-shadow.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const [planFile,snapshotFile]=process.argv.slice(2);
if(!planFile||!snapshotFile)throw Error('用法 node scripts/minute-shadow.mjs 研究计划.json 当前分钟索引.json');
const {rule,execution}=JSON.parse(readFileSync(planFile,'utf8'));
const dir=join(root,'runtime','intraday-live');
const {row,books,minute,morning}=JSON.parse(readFileSync(snapshotFile,'utf8'));
const tape=await readTape(dir,row);
const db=new DatabaseSync(join(root,'runtime','marketdata','daily.sqlite'),{readOnly:true});
const dates=db.prepare('SELECT date FROM calendar ORDER BY date').all().map(x=>x.date);
db.close();
const actions=cashCalendar(dir,dates).get(row.date);
if(actions)tape.cashActions=actions;
if(rule.version==='morning-v1')tape.morning=checkFactors(morning,tape,dates,minute);
const id=sha(JSON.stringify([rule,execution]));
const shadow=join(dir,'shadow',id);
const gateway=process.argv[4]==='--gateway';
if(gateway&&books?.length)throw Error('数据站与外部盘口不能混用');
const depth=gateway?archivedQuotes(shadow,row.date,minute):new Map();
for(const tick of books??[]){
  const time=new Date(Date.parse(tick.quote_time)+8*3600000);
  const at=Math.ceil((+time-Date.parse(row.date+"T00:00:00Z"))/60000),key=tick.code+'@'+at;
  if(time.toISOString().slice(0,10)!==row.date||at>minute||depth.has(key))throw Error('盘口重复或时点不符');
  depth.set(key,tick);
}
const result=advanceShadow(shadow,tape,minute,depth,dates,rule,execution,new Date());
let observed=0;
if(gateway&&!result.repeated){
  const codes=neededQuotes(result.checkpoint.events,minute);
  observed=await captureNext(shadow,row.date,minute,codes,{baseUrl:process.env.CHIVES_GATEWAY_URL||DEFAULT_GATEWAY_URL,timeoutMs:5500});
}
console.log(JSON.stringify({research:true,observed,repeated:result.repeated,key:result.checkpoint.key,events:result.events}));
