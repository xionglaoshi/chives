import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {verifiedBook,type Tick,type OrderLevel} from './fund-execution.js';
import type {OpeningEvidence} from './opening-evidence.js';

type CaptureMeta={sha256:string;rows:number};
type Received=Omit<Tick,'code'|'volume_shares'>&{volume_lots:number;received_at:string};

function capturedOpening(root:string,day:string,meta:CaptureMeta,wanted:ReadonlySet<string>):OpeningEvidence[]{
  const bytes=readFileSync(join(root,'server-capture',day+'.json.gz'));
  if(createHash('sha256').update(bytes).digest('hex')!==meta.sha256)throw Error(day+' 服务器开盘摘要不符');
  const file=JSON.parse(gunzipSync(bytes,{maxOutputLength:16*1024*1024}).toString());
  const slot=day+'T09:30:00+08:00',start=Date.parse(slot);
  if(file.source!=='qt.gtimg.cn'||file.slot!==slot||!file.quotes||!Number.isSafeInteger(meta.rows)||
     meta.rows<=0||Object.keys(file.quotes).length!==meta.rows||file.quality?.valid!==meta.rows)
    throw Error(day+' 服务器开盘来源、时段或行数不符');
  const frames=new Map<number,Tick[]>();
  const timestamp=(v:string)=>{
    if(typeof v!=='string'||!v.startsWith(day+'T09:30:')||!/^\d{4}-\d\d-\d\dT09:30:[0-5]\d(?:\.\d{1,6})?\+08:00$/.test(v))return NaN;
    const fraction=(v.split('.')[1]?.split('+')[0]??'').padEnd(6,'0');
    return Date.parse(v)*1000+Number(fraction.slice(3));
  };
  for(const code of wanted){
    const q:Received=file.quotes[code];
    if(!q||!/^(?:(?:60[0135]|68[89])\d{3}\.SH|(?:00[0123]|30[012])\d{3}\.SZ)$/.test(code))continue;
    const exchange=timestamp(q.quote_time),received=timestamp(q.received_at);
    const at=Math.ceil(received/1000);
    if(!(exchange>=start*1000&&exchange<=received&&at<start+60000))continue;
    const {price,prev_close,limit_down,limit_up,quote_time,order_book}=q;
    if(!order_book||![price,prev_close,limit_down,limit_up].every(x=>Number.isFinite(x)&&x>0&&Math.abs(x*100-Math.round(x*100))<1e-6)
      ||price<limit_down||price>limit_up||limit_down>=limit_up||!Number.isSafeInteger(q.volume_lots)||q.volume_lots<=0)continue;
    const tick:Tick={code,price,prev_close,limit_down,limit_up,quote_time,order_book,volume_shares:q.volume_lots*100};
    const book=verifiedBook(tick);
    if(!book||!Number.isSafeInteger(tick.volume_shares)||!(book.bids.length||book.asks.length)||
       [...book.bids,...book.asks].some(level=>level.price<limit_down||level.price>limit_up))continue;
    const quotes=frames.get(at)??[];
    quotes.push(tick);
    frames.set(at,quotes);
  }
  return [...frames].sort(([a],[b])=>a-b).map(([at,quotes])=>({
    at:new Date(at).toISOString(),quotes,source:'qt.gtimg.cn / server capture / '+meta.sha256
  }));
}

// Freeze the manifests for one replay. A recovered quote keeps its actual exchange time.
export function researchBooks(root:string){
  const index=join(root,'index.json');
  const capture=join(root,'server-capture','index.json');
  let received:Record<string,CaptureMeta>={};
  let files:Record<string,{rows:number;sha256:string}>|undefined;
  const supplement=join(root,'symbol-302','index.json');
  let symbols:Record<string,{rows:number;sha256:string;limitBasis:string}>={};
  const refined=join(root,'refined','index.json');
  const missingDays=join(root,'additional','index.json');
  let standalone:Record<string,{rows:number;sha256:string;limitBasis:string}>={};
  let additions:Record<string,{rows:number;sha256:string;original:number;added:number}>={};
  return (day:string,wanted:ReadonlySet<string>):OpeningEvidence[]=>{
    if(!wanted.size||!/^\d{4}-\d{2}-\d{2}$/.test(day))return [];
    if(!files){
      if(existsSync(supplement))symbols=JSON.parse(readFileSync(supplement,'utf8'));
      if(existsSync(missingDays))standalone=JSON.parse(readFileSync(missingDays,'utf8'));
      if(existsSync(refined))additions=JSON.parse(readFileSync(refined,'utf8'));
      if(existsSync(capture))received=JSON.parse(readFileSync(capture,'utf8'));
      files=existsSync(index)?JSON.parse(readFileSync(index,'utf8')):{};
    }
    const added=standalone[day];
    if(added&&(files?.[day]||additions[day]||added.limitBasis!=='official'||!Number.isSafeInteger(added.rows)||added.rows<=0))
      throw Error(day+' 开盘补充日包冲突或限价未核');
    const base=files?.[day]??added,extra=additions[day];
    if(!base)return received[day]?capturedOpening(root,day,received[day]!,wanted):[];
    if(extra&&(extra.original!==base.rows||!Number.isSafeInteger(extra.added)||extra.added<0||
      extra.rows!==extra.original+extra.added))throw Error(day+' 开盘补证清单不一致');
    const meta=extra??base;
    const bytes=readFileSync(join(root,extra?'refined':added?'additional':'',day+'.json.gz'));
    if(createHash('sha256').update(bytes).digest('hex')!==meta.sha256)throw Error(day+' 开盘五档校验失败');
    const rows:[string,...number[]][]=JSON.parse(gunzipSync(bytes,{maxOutputLength:16*1024*1024}).toString());
    if(rows.length!==meta.rows)throw Error(day+' 开盘五档行数不符');
    // This layer only fills a missing symbol. A day with no base still stays unavailable.
    const patch=symbols[day];
    if(patch&&wanted.has('302132.SZ')&&!rows.some(r=>r[0]==='302132.SZ')){
      if(day<'2025-02-17'||patch.rows!==1||patch.limitBasis!=='official')throw Error(day+' 换码补证范围或限价无效');
      const data=readFileSync(join(root,'symbol-302',day+'.json.gz'));
      if(createHash('sha256').update(data).digest('hex')!==patch.sha256)throw Error(day+' 换码补证校验失败');
      const delta=JSON.parse(gunzipSync(data,{maxOutputLength:4096}).toString());
      if(!Array.isArray(delta)||delta.length!==1||!Array.isArray(delta[0])||delta[0][0]!=='302132.SZ'||
         delta[0].length!==27||!delta[0].slice(1).every(Number.isFinite))
        throw Error(day+' 换码补证证券不符');
      rows.push(['302132.SZ',...delta[0].slice(1)]);
    }
    // A research poll sees only quotes received by the end of that 10-second interval.
    const frames=new Map<number,Tick[]>();
    const seen=new Set<string>();
    for(const [code,...v] of rows){
      if(!wanted.has(code)||v.length!==26||!v.every(Number.isFinite))continue;
      if(seen.has(code))throw Error(day+' 开盘五档证券重复');
      seen.add(code);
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
      if(!verifiedBook(tick)||!(order_book.bids.length||order_book.asks.length))continue;
      // Quote stamps and trade prints are not clock-synchronous. Never use
      // the per-symbol offset inferred after the session for an earlier fill.
      const cutoff=Math.floor((Date.parse(at)+3000)/10000)*10000+9999;
      if(cutoff>=Date.parse(day+'T09:35:00+08:00'))continue;
      const group=frames.get(cutoff)??[];
      group.push(tick);
      frames.set(cutoff,group);
    }
    return [...frames].sort(([a],[b])=>a-b).map(([cutoff,quotes])=>({
      source:'HF China A-Share Level-2 Archive / '+meta.sha256+(rows.length>meta.rows?' / '+patch!.sha256:''),
      at:new Date(cutoff).toISOString(),quotes
    }));
  };
}
