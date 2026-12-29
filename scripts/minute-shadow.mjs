// Accept a current, licensed, end-stamped local snapshot. No past clock or live broker override.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {readTape,sha} from '../apps/server/dist/strategies/minute-tape.js';
import {advanceShadow} from '../apps/server/dist/strategies/minute-shadow.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const [planFile,snapshotFile]=process.argv.slice(2);
if(!planFile||!snapshotFile)throw Error('用法 node scripts/minute-shadow.mjs 研究计划.json 当前分钟索引.json');
const {rule,execution}=JSON.parse(readFileSync(planFile,'utf8'));
const dir=join(root,'runtime','intraday-live');
const {row,books,minute}=JSON.parse(readFileSync(snapshotFile,'utf8'));
const tape=await readTape(dir,row);
const db=new DatabaseSync(join(root,'runtime','marketdata','daily.sqlite'),{readOnly:true});
const dates=db.prepare('SELECT date FROM calendar ORDER BY date').all().map(x=>x.date);
db.close();
const depth=new Map();
for(const tick of books){
  const time=new Date(Date.parse(tick.quote_time)+8*3600000);
  const at=time.getUTCHours()*60+time.getUTCMinutes(),key=tick.code+'@'+at;
  if(time.toISOString().slice(0,10)!==row.date||at>minute||depth.has(key))throw Error('盘口重复或时点不符');
  depth.set(key,tick);
}
const id=sha(JSON.stringify([rule,execution]));
const result=advanceShadow(join(dir,'shadow',id),tape,minute,depth,dates,rule,execution,new Date());
console.log(JSON.stringify({research:true,repeated:result.repeated,key:result.checkpoint.key,events:result.events}));
