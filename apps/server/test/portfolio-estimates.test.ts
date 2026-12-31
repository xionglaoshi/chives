import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {PortfolioEstimates,type EstimateKind,type Stock} from '../src/dashboard/portfolio-estimates.js';
import {AwaitingClose,estimateEvidence} from '../src/dashboard/portfolio-evidence.js';

const day='2026-12-04',stock={code:'600519.SH',name:'样本'},code=stock.code;
let dir:string,clock:Date,enabled:boolean,allow:boolean,members:Stock[];
const answer=(k:EstimateKind,asOf:string)=>({code,asOf,basis:'测试公开证据',...(k==='value'?{low:80,high:100}:{score:0})});
const calc=vi.fn(async(_s:Stock,k:EstimateKind,d:string):Promise<unknown>=>answer(k,d));
const make=()=>new PortfolioEstimates({data:dir,now:()=>clock,closedDay:at=>+at>=Date.parse(day+'T15:00:00+08:00')?day:'2026-12-03',
  autoAllowed:()=>enabled,permitted:()=>allow,members:async()=>members,calculate:calc});
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'chives-role-value-'));clock=new Date(day+'T15:01:00+08:00');allow=enabled=true;members=[stock,stock];calc.mockClear();});
afterEach(()=>{rmSync(dir,{recursive:true,force:true});vi.unstubAllGlobals();});
it('starts empty, deduplicates both lists, calculates twice after close and persists both advisor estimates across restarts',async()=>{
 const service=make();expect(service.view(code)).toBeNull();
 clock=new Date(day+'T14:59:00+08:00');await service.tick();await service.idle();expect(calc).not.toHaveBeenCalled();
 clock=new Date(day+'T15:00:00+08:00');await service.tick();await service.idle();
 expect(calc).toHaveBeenCalledTimes(2);expect(service.view(code)).toMatchObject({low:80,high:100,score:0,value:{asOf:day,state:'done'},outlook:{asOf:day,state:'done'}});
 const file=join(dir,'user/portfolio/ai-estimates.json'),r=JSON.parse(readFileSync(file,'utf8')).stocks[code];
 expect(r.value.last.bot).toBe('advisor');expect(r.outlook.last.bot).toBe('advisor');
 const resumed=make();await resumed.tick();await resumed.idle();expect(calc).toHaveBeenCalledTimes(2);expect(resumed.view(code)).toEqual(service.view(code));
 clock=new Date('2026-12-05T16:00:00+08:00');await resumed.tick();await resumed.idle();expect(calc).toHaveBeenCalledTimes(2);
});
it('queues manual work when automatic analysis is off, coalesces duplicate clicks, rejects out-of-scope and invalid results and keeps the previous value',async()=>{
 enabled=false;const service=make();
 await service.tick();await service.idle();expect(calc).not.toHaveBeenCalled();
 service.request(code,'value');service.request(code,'value');await service.idle();expect(calc).toHaveBeenCalledTimes(1);
 expect(service.view(code)?.outlook).toBeNull();
 calc.mockResolvedValueOnce({...answer('value',day),low:120});service.request(code,'value');await service.idle();expect(service.view(code)).toMatchObject({low:80,value:{state:'error'}});
 calc.mockResolvedValueOnce({...answer('outlook',day),code:'000001.SZ'});service.request(code,'outlook');await service.idle();expect(service.view(code)).toMatchObject({score:null,outlook:{state:'error'}});
 allow=false;expect(()=>service.request(code,'outlook')).toThrow('岗位');allow=true;members=[];const calls=calc.mock.calls.length;
 service.request(code,'outlook');await service.idle();expect(calc.mock.calls.length).toBe(calls);
 service.forget(code);expect(make().view(code)).toBeNull();
});
it('recovers interrupted jobs without rerunning the successful role or interpreting missing data as neutral',async()=>{
 const s=make();s.request(code,'outlook');await s.idle();
 const file=join(dir,'user/portfolio/ai-estimates.json'),saved=JSON.parse(readFileSync(file,'utf8'));
 saved.stocks[code].value={stage:'working',day,at:clock.toISOString(),attempts:1,automatic:false};writeFileSync(file,JSON.stringify(saved));
 const restarted=make();await restarted.tick();await restarted.idle();expect(calc).toHaveBeenCalledTimes(2);
 expect(restarted.view(code)).toMatchObject({score:0,low:80});
});
it('requires matching fresh closed quotes and disclosed financials; excludes later reports',async()=>{
 const validBars=Array.from({length:24},(_,i)=>({time:'2026-11-'+String(i+1).padStart(2,'0'),close:20})).concat({time:day,close:22});
 const reply=(data:object,stale=false)=>Response.json({status:'ok',data:{code,...data},stale,as_of:day});
 const fetch=vi.fn().mockResolvedValueOnce(reply({bars:validBars},true)).mockResolvedValueOnce(reply({bars:validBars.slice(0,-1)}))
 .mockResolvedValueOnce(reply({bars:validBars})).mockResolvedValueOnce(reply({periods:[{report_date:'2026-09-30',announce_date:'2026-10-30',eps_yuan:2},{report_date:day,announce_date:'2026-12-05'}]})).mockResolvedValueOnce(reply({current:{date:day,pe_ttm:11}}));
 vi.stubGlobal('fetch',fetch);await expect(estimateEvidence('http://fixture',stock,'outlook',day)).rejects.toThrow('有效数据');
 await expect(estimateEvidence('http://fixture',stock,'outlook',day)).rejects.toThrow('收盘');
 expect(await estimateEvidence('http://fixture',stock,'value',day)).toMatchObject({asOf:day,periods:[{eps_yuan:2}],multiples:{current:{pe_ttm:11}}});
});

it('waits for late closing data beyond three probes without spending model attempts, even after restart',async()=>{
 const receipts:{title:string;detail:string}[]=[];
 const onReport=vi.fn();
 let ready=false,probes=0;
 const service=()=>new PortfolioEstimates({data:dir,now:()=>clock,closedDay:()=>day,
  autoAllowed:()=>true,permitted:()=>true,members:async()=>members,onResult:r=>receipts.push(r),onReport,
  calculate:async(s,k,d)=>{probes++;if(!ready)throw new AwaitingClose('收盘行情未到');return calc(s,k,d);}});
 const first=service();
 for(let i=0;i<4;i++){
   await first.tick();await first.idle();
   expect(first.view(code)?.value?.state).toBe('waiting');
   clock=new Date(+clock+15*60000);
 }
 expect(onReport).not.toHaveBeenCalled();
 expect(probes).toBe(8);expect(calc).not.toHaveBeenCalled();
 expect(receipts.at(-1)?.title).toContain('等待收盘行情');
 const restart=service();ready=true;
 await restart.tick();await restart.idle();expect(calc).toHaveBeenCalledTimes(2);
 expect(restart.latestAutomatic().every(row=>row.detail.includes('第 1 次'))).toBe(true);
 expect(restart.view(code)?.outlook?.state).toBe('done');
 expect(onReport).toHaveBeenCalledTimes(1);
 expect(onReport.mock.calls[0]?.[2]).toContain('后市预测');
 expect(onReport.mock.calls[0]?.[2]).toContain('合理股价');
});
