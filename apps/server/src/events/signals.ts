import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../store/db.js';

export const signalKinds=[
  'market.session','market.overview','data.ready','data.missing','data.revised','security.technical',
  'research.condition',
  'strategy.board','fund.lifecycle','fund.settlement','fund.valuation','fund.distribution','trade.plan','trade.execution','user.watchlist',
] as const;
export type SignalKind=(typeof signalKinds)[number];
export type SignalDraft={
  kind:SignalKind;subject:string;source:string;key:string;occurredAt:string;expiresAt?:string;
  payload:Record<string,unknown>;
};
export type SignalEvent=SignalDraft&{sequence:number;recordedAt:string};
type SignalRow={
  seq:number;kind:SignalKind;subject:string;source:string;event_key:string;
  occurred_at:string;recorded_at:string;expires_at:string|null;payload:string;
};
type Selection={kinds?:readonly SignalKind[];subject?:string;source?:string;after?:number;limit?:number;since?:string;newest?:boolean};
const results=(rows:SignalRow[])=>rows.map((row):SignalEvent=>({
  sequence:row.seq,kind:row.kind,subject:row.subject,source:row.source,key:row.event_key,
  occurredAt:row.occurred_at,recordedAt:row.recorded_at,...(row.expires_at?{expiresAt:row.expires_at}:{}),
  payload:JSON.parse(row.payload) as SignalDraft['payload'],
}));

/** Local journal for restart-safe producers and durable consumers. */
export class SignalHub {
  constructor(private db:DatabaseSync,private now:()=>Date=()=>new Date()) {}

  publishMany(input:readonly SignalDraft[]){
    if(!input.length)return 0;
    const received=this.now();
    const recordedAt=received.toISOString();
    const insert=this.db.prepare(`INSERT INTO signal_events
      (kind,subject,source,event_key,occurred_at,recorded_at,expires_at,payload) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(kind,subject,source,event_key) DO NOTHING`);
    const recorded=this.db.prepare('SELECT payload FROM signal_events WHERE kind=? AND subject=? AND source=? AND event_key=?');
    return transaction(this.db,()=>{
      let count=0;
      for(const event of input){
        const occurred=Date.parse(event.occurredAt),expires=Date.parse(event.expiresAt??'');
        if(!signalKinds.includes(event.kind)||!event.subject.trim()||event.subject.length>150
          ||!event.source.trim()||event.source.length>200||!event.key.trim()||event.key.length>200
          ||!(occurred<=+received)||event.expiresAt&&!(expires>=occurred)){
          throw Error('信号身份或时点无效');
        }
        const payload=JSON.stringify(event.payload);
        if(Buffer.byteLength(payload)>1024*1024)throw Error('信号内容超过档案大小上限');
        const id=[event.kind,event.subject,event.source,event.key] as const;
        const written=insert.run(...id,new Date(occurred).toISOString(),recordedAt,
          event.expiresAt?new Date(expires).toISOString():null,payload);
        if(!written.changes&&recorded.get(...id)?.payload!==payload)throw Error('信号标识重复且内容冲突');
        count+=Number(written.changes);
      }
      return count;
    });
  }

  read(selection:Selection={}):SignalEvent[] {
    const {kinds,subject,source,after=0,limit=100,since,newest}=selection;
    if(!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>500)
      throw Error('信号读取位置或条数无效');
    const conditions=['seq>?'];
    const inputs:Array<string|number>=[after];
    if(kinds){conditions.push('kind IN (SELECT value FROM json_each(?))');inputs.push(JSON.stringify(kinds));}
    if(subject!==undefined){conditions.push('subject=?');inputs.push(subject);}
    if(source!==undefined){conditions.push('source=?');inputs.push(source);}
    if(since!==undefined){conditions.push('occurred_at>=?');inputs.push(since);}
    return results(this.db.prepare(`SELECT * FROM signal_events WHERE ${conditions.join(' AND ')}
       ORDER BY ${newest?'occurred_at DESC,seq DESC':'seq'} LIMIT ?`).all(...inputs,limit) as SignalRow[]);
  }

  /** Advance a cursor only when all matching handlers finish their synchronous work. */
  consume(consumer:string,kinds:readonly SignalKind[],handle:(event:SignalEvent)=>void,limit=100){
    if(!/^[a-z][a-z0-9.-]{0,119}$/.test(consumer)||!kinds.length||kinds.some(kind=>!signalKinds.includes(kind))){
      throw Error('信号订阅标识或类型无效');
    }
    const topics=JSON.stringify([...new Set(kinds)].sort());
    return transaction(this.db,()=>{
      const checkpoint=this.db.prepare('SELECT topics,through_seq FROM signal_cursors WHERE consumer=?').get(consumer);
      if(checkpoint&&checkpoint.topics!==topics)throw Error('已有订阅的类型变动，需要新版本订阅标识');
      const after=Number(checkpoint?.through_seq??0);
      const entries=this.read({kinds,after,limit});
      const invokedAt=this.now();
      let delivered=0,expired=0;
      for(const event of entries){
        if(event.expiresAt&&Date.parse(event.expiresAt)<=+invokedAt){expired++;continue;}
        const outcome:unknown=handle(event);
        if(outcome&&typeof outcome==='object'&&'then' in outcome)throw Error('信号处理须同步完成');
        delivered++;
      }
      const through=entries.at(-1)?.sequence??after;
      if(!checkpoint||through!==after)
        this.db.prepare(`INSERT INTO signal_cursors VALUES (?,?,?,?)
          ON CONFLICT(consumer) DO UPDATE SET through_seq=excluded.through_seq, updated_at=excluded.updated_at`)
          .run(consumer,topics,through,invokedAt.toISOString());
      return {delivered,expired,through};
    });
  }

  status(){
    const counts=this.db.prepare('SELECT kind,count(*) AS count,max(recorded_at) AS observed,max(seq) AS through FROM signal_events GROUP BY kind').all();
    const cursors=this.db.prepare('SELECT consumer,through_seq AS through,updated_at AS updatedAt FROM signal_cursors ORDER BY consumer').all();
    return {events:counts.reduce((sum,item)=>sum+Number(item.count),0),counts,cursors};
  }
}
