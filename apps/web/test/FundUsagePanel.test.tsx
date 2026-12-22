import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {FundUsagePanel} from '../src/components/FundUsagePanel';
import {jsonResponse} from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('loads usage and saves daily and monthly call limits independently',async()=>{
  const posted:unknown[]=[];
  vi.stubGlobal('fetch',vi.fn(async(_input,init?:RequestInit)=>{
    const budget=init?.body?JSON.parse(String(init.body)):{enabled:true,dailyCalls:null,monthlyCalls:null};
    if(init?.body)posted.push(budget);
    return jsonResponse({budget,calls:{daily:1,monthly:3},estimatedFee:null,events:[]});
  }));
  render(<FundUsagePanel botId="volume_fund2"/>);
  const summary=screen.getByText('后台用量与预算');
  const details=summary.closest('details')!;
  details.open=true;
  fireEvent(details,new Event('toggle',{bubbles:true}));
  await screen.findByText('自动模型调用今日 1 次，本月 3 次。');
  fireEvent.change(screen.getByLabelText('每天最多调用'),{target:{value:'0'}});
  fireEvent.change(screen.getByLabelText('每月最多调用'),{target:{value:'5'}});
  fireEvent.click(screen.getByRole('button',{name:'保存预算'}));
  await screen.findByText('模型调用预算已保存');
  expect(posted).toEqual([{enabled:true,dailyCalls:0,monthlyCalls:5}]);
});
