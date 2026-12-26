import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {verifiedBook,type Tick,type OrderLevel} from './fund-execution.js';
import type {OpeningEvidence} from './opening-evidence.js';

// Private research cache. Never substitute a later snapshot for an unavailable quote.
export function researchBooks(root:string){
  const index=join(root,'index.json');
  let files:Record<string,{rows:number;sha256:string}>|undefined;
  return (day:string,wanted:ReadonlySet<string>):OpeningEvidence[]=>{
    if(!wanted.size||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!existsSync(index))return [];
    files??=JSON.parse(readFileSync(index,'utf8'));
    const meta=files?.[day];
    if(!meta)return [];
    const bytes=readFileSync(join(root,day+'.json.gz'));
    if(createHash('sha256').update(bytes).digest('hex')!==meta.sha256)throw Error(day+' 开盘五档校验失败');
    const rows:[string,...number[]][]=JSON.parse(gunzipSync(bytes,{maxOutputLength:16*1024*1024}).toString());
    if(rows.length!==meta.rows)throw Error(day+' 开盘五档行数不符');
    const result:OpeningEvidence[]=[];
    for(const [code,...v] of rows){
      if(!wanted.has(code)||v.length!==26||!v.every(Number.isFinite))continue;
      const [time,price,prev_close,volume_shares,limit_up,limit_down]=v as [number,number,number,number,number,number];
      if(!Number.isSafeInteger(time)||time<93000000||time>=93500000||time%100000>=60000||
         !(price>=limit_down&&price<=limit_up&&prev_close>0&&limit_down>0&&volume_shares>0)||!Number.isSafeInteger(volume_shares))continue;
      const level=(offset:number)=>{
        const side:OrderLevel[]=[];
        for(let i=offset;i<offset+10;i+=2){
          if(v[i]===0&&v[i+1]===0)break;
          side.push({price:v[i]!,shares:v[i+1]!});
        }
        return side;
      };
      const t=String(time).padStart(9,'0');
      const at=day+'T09:'+t.slice(2,4)+':'+t.slice(4,6)+'.'+t.slice(6)+'+08:00';
      const order_book={bids:level(6),asks:level(16)};
      const tick:Tick={code,price,prev_close,volume_shares,limit_up,limit_down,quote_time:at,order_book};
      if(verifiedBook(tick)&&(order_book.bids.length||order_book.asks.length))
        result.push({source:'HF China A-Share Level-2 Archive / '+meta.sha256,at,quotes:[tick]});
    }
    return result;
  };
}
