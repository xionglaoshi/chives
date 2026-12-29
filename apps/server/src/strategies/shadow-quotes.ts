import {join} from 'node:path';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {callGateway,type GatewayOptions} from '../dashboard/gateway.js';
import {OpeningQuoteObservations,verifiedBook,type Tick} from './fund-execution.js';
import {clock,type MinuteEvent} from './minute-engine.js';
import {sha} from './minute-tape.js';

// Quotes arrive after the minute decision. The following clock tick alone can
// consume them. Never probe for a better book after the actual outcome is known.
export function neededQuotes(events:readonly MinuteEvent[],at:number){
  const selling=new Set<string>(),buys=new Set<string>();
  for(const e of events){
    if(e.time>at)continue;
    if(e.action==='exit')selling.add(e.code);
    if(e.action==='sell'&&e.reason==='完成退出')selling.delete(e.code);
    if(e.time===at&&e.action==='signal')buys.add(e.code);
  }
  return at===690||at>=896?[]:[...new Set([...buys,...selling])].sort();
}
type Capture={date:string;minute:number;received:string;quotes:Tick[]};
function check(c:Capture,date:string,minute:number,codes:readonly string[]){
  const start=Date.parse(date+'T'+clock(minute)+':00+08:00'),received=Date.parse(c.received);
  if(c.date!==date||c.minute!==minute||!(received>=start&&received<start+60000))throw Error('采集窗口不符');
  return new OpeningQuoteObservations().select(c.quotes).filter(q=>{
    const time=Date.parse(q.quote_time);
    return codes.includes(q.code)&&time>start&&time<=received&&verifiedBook(q);
  });
}
export async function captureNext(directory:string,date:string,minute:number,codes:string[],gateway:GatewayOptions,
                                  now=()=>new Date()){
  const file=join(directory,date+'-'+minute+'.json');
  if(!codes.length||existsSync(file))return 0;
  const start=Date.parse(date+'T'+clock(minute)+':00+08:00');
  if(!(+now()>=start&&+now()<start+60000))throw Error('不能追补过往盘口');
  const response=await callGateway<{quotes:Tick[]}>(gateway,'market_quote',{codes});
  if(response.stale)throw Error('过期盘口');
  const c={date,minute,received:now().toISOString(),quotes:response.data.quotes};
  c.quotes=check(c,date,minute,codes);
  writeFileSync(file,JSON.stringify({capture:c,digest:sha(JSON.stringify(c))}),{flag:'wx',mode:0o600,flush:true});
  return c.quotes.length;
}
export function archivedQuotes(directory:string,date:string,at:number){
  const depth=new Map<string,Tick>();
  for(let m=570;m<at;m++){
    const file=join(directory,date+'-'+m+'.json');
    if(!existsSync(file))continue;
    const {capture,digest}=JSON.parse(readFileSync(file,'utf8')) as {capture:Capture;digest:string};
    if(sha(JSON.stringify(capture))!==digest)throw Error('盘口存档指纹变化');
    for(const tick of check(capture,date,m,capture.quotes.map(x=>x.code)))depth.set(tick.code+'@'+(m+1),tick);
  }
  return depth;
}
