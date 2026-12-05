import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Entry={path:string;sha256:string};
export type Catalog={schema:2;publishedAt:string;files:Entry[]};
type StockProfile={code:string;name?:string;asOf?:string;analysis?:string;publicOperationAdvice?:string};
type Release={stockProfiles:Record<string,StockProfile>;publishedAt:string};
export const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export function parseCatalog(bytes:Buffer):Catalog{
  const c=JSON.parse(bytes.toString('utf8'));
  if(c?.schema!==2||typeof c.publishedAt!=='string'||!Array.isArray(c.files)||c.files.length>20000||
     c.files.some((f:Entry)=>!f||typeof f.path!=='string'||!/^[a-z][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(f.path)||
       (f.path.startsWith('stocks/')&&!/^stocks\/\d{6}\.(SH|SZ|BJ)\.json$/.test(f.path))||
       typeof f.sha256!=='string'||!/^[a-f0-9]{64}$/.test(f.sha256))||new Set(c.files.map((f:Entry)=>f.path.toLowerCase())).size!==c.files.length)
    throw Error('特色数据清单无效');
  return c;
}
export function parseObject(entry:Entry,bytes:Buffer,installed=false){
  if(digest(bytes)!==entry.sha256)throw Error('特色数据校验失败 '+entry.path);
  const o=JSON.parse(bytes.toString('utf8')),id=entry.path.split('/')[1]!.slice(0,-5);
  if(!o||typeof o!=='object')throw Error('特色数据格式错误');
  if(entry.path.startsWith('rankings/'))throw Error('机会榜单条目不能随仓库发布');
  // Old installations may still contain legacy public valuations. Do not expose them to Bots.
  if(installed&&entry.path.startsWith('stocks/'))delete o.valuation;
  if(entry.path.startsWith('stocks/')&&(o.code!==id||Object.keys(o).some(k=>!['code','name','asOf','analysis','publicOperationAdvice','strategy'].includes(k))||
     Object.values(o).some(v=>typeof v!=='string'&&v!==null)))throw Error('个股公共档案仅可包含公开研究及公开操作建议');
  if (entry.path.startsWith('stocks/')) {
    // Retain support for published archives signed before the field was renamed.
    if (!Object.hasOwn(o, 'publicOperationAdvice') && Object.hasOwn(o, 'strategy')) {
      o.publicOperationAdvice = o.strategy;
    }
    delete o.strategy;
  }
  return {id,o};
}
async function load(dir:string):Promise<Release|null>{
  let bytes;try{bytes=await readFile(join(dir,'catalog.json'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
  const c=parseCatalog(bytes),r:Release={publishedAt:c.publishedAt,stockProfiles:{}};
  const files=c.files.filter(f=>!f.path.startsWith('rankings/')); // Ignore legacy shipped rows on upgrades.
  for(let i=0;i<files.length;i+=24){
    const objects=await Promise.all(files.slice(i,i+24).map(async f=>({f,...parseObject(f,await readFile(join(dir,f.path)),true)})));
    for(const {f,id,o} of objects){
      if(f.path.startsWith('stocks/'))r.stockProfiles[id]=o;
    }
  }
  return r;
}
// Serving a page and running a Bot never contact a distribution endpoint.
export function featureDataService(sources:{bundled:string;local:string}){
  let official:Release|null=null,local:Release|null=null,at=0,pending:Promise<void>|undefined;
  let invalidOfficial=false;
  async function refresh(){
    [official,local]=await Promise.all([load(sources.bundled).then(r=>{invalidOfficial=false;return r;}).catch(()=>{invalidOfficial=true;return official;}),
      load(sources.local).catch(()=>local)]);
    at=Date.now();
  }
  return {async read(force=false){
    if(force||Date.now()-at>=60_000)await (pending??=refresh().finally(()=>{pending=undefined;}));
    if(!official&&(invalidOfficial||!local))return null;
    return {stockProfiles:{...local?.stockProfiles,...official?.stockProfiles}};
  }};
}
