import {expect,it} from 'vitest';
import {assertFixedLimits,executionPolicy} from '../src/api/execution.js';

it('protects fixed risk limits across edits including removals and zero thresholds',()=>{
 const base=executionPolicy.parse({fixedAllocationPct:8,maxSinglePct:10,maxTotalPct:30,maxPositions:3,
   allowCodes:['600050.SH','600519.SH'],excludeCodes:['000001.SZ'],maxOpenGapPct:0,
   maxSectorPct:20,minVolumeRatio:1,lossCooldownSessions:3,stopLossPct:5,buyWeekdays:[1,2]});
 for(const key of Object.keys(base)){
   expect(()=>assertFixedLimits(base,{...base,[key]:undefined})).toThrow('固定版本');
 }
 for(const patch of [{allowCodes:['000333.SZ']},{excludeCodes:['000002.SZ']},{maxSectorPct:21},
   {stopLossPct:6},{minVolumeRatio:0},{lossCooldownSessions:2},{maxOpenGapPct:1},{buyWeekdays:[1,3]}]){
   expect(()=>assertFixedLimits(base,executionPolicy.parse({...base,...patch}))).toThrow('固定版本');
 }
 assertFixedLimits(base,executionPolicy.parse({...base,allowCodes:['600050.SH'],excludeCodes:['000001.SZ','000002.SZ'],
   maxSectorPct:19,lossCooldownSessions:4,buyWeekdays:[2],maxOpenGapPct:-1}));
 assertFixedLimits({...base,fixedAllocationPct:undefined},undefined);
});
