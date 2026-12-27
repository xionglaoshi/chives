import {DatabaseSync} from 'node:sqlite';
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
  const title=noticeYear.test(file),reference=referencePaths.test(file);
  const r=await fetch(SUPPLEMENT_URL+file,{redirect:'error',signal:AbortSignal.timeout(reference?900000:title?180000:20000)});
  if(!r.ok||!r.body)throw Error('补充数据暂不可用 '+r.status);
  const chunks:Uint8Array[]=[];let size=0;
  for await(const chunk of r.body){
    size+=chunk.byteLength;if(size>(file==='index.json'?2*1024*1024:reference?referenceLimit:title?noticeLimit:MAX))throw Error('补充数据文件超限');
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

// Only research installations opt in. A partial refresh must leave the previous selection usable.
export const sessionTables={
  'index-members':'reference/index-members-csi300-csi500.parquet',
  'block-trades':'extra/block_trades.parquet',
  'lhb-detail':'lhb/lhb-detail.parquet',
  'limit-up-events':'limit-up/limit-up-events.parquet',
} as const;
export async function syncSessionTables(root:string,get=readSupplementRemote){
  const library=supplementLibrary(root,get);
  try{
    const index=await library.manifest(true);
    const selected=Object.entries(sessionTables).map(([id,path])=>{
      const d=index.datasets.find(item=>item.id===id);
      if(!d||d.files.length!==1||d.files[0]?.path!==path||d.files[0].bytes>32*1024*1024||
        !DAY.test(d.from)||!DAY.test(d.to)||!d.rows)throw Error('研究日表索引不完整 '+id);
      return d;
    });
    const dir=join(root,'sessions');
    mkdirSync(dir,{recursive:true,mode:0o700});
    for(const d of selected){
      await library.sync(d.id);
      const f=d.files[0]!;
      const data=readFileSync(join(root,f.path));
      if(data.length!==f.bytes||sha(data)!==f.sha256||data.subarray(0,4).toString()!=='PAR1'||
          data.subarray(-4).toString()!=='PAR1')throw Error('研究日表内容无效 '+d.id);
      const path=join(dir,f.sha256+'.parquet');
      if(!statSync(path,{throwIfNoEntry:false})||sha(readFileSync(path))!==f.sha256)save(path,data);
    }
    const pointer=join(dir,'current.json');
    const previous=statSync(pointer,{throwIfNoEntry:false})?decodeSupplementIndex(readFileSync(pointer)):undefined;
    if(previous&&previous.datasets.some(d=>selected.some(s=>s.id===d.id&&s.to<d.to)))
      throw Error('研究日表日期倒退');
    const industry=index.datasets.find(d=>d.id==='sw-history');
    const prior=(previous as (SupplementIndex & {industry?:SupplementDataset})|undefined)?.industry;
    if(prior&&(!industry||industry.to<prior.to||industry.from>prior.from))
      throw Error('行业历史覆盖缩小');
    if(industry){
      const [f]=industry.files;
      if(industry.files.length!==1||f?.path!=='reference/sw-history.parquet'||f.bytes>4*1024*1024||
          industry.dateColumn!=='known'||!industry.rows||!DAY.test(industry.from)||!DAY.test(industry.to))
        throw Error('行业历史分片异常');
      await library.sync(industry.id);
      const data=readFileSync(join(root,f.path));
      if(data.length!==f.bytes||sha(data)!==f.sha256||data.subarray(0,4).toString()!=='PAR1'||
          data.subarray(-4).toString()!=='PAR1')throw Error('行业历史内容无效');
      const path=join(dir,f.sha256+'.parquet');
      if(!statSync(path,{throwIfNoEntry:false})||sha(readFileSync(path))!==f.sha256)save(path,data);
    }
    save(pointer,Buffer.from(JSON.stringify({...index,datasets:selected,industry})));
    return library.stats;
  }finally{library.close();}
}

const noticeYear=/^news-corpus\/announcements\/(20[0-9]{2})\.parquet$/;
const noticeLimit=32*1024*1024;

function indexedNoticeYears(root:string){
  const dbPath=join(root,'..','research-factors','notice-archive.sqlite');
  const covered=new Map<string,string>();
  if(!statSync(dbPath,{throwIfNoEntry:false})?.isFile())return covered;
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF');
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work'").get()){
      for(const row of db.prepare("SELECT substr(month,1,4) AS year, min(sha) AS hash FROM work GROUP BY 1 HAVING count(DISTINCT month)=12 AND min(sha)=max(sha)").all())
        covered.set(String(row.year),String(row.hash));
    }
  }finally{db.close();}
  return covered;
}

/** Only annual title partitions. Do not fetch the news articles or the full corpus. */
export async function syncNoticeTables(root:string,get=readSupplementRemote){
  const library=supplementLibrary(root,get);
  try{
    const index=await library.manifest();
    const data=index.datasets.find(d=>d.id==='news-corpus');
    if(!data||!DAY.test(data.from)||!DAY.test(data.to))throw Error('公告标题清单不可用');
    const files=data.files.filter(f=>noticeYear.test(f.path)).sort((a,b)=>b.path.localeCompare(a.path));
    const end=Number(data.to.slice(0,4)),start=Number(data.from.slice(0,4));
    if(!files.length||files.length>20||files.length!==end-start+1||
       files.some((f,i)=>Number(noticeYear.exec(f.path)?.[1])!==end-i||f.bytes<8||f.bytes>noticeLimit))
      throw Error('公告标题年度分片不完整');
    const directory=join(root,'notices'),pointer=join(directory,'current.json');
    mkdirSync(directory,{recursive:true,mode:0o700});
    const previous=statSync(pointer,{throwIfNoEntry:false})?decodeSupplementIndex(readFileSync(pointer)):undefined;
    const prior=previous?.datasets.find(d=>d.id===data.id);
    if(prior&&(prior.to>data.to||prior.from<data.from))throw Error('公告标题日期范围缩小');
    const covered=indexedNoticeYears(root);
    for(const file of files){
      const year=noticeYear.exec(file.path)![1]!;
      if(covered.get(year)===file.sha256){library.stats.cacheHits++;continue;}
      const dest=join(directory,file.sha256+'.parquet');
      const valid=(b:Buffer)=>b.length===file.bytes&&sha(b)===file.sha256&&
        b.subarray(0,4).toString()==='PAR1'&&b.subarray(-4).toString()==='PAR1';
      let found=false;
      for(const path of [dest,join(root,file.path)]){
        if(statSync(path,{throwIfNoEntry:false})?.size!==file.bytes)continue;
        const cached=readFileSync(path);
        if(valid(cached)){
          if(path!==dest)save(dest,cached);
          found=true;library.stats.cacheHits++;break;
        }
      }
      if(found)continue;
      const bytes=await get(file.path);library.stats.requests++;
      if(!valid(bytes))throw Error('公告标题年度分片校验失败 '+year);
      save(dest,bytes);
    }
    const next=Buffer.from(JSON.stringify({...index,datasets:[{...data,files}]}));
    if(!previous||!next.equals(readFileSync(pointer)))save(pointer,next);
    return library.stats;
  }finally{library.close();}
}

const referenceIds=['price-limits','share-capital-daily','margin-detail'] as const;
const referenceLimit=96*1024*1024;
const referencePaths=/^(?:margin\/margin-detail|reference\/(?:share_capital_daily|price_limits)\/20[0-9]{2})\.parquet$/;

/** The daily references are independent of event/notice coverage and never include the news corpus. */
export async function syncReferenceTables(root:string,get=readSupplementRemote){
  const library=supplementLibrary(root,get);
  try{
    const index=await library.manifest();
    const dir=join(root,'reference-days'),pointer=join(dir,'current.json');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const old=statSync(pointer,{throwIfNoEntry:false})?decodeSupplementIndex(readFileSync(pointer)):undefined;
    const selected=referenceIds.map(id=>{
      const d=index.datasets.find(item=>item.id===id);
      if(!d||!d.rows||d.dateColumn!=='date'||!DAY.test(d.from)||!DAY.test(d.to))throw Error('缺历史参考表 '+id);
      const from=Number(d.from.slice(0,4)),to=Number(d.to.slice(0,4));
      if(to-from>19||d.files.length!==(id==='margin-detail'?1:to-from+1))throw Error('参考表分片数量异常 '+id);
      const paths=d.files.map(f=>f.path).sort();
      for(const [i,path] of paths.entries()){
        const expected=id==='margin-detail'?'margin/margin-detail.parquet':
          'reference/'+(id==='price-limits'?'price_limits':'share_capital_daily')+'/'+(from+i)+'.parquet';
        if(path!==expected)throw Error('参考表路径不匹配 '+id);
      }
      if(d.files.some(f=>f.bytes<8||f.bytes>(id==='margin-detail'?referenceLimit:noticeLimit)))throw Error('参考表分片超限 '+id);
      const previous=old?.datasets.find(item=>item.id===id);
      if(previous&&(previous.from<d.from||previous.to>d.to))throw Error('参考表覆盖缩小 '+id);
      return d;
    });
    for(const d of selected)for(const f of d.files){
      const dest=join(dir,f.sha256+'.parquet');
      const valid=(body:Buffer)=>body.length===f.bytes&&sha(body)===f.sha256&&
        body.subarray(0,4).toString()==='PAR1'&&body.subarray(-4).toString()==='PAR1';
      let hit=false;
      for(const path of [dest,join(root,f.path)]){
        if(statSync(path,{throwIfNoEntry:false})?.size!==f.bytes)continue;
        const body=readFileSync(path);
        if(!valid(body))continue;
        if(path!==dest)save(dest,body);
        hit=true;library.stats.cacheHits++;break;
      }
      if(hit)continue;
      const body=await get(f.path);library.stats.requests++;
      if(!valid(body))throw Error('参考表校验失败 '+d.id);
      save(dest,body);
    }
    const body=Buffer.from(JSON.stringify({...index,datasets:selected}));
    if(!old||!body.equals(readFileSync(pointer)))save(pointer,body);
    return library.stats;
  }finally{library.close();}
}
