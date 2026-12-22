import { createHash } from 'node:crypto';
import type { WaveDay } from '../api/protocol.js';
import type { MarketCompass } from '../dashboard/compass.js';
import type { SignalDraft, SignalHub } from './signals.js';

const checksum=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

export function dataObservation(source:string,subject:string,ready:boolean,at:Date,label:string):SignalDraft {
  return {kind:ready?'data.ready':'data.missing',source,subject,
    key:at.toISOString().slice(0,15)+label,occurredAt:at.toISOString(),
    expiresAt:new Date(+at+30*60_000).toISOString(),payload:{label}};
}

export function recordStrategyObservation(hub:SignalHub,strategy:string,day:string,board:WaveDay|undefined,at:Date,opening?:string) {
  const subject=strategy+'/'+day+(opening?'/'+opening:'');
  const source='strategy-engine',occurredAt=at.toISOString(),expiresAt=new Date(+at+36*60*60_000).toISOString();
  const scope={source,subject,newest:true,limit:1};
  const lastBoard=hub.read({...scope,kinds:['strategy.board']})[0];
  const lastState=hub.read({...scope,kinds:['data.ready','data.missing']})[0];
  const complete=!!board&&board.coverage.status==='complete'&&board.coverage.expected>0
    &&board.coverage.valid/board.coverage.expected>=0.95;
  const kind=complete?'data.ready':'data.missing';
  const signals:SignalDraft[]=[];
  let revision:string|null=null;
  if(board){
    const stockEvents=board.stocks.filter(stock=>stock.events.length>0);
    const counts:Record<string,number>={};
    for(const stock of stockEvents)for(const event of stock.events)counts[event]=(counts[event]??0)+1;
    const payload={day,version:board.version,coverage:board.coverage,counts,picks:board.picks,
      stocks:stockEvents.map(stock=>({code:stock.code,events:stock.events})),...(opening?{opening}:{})};
    revision=checksum({payload,values:stockEvents.map(row=>[row.code,row.price,row.evidence])});
    const previous=lastBoard?.payload.revision;
    if(revision!==previous){
      const key=checksum([lastBoard?.sequence??null,revision]);
      if(lastBoard)signals.push({kind:'data.revised',source,subject,key,occurredAt,
        payload:{day,version:board.version,previousRevision:previous,revision,previousSequence:lastBoard.sequence,
          coverage:board.coverage,...(opening?{opening}:{})}});
      signals.push({kind:'strategy.board',source,subject,key,occurredAt,expiresAt,payload:{...payload,revision}});
    }
  }
  if(!lastState||lastState.kind!==kind||lastState.payload.revision!==revision||lastState.expiresAt&&lastState.expiresAt<=occurredAt){
    signals.push({kind,source,subject,occurredAt,expiresAt,key:checksum([lastState?.sequence??null,kind,revision]),
      payload:{label:complete?'策略数据已就绪':'策略数据待核',day,revision,
        ...(board?{version:board.version,coverage:board.coverage}:{}),...(opening?{opening}:{})}});
  }
  return hub.publishMany(signals);
}

export function marketObservation(snapshot:NonNullable<ReturnType<MarketCompass['snapshot']>>,at:Date):SignalDraft[] {
  const {day,session,inputs}=snapshot.status;
  const complete=Object.values(inputs).every(input=>input.state==='ready');
  const events:SignalDraft[]=[dataObservation('market-compass','A股',complete,at,
    complete?'罗盘数据已齐备':'罗盘部分数据使用备用来源或待核')];
  const available=(input:typeof inputs.indexes)=>['ready','fallback'].includes(input.state)&&input.asOf;
  const occurredAt=available(inputs.indexes)||available(inputs.breadth);
  if(!day||!occurredAt)return events;
  const payload={day,session,inputs,breadth:snapshot.breadth,style:snapshot.style,limits:snapshot.limits,
    amountYuan:snapshot.amountYuan,sentiment:snapshot.sentiment,industry:snapshot.industry,benchmark:snapshot.benchmark,
    indexes:snapshot.indexes.filter(index=>index.asOf.slice(0,10)===occurredAt.slice(0,10)).map(({code,price,change_pct})=>({code,price,changePct:change_pct}))};
  events.push({kind:'market.overview',source:'market-compass',subject:'A股',
    key:day+'@'+checksum(payload),occurredAt,expiresAt:new Date(Date.parse(occurredAt)+5*60_000).toISOString(),payload});
  return events;
}
