import {expect,it} from 'vitest';
import {coverage,sampleAudit} from '../src/ideas/coverage.js';

it('does not treat subsequent filings or current index membership as signal-time data',()=>{
 const method={role:'作者',kind:'选股',quote:'按修订后年报净利润排名，取当前行业成分股并排除退市股票'};
 expect(coverage({claims:[method]})).toEqual([
   expect.stringContaining('后续修订'),expect.stringContaining('当日归属'),expect.stringContaining('后来退市')]);
 expect(coverage({claims:[{...method,withdrawn:true}]})).toEqual([]);
 expect(coverage({claims:[{...method,quote:'只关注突破前二十日最高价的股票'}]})).toEqual([]);
});

it('reports a denominator even when no signal can be established',()=>{
 const report=sampleAudit([{code:'600228.SH',reason:'缺少历史数据',suspended:true,close:null}],[]);
 expect(report).toMatchObject({gaps:1,suspended:1,unknown:1,unquoted:['600228.SH'],
   groups:{all:{days:0,worst:null,equalDay:null,lower:null,upper:null}}});
});
