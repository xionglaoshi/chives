import { expect, it } from 'vitest';
import type { WaveDay, WaveStock } from '../src/api/protocol.js';
import { candidates } from '../src/strategies/fund.js';
import { applyWaveParameters, diagnoseWaveParameters } from '../src/strategies/wave-parameters.js';

it('filters entries and preserves exit evidence without changing the original wave snapshot',()=>{
  const stock=(code:string,volumeRatio:number|null,events:string[]):WaveStock=>({
    code,name:code,round:1,events,price:15,change:0,gap:0,volumeRatio,
  });
  const original:WaveDay={date:'2026-12-09',version:'v1',generated:'2026-12-09T16:00:00+08:00',
    coverage:{valid:4,expected:4,status:'complete'},picks:[],stocks:[
      stock('600000.SH',3,['启动']),stock('600001.SH',1,['优先级二确定']),
      stock('600002.SH',null,['启动']),stock('600003.SH',4,['启动','主升浪移出']),
    ]};
  const defaults=applyWaveParameters(original,{id:'sample_fund',nativeParameters:{minimumEntryVolumeRatio:0,minimumTrendScore:0}});
  const strict=applyWaveParameters(original,{id:'strict_fund',nativeParameters:{minimumEntryVolumeRatio:2,minimumTrendScore:0}});
  expect(candidates(defaults,[]).map(row=>row.code)).toEqual(candidates(original,[]).map(row=>row.code));
  expect(candidates(strict,[]).map(row=>row.code)).toEqual(['600000.SH']);
  expect(candidates(strict,[])[0]?.entryChecks).toContainEqual(expect.objectContaining({actual:3,threshold:2,passed:true}));
  const diagnostic=diagnoseWaveParameters(strict,['600001.SH','600002.SH','600003.SH']);
  expect(diagnostic.version).toBe('strict_fund-v1');
  expect(diagnostic.stocks.map(row=>row.conditionValues[0])).toEqual([[false,1,2],[null,null,2],[true,4,2]]);
  expect(diagnostic.stocks[2]?.events).toContain('主升浪移出');
  expect(original.stocks.every(row=>row.waveEntryAllowed===undefined)).toBe(true);
});
