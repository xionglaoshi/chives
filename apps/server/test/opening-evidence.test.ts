import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { captureOpeningEvidence, readOpeningEvidence } from '../src/strategies/opening-evidence.js';
import { fixtureBook } from './fund-fixtures.js';

it('only archives fresh opening inputs, deduplicates them and rejects a partial or damaged final file',()=>{
  const directory=mkdtempSync(join(tmpdir(),'opening-evidence-'));
  const day='2026-12-10',stamps=join(directory,day),source='隔离测试';
  const at=new Date(day+'T09:31:00+08:00');
  const quote={code:'600010.SH',quote_time:day+'T09:30:55+08:00',price:10,
    prev_close:10,limit_up:11,limit_down:9,volume_shares:3000000,order_book:fixtureBook(10)};
  try{
    expect(readOpeningEvidence(directory,day)).toBeUndefined();
    mkdirSync(stamps);
    writeFileSync(join(stamps,'.unfinished.tmp'),'写入中');
    captureOpeningEvidence(directory,at,source,[
      {...quote,quote_time:day+'T09:29:59+08:00'},quote,{...quote,quote_time:day+'T09:31:01+08:00'},
    ]);
    captureOpeningEvidence(directory,at,source,[quote]);
    captureOpeningEvidence(directory,new Date(day+'T09:35:00+08:00'),source,[quote]);
    expect(readOpeningEvidence(directory,day)).toEqual([{at:at.toISOString(),source,quotes:[quote]}]);
    const [file]=readdirSync(stamps).filter(name=>name.endsWith('.json'));
    writeFileSync(join(stamps,file!),'truncated');
    expect(()=>readOpeningEvidence(directory,day)).toThrow(/摘要不符/);
    expect(()=>captureOpeningEvidence(directory,at,source,[quote])).toThrow();
    expect(readdirSync(stamps)).toHaveLength(2);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
