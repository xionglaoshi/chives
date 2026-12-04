// @vitest-environment jsdom
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {DataMarket,finishMarketLogin} from './DataMarket';

afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();});

function expectDirectory(){
  for(const name of ['第三方数据供应商 26','出厂内置插件 7','免费数据来源 14']){
    expect(screen.getByRole('heading',{name})).toBeDefined();
  }
  expect(screen.getByRole('heading',{name:'Firecrawl 网页与数据检索'})).toBeDefined();
}

it('renders every catalog section before the status request resolves',()=>{
  vi.stubGlobal('fetch',vi.fn(()=>new Promise(()=>{})));
  render(<DataMarket/>);
  expectDirectory();
  expect((screen.getByRole('button',{name:'接入 万得 Wind'}) as HTMLButtonElement).disabled).toBe(true);
});

it('remains readable with an older server that omits the plugins array',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({providers:[],connections:[],approvedOnly:false})));
  render(<DataMarket/>);
  await waitFor(()=>expect((screen.getByRole('button',{name:'＋ 手动接入'}) as HTMLButtonElement).disabled).toBe(false));
  expectDirectory();
});

it('keeps the catalog visible when the status endpoint fails',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('连接中断');}));
  render(<DataMarket/>);
  expect(await screen.findByRole('button',{name:'重试'})).toBeDefined();
  expectDirectory();
});

it('discards a broken provider callback so the application can start',async()=>{
  sessionStorage.setItem('chives.market.callback','{');
  await finishMarketLogin();
  expect(sessionStorage.getItem('chives.market.callback')).toBeNull();
});
