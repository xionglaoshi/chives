import {expect,it,vi} from 'vitest';
import {gzipSync} from 'node:zlib';
import {FundStrategyScan} from '../src/strategies/catalog.js';

it('refreshes shared scans and diagnostics exactly at the Beijing close',async()=>{
 const day='2026-12-21';
 const scan=new FundStrategyScan('unused','unused');
 let calls=0;
 // Keep the actual batch cache, decompression and usage accounting.
 Object.defineProperty(scan,'withWaveSnapshot',{value:async(_:string,date:string,id?:string)=>{
   const result={date,version:String(++calls)};
   return {stdout:id?JSON.stringify(result):gzipSync(JSON.stringify({turtle:result}))};
 }});
 const usage:string[]=[];
 const read=()=>scan.load('turtle',day,undefined,id=>usage.push(id));
 const diagnose=()=>scan.diagnose('turtle',day,['600519.SH']);
 vi.useFakeTimers();
 try{
   vi.setSystemTime(new Date(day+'T14:59:59+08:00'));
   const before=await read(),prior=await diagnose();
   expect(await read()).toBe(before);
   expect(await diagnose()).toBe(prior);
   vi.setSystemTime(new Date(day+'T15:00:00+08:00'));
   const [first,second]=await Promise.all([read(),read()]);
   expect(first).not.toBe(before);
   expect(first).toBe(second);
   expect(await diagnose()).not.toBe(prior);
   expect(usage[0]).toBe(usage[1]);
   expect(usage[2]).not.toBe(usage[0]);
   expect(usage[2]).toBe(usage[3]);
   expect(calls).toBe(4);
 }finally{vi.useRealTimers();}
});
