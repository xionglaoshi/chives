import {cleanup,render,screen,fireEvent} from '@testing-library/react';
import {it,expect,afterEach} from 'vitest';
import {HubRecords,type Day} from '../src/components/HubRecords';
afterEach(cleanup);
const first:Day={day:'2026-12-15',nav:.98,previousBenchmark:4000,benchmark:4040,positions:[],trades:[],rebalance:null};
it('includes day one for both curves and reports full-history drawdown',()=>{
 const {container}=render(<HubRecords days={[first]}/>);
 screen.getByText('区间收益 -2.00%');
 screen.getByText('中证全指全收益 +1.00%');
 screen.getByText('历史最大回撤 2.00%');
 const lines=container.querySelectorAll('polyline');
 expect(lines.length).toBe(2);
 expect(lines[0]!.getAttribute('points')!.split(' ')[0]).toBe(lines[1]!.getAttribute('points')!.split(' ')[0]);
 fireEvent.click(screen.getByText('近一年'));
 screen.getByText(/尚未满期/);
});
it('never assumes zero index return when the previous close is missing',()=>{
 render(<HubRecords days={[{...first,previousBenchmark:null}]}/>);
 screen.getByText('中证全指全收益 数据不全');
});
it('uses preceding year-end for a complete YTD period',()=>{
 render(<HubRecords days={[{...first,day:'2025-12-31',nav:1.2,benchmark:4000},{...first,day:'2026-01-05',nav:1.08,benchmark:4200}]}/>);
 fireEvent.click(screen.getByText('今年以来'));
 screen.getByText('区间收益 -10.00%');
 screen.getByText('中证全指全收益 +5.00%');
 screen.getByText('历史最大回撤 10.00%');
});
it('按最后一段同版净值归一，计入切换首日并同步基准，账户历史保持不变',()=>{
 const days=[{...first,inRelease:true},{...first,day:'2026-12-16',nav:1.2,benchmark:4100,inRelease:false},
  {...first,day:'2026-12-17',nav:1.14,benchmark:4141,inRelease:true}];
 render(<HubRecords days={days} release="1.1.0"/>);
 screen.getByText('区间收益 +14.00%');
 fireEvent.click(screen.getByText('本发行版 1.1.0'));
 screen.getByText('区间收益 -5.00%');
 screen.getByText('本版最大回撤 5.00%');
 screen.getByText('中证全指全收益 +1.00%');
 fireEvent.click(screen.getByText('账户连续业绩'));
 screen.getByText('净值 1.1400');
});
it('无签名绑定记录不能把账户业绩计入新版本',()=>{
 render(<HubRecords days={[first]} release="1.2.0"/>);
 fireEvent.click(screen.getByText('本发行版 1.2.0'));
 screen.getByText('本版暂无连续核验记录');
 expect(screen.queryByText('区间收益 -2.00%')).toBeNull();
});
it('分红确认与实付只统计一次，送转不增加现金',()=>{
 const action={code:'600001.SH',amount:1250,shares:0};
 render(<HubRecords days={[{...first,actions:[{...action,stage:'confirmed'}]},
 {...first,day:'2026-12-16',assets:110000,cash:50000,due:1000,actions:[
 {...action,stage:'paid'},{...action,stage:'shares-pending',amount:0,shares:20}]}]}/>);
 screen.getByText('590.00');
 screen.getByText('500.00');
 screen.getByText('10.00');
 fireEvent.click(screen.getByText('分红送转'));
 screen.getByText(/累计到账 12.50 元/);
 screen.getByText('确认应收 600001.SH · 12.50 元');
 screen.getByText('现金到账 600001.SH · 12.50 元');
 screen.getByText('送转待流通 600001.SH · 20 股');
});
it('旧结算缺权益时不展示虚假零收入',()=>{
 render(<HubRecords days={[first]}/>);
 fireEvent.click(screen.getByText('分红送转'));
 screen.getByText(/暂不合计/);
 expect(screen.queryByText(/累计到账 0[.]00 元/)).toBeNull();
});
it('收息榜近一年不重复计入起点收盘日红利',()=>{
 const paid={stage:'paid' as const,amount:1200,code:'600001.SH',shares:0};
 render(<HubRecords days={[{...first,day:'2025-12-15',actions:[paid]},{...first,actions:[paid]}]}/>);
 fireEvent.click(screen.getByText('分红送转'));
 screen.getByText('近一年到账 12.00 元 · 公开核验期累计到账 24.00 元');
});
