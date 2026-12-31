import {describe,expect,it,vi} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {preparationPeriod,WorkbenchPreparation} from '../src/strategies/workbench-preparation.js';
import {scanSummary} from '../src/strategies/minute-session.js';
import type {WaveFund} from '../src/strategies/fund.js';
import type {FundStrategy} from '../src/strategies/catalog.js';

const day='2026-01-12',prior='2026-01-09',dates=[prior,day,'2026-01-14'];
const at=(hm:string,d=day)=>new Date(d+'T'+hm+':00+08:00');
describe('off-hours workbench preparation',()=>{
  it('keeps auction, both sessions and guard minutes free, including uncovered weekdays',()=>{
    for(const hm of ['09:14','09:15','09:30','11:30','12:59','13:00','15:00']){
      expect(preparationPeriod(at(hm),dates)).toBe('');
      expect(preparationPeriod(at(hm),[])).toBe('');
    }
    for(const hm of ['00:30','09:13','11:31','12:58','15:01'])expect(preparationPeriod(at(hm),dates)).toBeTruthy();
    expect(preparationPeriod(at('09:36','2026-01-13'),dates)).toContain('/rest');
    expect(preparationPeriod(at('09:36','2026-01-11'),[])).toContain('/rest');
  });
  it('coalesces reads, reuses the last matching snapshot on a trading restart and isolates rule versions',async()=>{
    const db=new Map<string,unknown>();
    let time=at('08:40'),version='one',revision=1;
    let settled=prior;
    const overview=vi.fn(()=>({series:[[settled,1000]]}));
    const report={id:'one',version,last:{date:prior,evidence:[],positions:[],pending:[]},trades:[]};
    const minute={date:day,minute:580,stocks:new Map([['600001.SH',{price:7,gain:4}]])};
    const account={usageIdentity:()=>({id:'owner',version}),running:true,workbenchRevision:()=>revision,
      workbenchContext:()=>({days:[{date:settled,equity:1000,omissions:[],gaps:[],corporateActions:[]}],minute}),workbenchSelection:()=>report,
      workbenchOverview:overview,workbenchDates:()=>({}),workbenchDistributions:()=>[]} as unknown as WaveFund;
    const spec={id:'test',reviewFocus:{metrics:{}}} as FundStrategy;
    const create=()=>new WorkbenchPreparation({now:()=>time,repo:'',data:'',daily:()=>'',reader:()=>()=>({date:settled,stocks:[]}),changed:vi.fn(),
      settings:{get:<T>(k:string)=>db.get(k) as T,set:(k,v)=>{db.set(k,structuredClone(v));}},
      desk:{dates,closedDates:()=>[settled]}});
    const w=create();
    await Promise.all([w.prepare(account,spec),w.prepare(account,spec)]);
    expect(overview).toHaveBeenCalledTimes(2);
    time=at('09:40');
    w.remember(account,{...spec,intraday:{version:'morning-v1',start:576,last:599}} as FundStrategy);
    const restart=create();
    await restart.prepare(account,spec);
    expect(overview).toHaveBeenCalledTimes(2);
    const read=()=>restart.read(account,spec,report).context;
    expect(read().prepared).toContain('08:40');
    expect(read().previous?.['600001.SH']?.minute).toBe(580);
    revision++;
    expect(w.view(account)).toBeUndefined();
    version='two';
    expect(read().prepared).toContain('尚无匹配');
    expect(read().previous).toEqual({});
    time=at('12:30');
    await restart.prepare(account,spec);
    expect(overview).toHaveBeenCalledTimes(4);
    expect(read().prepared).toContain('12:30');
    time=at('15:10');
    await restart.prepare(account,spec);
    await create().prepare(account,spec);
    expect(overview).toHaveBeenCalledTimes(4);
    settled=day;
    await restart.prepare(account,spec); // the calendar advanced, settlement did not
    expect(overview).toHaveBeenCalledTimes(4);
    report.last.date=day;
    await restart.prepare(account,spec);
    await restart.prepare(account,spec);
    expect(overview).toHaveBeenCalledTimes(6);
    expect(restart.read(account,spec,{...report,version:'other'}).context.prepared).toContain('尚无匹配');
    restart.stop();
  });
  it('distinguishes a late heartbeat from partial coverage, a completed empty scan and a confirmed event',()=>{
    const root=mkdtempSync(join(tmpdir(),'scan-'));
    try{
      const file=join(root,'session.json');
      const test=(decisions:number[],signal=false)=>{
        const body={date:day,decisions,events:signal?[{action:'signal',time:577}]:[],stream:{index:{873:1}}};
        writeFileSync(file,JSON.stringify({body,digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')}));
        return scanSummary(file,day,{start:576,last:578});
      };
      expect(test([])).toContain('14:33');
      expect(test([576,576,577])).toContain('覆盖 2/3');
      expect(test([576,577,578])).toContain('未记录完整买点');
      expect(test([576,577],true)).toContain('09:37 已记录策略信号');
      writeFileSync(file,'{}');
      expect(scanSummary(file,day,{start:576,last:578})).toBeUndefined();
    }finally{rmSync(root,{recursive:true,force:true});}
  });
});
