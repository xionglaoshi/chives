import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {verifiedBook,type Tick} from './fund-execution.js';
import {sha,type Tape} from './minute-tape.js';
import type {DrawPath} from './liquidity-dice.js';

export type Depth=Pick<ReadonlyMap<string,Tick>,'get'>&Iterable<[string,Tick]>&{
  simulation?:DrawPath; estimateGaps?:boolean;
};
export function view(books:ReadonlyMap<string,Tick>,simulation:DrawPath,estimateGaps:boolean,through=900):Depth{
  return {simulation,estimateGaps,get:key=>Number(key.split('@')[1])<=through?books.get(key):undefined,
    *[Symbol.iterator](){for(const item of books)if(Number(item[0].split('@')[1])<=through)yield item;}};
}
const manifest=z.strictObject({version:z.literal(1),source:z.string().trim().min(1).max(300),
  days:z.record(z.iso.date(),z.string().regex(/^[0-9a-f]{64}$/))});
export function bookLoader(dir:string){
  const file=join(dir,'manifest.json');
  const index=existsSync(file)?manifest.parse(JSON.parse(readFileSync(file,'utf8'))):undefined;
  function read(t:Tape){
    const digest=index?.days[t.date],books=new Map<string,Tick>();
    if(!digest)return {books,digest};
    const raw=readFileSync(join(dir,t.date+'.json.gz'));
    if(sha(raw)!==digest)throw Error('五档盘口指纹变化 '+t.date);
    const data=JSON.parse(gunzipSync(raw,{maxOutputLength:64*1024*1024}).toString('utf8'));
    if(!Array.isArray(data))throw Error('盘口分片无效');
    const stocks=new Map(t.stocks.map(s=>[s.code,s]));
    for(const tick of data){
      const s=stocks.get(tick.code);
      if(!s)continue;
      const local=new Date(Date.parse(tick.quote_time)+28800000);
      const at=Math.ceil((+local-Date.parse(t.date+'T00:00:00Z'))/60000);
      const key=s.code+'@'+at;
      if(!(at>=571&&at<=690||at>=781&&at<=896)||books.has(key)||local.toISOString().slice(0,10)!==t.date)
        throw Error('盘口时钟重复或跨日 '+t.date);
      if(!verifiedBook(tick)||!(tick.price>=s.lo&&tick.price<=s.up)||tick.prev_close!==s.prev||
         !Number.isSafeInteger(tick.volume_shares)||tick.volume_shares<0)continue;
      books.set(key,{...tick,limit_up:s.up,limit_down:s.lo});
    }
    return {books,digest};
  }
  return {read,source:index?.source};
}
