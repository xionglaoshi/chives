import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {FundMarketListings} from '../src/components/FundMarketListings';
import {jsonResponse} from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();localStorage.clear();});

it('keeps the purchase request id when the user retries a failed delivery',async()=>{
  vi.stubGlobal('prompt',vi.fn(()=> '3'));
  const onEnter=vi.fn();
  const orders:unknown[]=[];
  vi.stubGlobal('fetch',vi.fn(async(_input,init?:RequestInit)=>{
    if(!init?.body)return jsonResponse({status:'available',asOf:'2026-12-10T10:00:00Z',offers:[{
      offerId:'test',pricingVersion:'p1',releaseId:'release1',name:'寻势者',summary:'说明',amount:1000,
      source:{id:'breakout_fund',publisherId:'chives',release:'1.0.0'},
    }]});
    orders.push(JSON.parse(String(init.body)));
    if(orders.length===1)throw Error('连接中断，请重试原订单');
    return Response.json({id:'breakout_fund2'});
  }));
  render(<FundMarketListings onEnter={onEnter}/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看报价'}));
  expect(orders).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('本地名称（重名时填写 3～10 个汉字）'),{target:{value:'追势观察基金'}});
  fireEvent.click(screen.getByRole('button',{name:'确认领取'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'确认领取'}));
  await vi.waitFor(()=>expect(onEnter).toHaveBeenCalledWith('breakout_fund2'));
  expect(orders).toHaveLength(2);
  expect(orders[1]).toEqual(orders[0]);
});
