import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,statSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

/** 公开补充数据（开发测试）。匿名只读，同 windowLibrary 的取数方式。 */
export const SUPPLEMENT_URL='https://150.158.11.154/chives-data/supplement/';
export type SupplementFile={path:string;bytes:number;sha256:string};
export type SupplementDataset={id:string;dateColumn:string;from:string;to:string;rows:number;required:boolean;files:SupplementFile[]};
export type SupplementIndex={schema:'chives-supplement-v1';through:string;asOf?:string;datasets:SupplementDataset[]};

const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const QUARTER=/^\d{4}Q[1-4]$/;
const MAX=1024*1024*1024;
const safePath=(p:string)=>typeof p==='string'&&p.length>0&&p.length<300&&!p.startsWith('/')&&!p.includes('\\')&&p.split('/').every(s=>s&&!s.startsWith('.')&&!/[?#%\x00-\x1f]/.test(s));

/** 索引必须完整通过校验；任何坏字段直接拒绝，不能“部分可用”。 */
export function decodeSupplementIndex(data:Buffer):SupplementIndex{
  let o:unknown;
  try{o=JSON.parse(data.toString('utf8'));}catch{throw Error('补充数据索引无效');}
  const idx=o as Partial<SupplementIndex>;
  if(!idx||idx.schema!=='chives-supplement-v1'||typeof idx.through!=='string'||!DAY.test(idx.through)||!Array.isArray(idx.datasets))
    throw Error('补充数据索引无效');
  const paths=new Set<string>();
  const ids=new Set<string>();
  if(!idx.datasets.length)throw Error('补充数据索引无效');
  for(const d of idx.datasets as SupplementDataset[]){
    if(!d||typeof d.id!=='string'||!d.id||ids.has(d.id))throw Error('补充数据索引无效');
    ids.add(d.id);
    if(!(DAY.test(d.from)||QUARTER.test(d.from))||!(DAY.test(d.to)||QUARTER.test(d.to))||
        (DAY.test(d.from)!==DAY.test(d.to))||d.from>d.to)throw Error('补充数据索引无效');
    if(typeof d.dateColumn!=='string'||!d.dateColumn||!Number.isSafeInteger(d.rows)||d.rows<0||typeof d.required!=='boolean')
      throw Error('补充数据索引无效');
    if(!Array.isArray(d.files)||!d.files.length)throw Error('补充数据索引无效');
    for(const f of d.files){
      if(!f||!safePath(f.path)||paths.has(f.path)||f.path==='index.json'||!Number.isSafeInteger(f.bytes)||f.bytes<=0||f.bytes>MAX||!/^[0-9a-f]{64}$/.test(f.sha256))
        throw Error('补充数据索引无效');
      paths.add(f.path);
    }
  }
  return idx as SupplementIndex;
}

export async function readSupplementRemote(file:string){
  const r=await fetch(SUPPLEMENT_URL+file,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!r.ok||!r.body)throw Error('补充数据暂不可用 '+r.status);
  const chunks:Uint8Array[]=[];let size=0;
  for await(const chunk of r.body){
    size+=chunk.byteLength;if(size>(file==='index.json'?2*1024*1024:MAX))throw Error('补充数据文件超限');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function save(path:string,body:Buffer){
  const tmp=path+'.'+randomUUID();
  try{writeFileSync(tmp,body,{flag:'wx',mode:0o600});renameSync(tmp,path);}
  finally{rmSync(tmp,{force:true});}
}

/**
 * 读取 + 预检。preflight 只看索引里的覆盖区间（不下载大文件），
 * sync(id) 才按 sha256 校验下载到本机缓存。
 */
export function supplementLibrary(root:string,get:(file:string)=>Promise<Buffer>=readSupplementRemote){
  mkdirSync(root,{recursive:true,mode:0o700});
  const indexPath=join(root,'index.json');
  const stats={requests:0,cacheHits:0};
  let index:SupplementIndex|undefined;
  async function manifest(refresh=false):Promise<SupplementIndex>{
    if(!index){
      try{index=decodeSupplementIndex(readFileSync(indexPath));}catch{}
      refresh=refresh||!index||Date.now()-statSync(indexPath).mtimeMs>30*60*1000;
    }
    if(index&&(!statSync(indexPath,{throwIfNoEntry:false})||Date.now()-statSync(indexPath).mtimeMs>30*60*1000))refresh=true;
    if(refresh){
      const old=index;
      try{
        const body=await get('index.json');stats.requests++;
        const fresh=decodeSupplementIndex(body);
        if(old&&old.through>fresh.through)throw Error('补充数据索引日期倒退');
        index=fresh;stats.cacheHits=0;save(indexPath,body);
      }catch(e){if(old)index=old;else throw Error('未取得补充数据索引，请检查服务器连接后重试。',{cause:e});}
    }
    stats.cacheHits++;
    return index!;
  }
  async function preflight(days:readonly string[]):Promise<void>{
    const last=days.at(-1);if(!last)throw Error('没有可预检的交易日');
    let idx=await manifest();
    if(idx.through<last){idx=await manifest(true);if(idx.through<last)throw Error('补充数据仅覆盖至 '+idx.through+'，待更新至 '+last+' 后重试');}
    const first=days[0]!;
    for(const d of idx.datasets){
      if(!d.required||!DAY.test(d.from))continue;
      if(first<d.from||last>d.to)throw Error('补充数据 '+(d.id||d.dateColumn)+' 覆盖 '+d.from+'..'+d.to+'，不能覆盖 '+first+'..'+last);
    }
  }
  async function sync(id:string):Promise<number>{
    const idx=await manifest();
    const d=idx.datasets.find(x=>x.id===id);if(!d)throw Error('未知补充数据 '+id);
    let wrote=0;
    for(const f of d.files){
      const dest=join(root,...f.path.split('/'));
      try{const old=readFileSync(dest);if(old.length===f.bytes&&sha(old)===f.sha256){stats.cacheHits++;continue;}}catch{}
      const body=await get(f.path);stats.requests++;
      if(body.length!==f.bytes||sha(body)!==f.sha256)throw Error('补充数据校验失败 '+f.path);
      mkdirSync(join(dest,'..'),{recursive:true,mode:0o700});save(dest,body);wrote++;
    }
    return wrote;
  }
  return {stats,manifest,preflight,sync,close(){index=undefined;}};
}
