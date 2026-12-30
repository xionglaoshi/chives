// @vitest-environment jsdom
import {cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {HubRecords,type Day} from './HubRecords';

afterEach(cleanup);
function day(day:string,nav:number,benchmark?:number):Day{
 return {day,nav,benchmark:benchmark??null,positions:[],trades:[],rebalance:null};
}
it('keeps first-day profit and rebases both lines on prior year end',()=>{
 const app=render(<HubRecords days={[{...day('2025-12-31',1.1,4000),previousBenchmark:3750},day('2026-01-05',.99,4200)]}/>);
 expect(app.getByText('区间收益 -1.00%')).toBeTruthy();
 expect(app.getByText('中证全指全收益 +12.00%')).toBeTruthy();
 expect(app.container.querySelectorAll('polyline')).toHaveLength(2);
 fireEvent.click(app.getByText('今年以来'));
 expect(app.getByText('中证全指全收益 +5.00%')).toBeTruthy();
 expect(app.getByText('区间收益 -10.00%')).toBeTruthy();
});
it('renders a loss on one day, avoids fabricated benchmark and reports empty holdings',()=>{
 const app=render(<HubRecords days={[day('2026-01-09',.98)]}/>);
 expect(app.getByText('区间收益 -2.00%')).toBeTruthy();
 expect(app.getByText('中证全指全收益 数据不全')).toBeTruthy();
 expect(app.getByText('当前空仓')).toBeTruthy();
});
it('displays settled executions and net changes in shares without displaying unfilled orders',()=>{
 const d=day('2026-01-09',1);
 const trade={code:'600001.SH',side:'买入',price:10,shares:200,fee:510,at:'09:30',status:'成交'};
 d.trades=[trade,{...trade,code:'600005.SH',shares:0}];
 d.rebalance={before:{A:100,B:100,C:200},after:{B:200,C:100,'600001.SH':200}};
 const app=render(<HubRecords days={[d]}/>);
 fireEvent.click(app.getByText('历史成交'));
 expect(app.getByText(/费用 5.10 元/)).toBeTruthy();
 expect(app.queryByText(/600005/)).toBeNull();
 fireEvent.click(app.getByText('历史调仓'));
 for(const row of ['建仓 600001.SH · 0 → 200 股','清仓 A · 100 → 0 股','加仓 B · 100 → 200 股','减仓 C · 200 → 100 股'])
  expect(app.getByText(row)).toBeTruthy();
});
it('shows per-share cost including fees beside the closing price',()=>{
 const d=day('2026-01-09',1,4000);
 d.positions=[{code:'600001.SH',shares:200,cost:2006,close:11}];
 const app=render(<HubRecords days={[d]}/>);
 expect(app.getByText('10.03')).toBeTruthy();
 expect(app.getByText('2200.00')).toBeTruthy();
});
