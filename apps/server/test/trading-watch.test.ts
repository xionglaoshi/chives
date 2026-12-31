import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TradingWatch,checkTradingInputs} from '../src/strategies/trading-watch.js';
import {BackgroundService} from '../src/settings/background-services.js';

const paths:string[]=[];
afterEach(()=>{vi.unstubAllGlobals();for(const p of paths.splice(0))rmSync(p,{force:true,recursive:true});});
const start=Date.parse('2026-12-31T09:23:00+08:00')/1000;
function setup(){
  const dir=mkdtempSync(join(tmpdir(),'trade-guard-'));
  paths.push(dir);
  let cursor:string|null=null;
  const wake=vi.fn(),alert=vi.fn((key:string)=>{cursor=key;});
  const testInputs=vi.fn(async()=>({common:'',minute:'参考资料待核'}));
  const watch=new TradingWatch(dir,{prior:()=> '2026-12-30',wake,alert,cursor:()=>cursor,testInputs,
    collect:()=>[false,true].map(minute=>({id:minute?'fast':'daily',name:'模拟',minute,blocked:'',problem:'',
      observed:start-90,enabled:true,risk:false,lastEntry:599,opening:false,settled:false}))});
  function report(stage:string,at:number,pid=process.pid){
    writeFileSync(join(dir,'trading-guard.json'),JSON.stringify({stage,at,pid,accounts:{daily:{issue:true,label:'未更新'}},
      events:[{key:'first',text:'行情缺失'},{key:'second',text:'已恢复'}]}));
  }
  const pulse=()=>JSON.parse(readFileSync(join(dir,'trading-pulse.json'),'utf8'));
  return {watch,wake,alert,testInputs,report,pulse};
}
it('checks inputs once across accounts, isolates minute-only faults and does not repeat notices',async()=>{
  const {watch,wake,report,pulse,testInputs,alert}=setup();
  report('盘前',start);
  watch.poll(start);
  expect(pulse().accounts[1].preparing).toBe(true);
  await new Promise(resolve=>setImmediate(resolve));
  watch.poll(start+5);
  expect(pulse().accounts.map((r:{blocked:string})=>r.blocked)).toEqual(['','参考资料待核']);
  expect(testInputs).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledTimes(2);
  expect(wake).toHaveBeenCalledTimes(1);
  report('午休',start+60);
  watch.poll(start+60);
  expect(pulse().at).toBe(start+5);
  expect(watch.status(start+120)).toBeUndefined();
});
it('ignores previous pid and advances only an overdue timer',()=>{
  const {watch,report,wake,alert,pulse}=setup();
  report('上午',start,process.pid+1);
  watch.poll(start);
  expect(wake).not.toHaveBeenCalled();
  expect(pulse().accounts[0].observed).toBe(start-90);
  expect(alert).not.toHaveBeenCalled();
  report('上午',start);
  for(const s of [0,5,10,15,20])watch.poll(start+s);
  expect(wake).toHaveBeenCalledTimes(2);
  expect(alert).toHaveBeenCalledTimes(2);
});
it('rejects an old quote and a missing gateway without calling a live provider',async()=>{
  const request=vi.fn(async()=>Response.json({status:'ok',data:{quotes:[{code:'000300.SH',quote_time:'2025-03-01T08:00:00Z',price:5000}]}}));
  vi.stubGlobal('fetch',request);
  const probe=()=>checkTradingInputs('/unused','http://localhost','2026-12-31','2026-12-30',false);
  expect((await probe()).common).toMatch(/日期/);
  request.mockRejectedValueOnce(Error('offline'));
  expect((await probe()).common).toMatch(/行情源/);
});
it('wakes a real scheduler child without ever running two operations together',async()=>{
  let release!:()=>void;
  const work=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;}));
  const service=new BackgroundService(fileURLToPath(new URL('../../../',import.meta.url)),'test-trade',60_000,work);
  service.start(60_000);
  try{
    await vi.waitFor(()=>expect(service.state).toBe('running'));
    service.wake();service.wake();
    await vi.waitFor(()=>expect(work).toHaveBeenCalledTimes(1));
    service.wake();release();
    await vi.waitFor(()=>expect(service.busySince).toBe(0));
    expect(work).toHaveBeenCalledTimes(1);
    service.wake();
    await vi.waitFor(()=>expect(work).toHaveBeenCalledTimes(2));
  }finally{release?.();await service.stop();}
});
