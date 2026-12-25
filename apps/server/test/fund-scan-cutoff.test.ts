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

it('pins the most recent closed session to trial start and caps earlier days at Beijing midnight',async()=>{
 const {creationScanCutoff}=await import('../src/strategies/creation-history.js');
 const started=new Date('2026-12-24T16:20:18.500+08:00');
 expect(creationScanCutoff('2026-12-24',started)).toEqual(started);
 expect(creationScanCutoff('2026-12-23',started)).toEqual(new Date('2026-12-23T23:59:59+08:00'));
 expect(()=>creationScanCutoff('2026-12-25',started)).toThrow('尚未收盘');
 expect(()=>creationScanCutoff('2026-12-24',new Date('2026-12-24T14:59:59+08:00'))).toThrow('尚未收盘');
});
