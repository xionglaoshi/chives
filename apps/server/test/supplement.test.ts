import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decodeSupplementIndex,supplementLibrary} from '../src/strategies/supplement.js';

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
