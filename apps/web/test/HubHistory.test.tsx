import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,it,expect} from 'vitest';
import {HubHistory} from '../src/components/HubHistory';
afterEach(cleanup);
it('按北京时间标记公开版本，显示参数差异，区分零胜率与无样本',()=>{
 const metrics={annualized:-.15,cumulativeReturn:-.15,maximumDrawdown:.2,completedSales:0,winRate:null};
 render(<HubHistory versions={[{version:'1.0.1',published_at:'2026-12-15T18:00:00Z',executor:'turtle',
  changes:[{key:'nativeParameters.watchFraction',before:.97,after:.98}],
  study:{from:'2025-01-01',through:'2025-12-31',effectiveDay:'2026-01-02',sessions:252,
   before:metrics,after:{...metrics,completedSales:12,winRate:0}}}]}/>);
 expect(screen.getByText('1.0.1 · 2026-12-16')).toBeTruthy();
 expect(screen.getByText(/观察线占突破线比例/)).toBeTruthy();
 expect(screen.getByText('—')).toBeTruthy();
 expect(screen.getByText('0.00%')).toBeTruthy();
 expect(screen.getByText(/不计入市场排名/)).toBeTruthy();
});
