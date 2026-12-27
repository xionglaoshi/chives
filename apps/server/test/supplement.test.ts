import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decodeSupplementIndex,supplementLibrary,sessionTables,syncSessionTables} from '../src/strategies/supplement.js';

const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const pack=(body:Buffer,extra:Record<string,unknown>={})=>Buffer.from(JSON.stringify({schema:'chives-supplement-v1',through:'2026-12-24',
  datasets:[{id:'x',dateColumn:'date',from:'2023-12-25',to:'2026-12-24',rows:5,required:true,
    files:[{path:'x/a.parquet',bytes:body.length,sha256:sha(body)}]}],...extra}));

it('preflights coverage from the index and downloads only on sync, verifying sha256',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-supplement-'));
  const body=Buffer.from('hello-supplement');
  const index=pack(body);const calls:string[]=[];
  const lib=()=>supplementLibrary(dir,async file=>{calls.push(file);if(file==='index.json')return index;
    if(file==='x/a.parquet')return body;throw Error('404');});
  try{
    await lib().preflight(['2024-01-02','2026-12-24']);
    expect(calls).toEqual(['index.json']);
    await expect(lib().preflight(['2023-12-24'])).rejects.toThrow('覆盖');
    await expect(lib().preflight(['2026-12-25'])).rejects.toThrow('2026-12-24');
    expect(await lib().sync('x')).toBe(1);
    expect(calls.filter(c=>c==='x/a.parquet')).toHaveLength(1);
    expect(await lib().sync('x')).toBe(0);
    expect(calls.filter(c=>c==='x/a.parquet')).toHaveLength(1);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('rejects a corrupt or incomplete index instead of partially trusting it',()=>{
  expect(()=>decodeSupplementIndex(Buffer.from('not json'))).toThrow('补充数据索引无效');
  const good=JSON.parse(pack(Buffer.from('a')).toString());
  expect(()=>decodeSupplementIndex(Buffer.from(JSON.stringify({...good,schema:'wrong'})))).toThrow();
  expect(()=>decodeSupplementIndex(Buffer.from(JSON.stringify({...good,datasets:[{...good.datasets[0],files:[{...good.datasets[0].files[0],sha256:'x'}]}]})))).toThrow();
  expect(()=>decodeSupplementIndex(Buffer.from(JSON.stringify({...good,datasets:[{...good.datasets[0],files:[{...good.datasets[0].files[0],path:'../secret'}]}]})))).toThrow();
});

it('fails a download whose body does not match the index sha256',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-supplement-'));
  const index=pack(Buffer.from('expected'));
  try{
    const lib=supplementLibrary(dir,async file=>file==='index.json'?index:Buffer.from('tampered!'));
    await expect(lib.sync('x')).rejects.toThrow('校验失败');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('rejects AppleDouble entries, encoded paths and duplicate cache destinations',()=>{
  for(const path of ['reference/._2024.parquet','x/%2e%2e/y','index.json','a?b']){
    const idx=JSON.parse(pack(Buffer.from('x')).toString());
    idx.datasets[0].files[0].path=path;
    expect(()=>decodeSupplementIndex(Buffer.from(JSON.stringify(idx)))).toThrow('索引无效');
  }
  const idx=JSON.parse(pack(Buffer.from('x')).toString());
  idx.datasets[0].files.push(idx.datasets[0].files[0]);
  expect(()=>decodeSupplementIndex(Buffer.from(JSON.stringify(idx)))).toThrow('索引无效');
});

it('only publishes a complete research selection and preserves the previous one on a failed refresh',async()=>{
  const root=mkdtempSync(join(tmpdir(),'station-session-'));
  try{
    const pointer=join(root,'sessions','current.json');
    const sync=(tag:string,broken=false,to='2026-12-24')=>{
      const data=(path:string)=>Buffer.from('PAR1'+tag+path+'PAR1');
      const datasets=Object.entries(sessionTables).map(([id,path])=>({
        id,dateColumn:'date',from:'2024-01-02',to,rows:10,required:false,
        files:[{path,bytes:data(path).length,sha256:sha(data(path))}],
      }));
      return syncSessionTables(root,async path=>path==='index.json'?pack(Buffer.alloc(0),{datasets})
        :broken&&path===sessionTables['limit-up-events']?Buffer.from('bad'):data(path));
    };
    expect((await sync('a')).requests).toBe(5);
    const before=readFileSync(pointer);
    expect(decodeSupplementIndex(before).datasets).toHaveLength(4);
    expect((await sync('a')).requests).toBe(1);
    await expect(sync('b',true)).rejects.toThrow('校验失败');
    expect(readFileSync(pointer)).toEqual(before);
    await expect(sync('b',false,'2026-12-23')).rejects.toThrow('日期倒退');
    expect(readFileSync(pointer)).toEqual(before);
    await sync('b');
    expect(readFileSync(pointer)).not.toEqual(before);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('fetches title files only, reuses offline and preserves the last complete selection',async()=>{
 const {syncNoticeTables}=await import('../src/strategies/supplement.js');
 const {unlinkSync}=await import('node:fs');
 const dir=mkdtempSync(join(tmpdir(),'chives-title-'));
 const file=(year:number)=>'news-corpus/announcements/'+year+'.parquet';
 const body=(year:number)=>Buffer.from('PAR1'+year+'PAR1');
 const idx=(years:number[],rev=0)=>pack(Buffer.alloc(0),{datasets:[{
   id:'news-corpus',from:'2025-01-01',to:'2026-12-25',dateColumn:'date',required:true,rows:10,
   files:[...years.map(y=>({path:file(y),bytes:12,sha256:sha(body(y+rev))})),
     {path:'news-corpus/flash_news/2025/2025-01.parquet',bytes:1,sha256:'a'.repeat(64)}],
 }]});
 try{
   const calls:string[]=[];
   const get=async(p:string)=>{
     calls.push(p);
     if(p==='index.json')return idx([2025,2026]);
     if(p===file(2026))return body(2026);
     if(p===file(2025))return body(2025);
     throw Error('unexpected');
   };
   await syncNoticeTables(dir,get);
   expect(calls).toEqual(['index.json',file(2026),file(2025)]);
   expect((await syncNoticeTables(dir,async()=>{throw Error('offline');})).requests).toBe(0);
   const pointer=join(dir,'notices','current.json'),orig=readFileSync(pointer);
   unlinkSync(join(dir,'index.json'));
   await expect(syncNoticeTables(dir,async()=>idx([2026]))).rejects.toThrow('分片不完整');
   unlinkSync(join(dir,'index.json'));
   await expect(syncNoticeTables(dir,async p=>p==='index.json'?idx([2025,2026],2):body(9999))).rejects.toThrow('校验失败');
   expect(readFileSync(pointer)).toEqual(orig);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('pins the reference years, resumes cached files and keeps old pointers on failed refresh',async()=>{
 const {syncReferenceTables}=await import('../src/strategies/supplement.js');
 const {unlinkSync}=await import('node:fs');
 const dir=mkdtempSync(join(tmpdir(),'chives-reference-'));
 const paths=['reference/price_limits/2026.parquet','reference/share_capital_daily/2026.parquet','margin/margin-detail.parquet'];
 const ids=['price-limits','share-capital-daily','margin-detail'];
 const body=(path:string)=>Buffer.from('PAR1'+path+'PAR1');
 const meta=(path:string)=>({path,bytes:body(path).length,sha256:sha(body(path))});
 const datasets=ids.map((id,i)=>({id,dateColumn:'date',required:true,from:'2026-01-01',to:'2026-12-24',rows:1,files:[meta(paths[i]!)]}));
 const index=()=>pack(Buffer.alloc(0),{datasets});
 try{
  const calls:string[]=[];
  await syncReferenceTables(dir,async f=>{calls.push(f);return f==='index.json'?index():body(f);});
  expect(calls).toEqual(['index.json',...paths]);
  const pointer=join(dir,'reference-days','current.json'),saved=readFileSync(pointer);
  expect((await syncReferenceTables(dir,async()=>{throw Error('offline');})).requests).toBe(0);
  unlinkSync(join(dir,'index.json'));
  datasets[0]!.files[0]!.sha256='0'.repeat(64);
  await expect(syncReferenceTables(dir,async f=>f==='index.json'?index():body(f))).rejects.toThrow('校验失败');
  expect(readFileSync(pointer)).toEqual(saved);
  unlinkSync(join(dir,'index.json'));
  datasets[0]!.files=[meta('reference/price_limits/2025.parquet')];
  await expect(syncReferenceTables(dir,async()=>index())).rejects.toThrow('路径不匹配');
  expect(readFileSync(pointer)).toEqual(saved);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('adds a verified industry history without breaking the four-table session pointer',async()=>{
  const root=mkdtempSync(join(tmpdir(),'sw-session-'));
  try{
    const data=Buffer.from('PAR1testPAR1');
    const pointer=join(root,'sessions','current.json');
    const sync=(extra:string)=>syncSessionTables(root,async path=>{
      if(path!=='index.json')return data;
      const entries=Object.entries(sessionTables) as [string,string][];
      if(extra)entries.push(['sw-history',extra]);
      return pack(data,{datasets:entries.map(([id,path])=>({
        id,dateColumn:id==='sw-history'?'known':'date',from:'2024-01-02',to:'2026-12-25',
        rows:10,required:false,files:[{path,bytes:data.length,sha256:sha(data)}],
      }))});
    });
    await sync('reference/sw-history.parquet');
    const before=readFileSync(pointer);
    expect(decodeSupplementIndex(before).datasets).toHaveLength(4);
    expect(JSON.parse(before.toString()).industry.id).toBe('sw-history');
    await expect(sync('reference/sw-industry-daily.parquet')).rejects.toThrow('分片异常');
    await expect(sync('')).rejects.toThrow('覆盖缩小');
    expect(readFileSync(pointer)).toEqual(before);
  }finally{rmSync(root,{recursive:true,force:true});}
});
