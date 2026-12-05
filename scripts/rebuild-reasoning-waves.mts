import {DatabaseSync} from 'node:sqlite';
import {writeFileSync,existsSync,readFileSync} from 'node:fs';
import {buildDay} from '../apps/server/src/strategies/surge.ts';
import {StrategyService} from '../apps/server/src/strategies/service.ts';
const daily=new DatabaseSync('public-data/mechanical-cache/marketdata/daily.sqlite',{readOnly:true});
const engine=new DatabaseSync('runtime/surge/surge.sqlite',{readOnly:true});
const api=new StrategyService({baseUrl:'http://127.0.0.1:8869'});
const [start,end]=process.argv.slice(2);
if(!start||!end||start>end)throw Error('请指定起止交易日');
let previous;
for(const {date} of daily.prepare('select date from calendar where date between ? and ? order by date').all(start,end)){
 const day=String(date),result=await api.pools('zhushenglang',day),data=result.body as Parameters<typeof buildDay>[0];
 if(result.status!==200||data.date!==day||!['历史','已计算'].includes(data.status))throw Error(day+' 未通过');
 const board=buildDay(data,engine,daily,new Date());
 for(const s of board.stocks.filter(s=>board.picks.includes(s.code))){
  const old=previous?.stocks.find(x=>x.code===s.code&&x.round===s.round&&previous.picks.includes(x.code));
  s.since=old?.since??day;s.streak=(old?.streak??0)+1;
 }
 const file='public-data/mechanical-cache/surge-picks/'+day+'.json';
 if(!existsSync(file))writeFileSync(file,JSON.stringify(board),{flag:'wx'});
 const saved=JSON.parse(readFileSync(file,'utf8'));
 if(saved.date!==day||JSON.stringify(saved.picks)!==JSON.stringify(board.picks))throw Error(day+' 精选不一致');
 console.log(day,board.coverage.valid,board.coverage.expected,board.picks.length);
 previous=board;
}
daily.close();engine.close();
