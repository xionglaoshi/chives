import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WaveDay, WaveStock } from '../src/api/protocol.js';
import { WaveFund } from '../src/strategies/fund.js';
import { reviewFscorePosition } from '../src/strategies/operating-rules.js';

it('reviews a retained position at each anniversary only with verified F-Score and industry PB', () => {
  const position = { bought: '2025-12-09' };
  const stock:WaveStock = {code:'000100.SZ',name:'TCL科技',round:1,events:[],price:5,change:null,gap:null,volumeRatio:null,
    evidence:{fscore:8,netAssets:1000,pbSectorPct:.3}};
  expect(reviewFscorePosition('2026-12-08',stock,position)).toBeUndefined();
  expect(reviewFscorePosition('2026-12-09',stock,position)).toBe('保留');
  expect(reviewFscorePosition('2026-12-10',stock,{...position,fscoreReviewedAt:'2026-12-09'})).toBeUndefined();
  expect(reviewFscorePosition('2027-12-09',stock,{...position,fscoreReviewedAt:'2026-12-09'})).toBe('保留');
  expect(reviewFscorePosition('2026-12-09',{...stock,evidence:{...stock.evidence,fscore:7}},position)).toBe('退出');
  expect(reviewFscorePosition('2026-12-09',{...stock,evidence:{...stock.evidence,pbSectorPct:.31}},position)).toBe('退出');
  expect(reviewFscorePosition('2026-12-09',{...stock,evidence:{...stock.evidence,fscore:null}},position)).toBeUndefined();
});

it('records the annual review once and queues an exit through the normal settlement path', async () => {
  const dir=mkdtempSync(join(tmpdir(),'fscore-review-'));
  const dates=['2025-12-08','2025-12-09','2026-12-08','2026-12-09'];
  const code='000100.SZ';
  try {
    const daily=join(dir,'daily.db');
    const db=new DatabaseSync(daily);
    db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume INTEGER)');
    for(const date of dates)db.prepare('INSERT INTO bars VALUES(?,?,10,1,500000)').run(code,date);
    db.close();
    const load=async(date:string):Promise<WaveDay>=>({date,generated:date,version:'fscore-v1',picks:[],
      coverage:{expected:1,valid:1,status:'complete'},stocks:[{code,name:'隔离验证样本',round:1,price:10,change:0,gap:0,volumeRatio:1,
        events:date===dates[0]?['可买入']:[],evidence:{fscore:date===dates[3]?7:8,pbSectorPct:.2,netAssets:1000,factor:1}}]});
    let fund=new WaveFund('',dir,'fscore_fund','fscore');
    fund.change('clone',new Date(dates[0]+'T12:00:00+08:00'));
    const tick=async(date:string,time:string)=>{
      const moment=new Date(date+'T'+time+':00+08:00');
      await fund.tick(()=>moment,dates,load,daily,async()=>[{code,price:10,prev_close:10,limit_up:11,limit_down:9,
          volume_shares:500000,quote_time:moment.toISOString(),
          order_book:{bids:[{price:10,shares:500000}],asks:[{price:10,shares:500000}]}}],
        async({candidates})=>candidates.map(candidate=>({code:candidate.code,budget:10000,reason:'隔离验收'})));
    };
    await tick(dates[0]!,'16:00');
    await tick(dates[1]!,'09:31');
    expect(fund.report().last?.positions).toHaveLength(1);
    await tick(dates[1]!,'16:00');
    await tick(dates[2]!,'16:00');
    expect(fund.report().last?.pending).toEqual([]);
    await tick(dates[3]!,'16:00');
    fund=new WaveFund('',dir,'fscore_fund','fscore');
    expect(fund.report().last?.positions[0]?.fscoreReviewedAt).toBe(dates[3]);
    expect(fund.report().last?.pending).toMatchObject([{code,side:'卖出',reason:'持仓一年复核未达入选条件'}]);
    expect(fund.report().last?.review).toContain('隔离验证样本 持仓一年复核 · 退出');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
