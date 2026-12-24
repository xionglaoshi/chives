import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import type {DatabaseSync} from 'node:sqlite';
import type {Trials} from './trials.js';
import type {MarketSync} from '../market-sync.js';
import {AppError} from '../errors.js';

type Target={author:string;bot:string;version:string};
type Link={trial:string;digest:string};
type State='queued'|'rejected'|'confirmed';

const hash=z.string().regex(/^[a-f0-9]{64}$/);
const count=z.number().int().min(0).max(30000);
const group=z.strictObject({count,valid:count,up:count,average:z.number().nullable()})
  .refine(g=>g.up<=g.valid&&g.valid<=g.count&&(g.average===null)===(g.valid===0));
const summary=z.strictObject({start:z.iso.date(),end:z.iso.date(),window:z.union([z.literal(1),z.literal(5),z.literal(10),z.literal(20)]),
  digest:hash,snapshot:hash.optional(),mode:z.enum(['estimate','strict']),all:group,included:group,excluded:group})
  .refine(c=>c.start<=c.end&&c.included.count+c.excluded.count<=c.all.count);
const reply=z.strictObject({card:summary.nullable()});

export class CardPublisher{
  private running=new Map<string,Promise<State>>();
  constructor(private db:DatabaseSync,private trials:Trials,private market:Pick<MarketSync,'uid'|'ideaCard'>,
    private linked:(target:Target)=>Link|undefined){
    // Retain only a reference to the confirmed version. Deleting the study
    // cancels outstanding retries without retaining a copy of its contents.
    db.exec(`CREATE TABLE IF NOT EXISTS idea_publications(
      author TEXT,bot TEXT,version TEXT,trial TEXT,digest TEXT,state TEXT NOT NULL,attempt INTEGER NOT NULL,
      PRIMARY KEY(author,bot,version),FOREIGN KEY(trial,digest) REFERENCES idea_books(trial,digest) ON DELETE CASCADE)`);
  }
  status(t:Target){
    return this.db.prepare('SELECT state FROM idea_publications WHERE author=? AND bot=? AND version=?')
      .get(t.author,t.bot,t.version)?.state as State|undefined;
  }
  async read(t:Target){
    const {card}=reply.parse(await this.market.ideaCard(t));
    if(t.author!==this.market.uid)return {card};
    const link=this.linked(t);
    const status=this.status(t);
    if(card&&link&&status&&status!=='confirmed'){
      // A lost POST response is resolved only by reading back the full public record.
      const same=isDeepStrictEqual(card,this.trials.card(t.author,link.trial,link.digest));
      this.db.prepare('UPDATE idea_publications SET state=? WHERE author=? AND bot=? AND version=? AND trial=? AND digest=?')
        .run(same?'confirmed':'rejected',t.author,t.bot,t.version,link.trial,link.digest);
    }
    return {card,delivery:this.status(t)};
  }
  cancel(t:Target){
    if(this.running.has(JSON.stringify([t.author,t.bot,t.version])))throw new AppError(409,'idea_busy','正在等待市场回执，请稍后再试。');
    this.db.prepare("DELETE FROM idea_publications WHERE author=? AND bot=? AND version=? AND state!='confirmed'").run(t.author,t.bot,t.version);
  }
  publish(t:Target,link:Link){
    const current=this.linked(t);
    if(t.author!==this.market.uid||current?.trial!==link.trial||current.digest!==link.digest)
      throw new AppError(409,'idea_link','本机 Bot 或研究版本已改变，无法发布。');
    this.db.prepare(`INSERT OR IGNORE INTO idea_publications VALUES(?,?,?,?,?,'queued',0)`)
      .run(t.author,t.bot,t.version,link.trial,link.digest);
    const row=this.db.prepare('SELECT trial,digest FROM idea_publications WHERE author=? AND bot=? AND version=?').get(t.author,t.bot,t.version);
    if(row?.trial!==link.trial||row.digest!==link.digest)throw new AppError(409,'idea_link','此版本已有其他摘要。');
    if(this.status(t)==='confirmed')return Promise.resolve('confirmed' as const);
    return this.send(t,link);
  }
  private send(t:Target,link:Link){
    const key=JSON.stringify([t.author,t.bot,t.version]);
    const prior=this.running.get(key);
    if(prior)return prior;
    const job=this.deliver(t,link).finally(()=>this.running.delete(key));
    this.running.set(key,job);
    return job;
  }
  private async deliver(t:Target,link:Link):Promise<State>{
    const update=(state:State):State=>{
      // A concurrent GET may have verified the full record before POST timed out.
      if(this.status(t)==='confirmed')return 'confirmed';
      this.db.prepare('UPDATE idea_publications SET state=?,attempt=? WHERE author=? AND bot=? AND version=? AND trial=? AND digest=?')
        .run(state,Date.now(),t.author,t.bot,t.version,link.trial,link.digest);
      return state;
    };
    const current=this.linked(t);
    if(current?.trial!==link.trial||current.digest!==link.digest)return update('rejected');
    const card=this.trials.card(t.author,link.trial,link.digest);
    try{
      const receipt=await this.market.ideaCard(t,card);
      return update('recorded' in receipt&&receipt.recorded===link.digest?'confirmed':'rejected');
    }catch(e){
      const code=Number(/HTTP (\d{3})/.exec(String(e))?.[1]);
      return update(code>=400&&code<500&&![408,429].includes(code)||String(e)==='Error: identity'?'rejected':'queued');
    }
  }
  async retry(){
    const pending=this.db.prepare(`SELECT * FROM idea_publications WHERE author=? AND state='queued' ORDER BY attempt LIMIT 8`).all(this.market.uid);
    for(const row of pending){
      const t={author:this.market.uid,bot:String(row.bot),version:String(row.version)};
      if(this.status(t)==='queued')await this.send(t,{trial:String(row.trial),digest:String(row.digest)});
    }
  }
}
