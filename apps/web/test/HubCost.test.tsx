import {cleanup,render,screen,fireEvent} from '@testing-library/react';
import {afterEach,it,expect} from 'vitest';
import {HubCost} from '../src/components/HubCost';
afterEach(cleanup);
const data={from:'2026-11-16',through:'2026-12-15',calls:10,measured:8,tokens:125000,quotes:51,scans:20};
it('只按用户单价估算已计量部分',()=>{
 render(<HubCost usage={data}/>);
 expect(screen.getByText(/2 次模型调用缺少用量/)).toBeTruthy();
 expect(screen.queryByText(/¥/)).toBeNull();
 fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'8'}});
 expect(screen.getByText('已计量部分估算 ¥1.0000')).toBeTruthy();
});
it('无回执和未授权时不显示零费用',()=>{
 const view=render(<HubCost usage={{...data,tokens:null,measured:0}}/>);
 expect(screen.getByText('未知')).toBeTruthy();
 expect(screen.queryByRole('spinbutton')).toBeNull();
 view.rerender(<HubCost/>);
 expect(screen.getByText(/无法估算费用/)).toBeTruthy();
});
