// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {DataMarket,finishMarketLogin} from './DataMarket';

afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();});

function expectDirectory(){
  for(const name of ['可接入的第三方数据供应商（付费） 32','Chives已接入的免费数据来源 38']){
    expect(screen.getByRole('heading',{name})).toBeDefined();
  }
  expect(screen.queryByRole('heading',{name:'Chives 自带数据与工具'})).toBeNull();
  expect(screen.queryByRole('heading',{name:/出厂内置插件/})).toBeNull();
  expect(screen.getByRole('link',{name:'北京证券交易所'}).getAttribute('href')).toBe('https://www.bse.cn/');
  expect(screen.getByRole('link',{name:'东方财富-妙想'}).getAttribute('href')).toBe('https://miaoxiang.eastmoney.com/');
  expect(screen.getByText('香港交易所 · 披露易')).toBeDefined();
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

it('shows a check for added providers and opens connection management when clicked',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({connections:[
    {id:'ext_east',provider:'eastmoney-miaoxiang',source:'market',name:'东方财富',tools:[],enabled:true},
    {id:'ext_wind',provider:'wind',source:'market',name:'万得 Wind',tools:[],enabled:false},
  ]})));
  render(<DataMarket/>);
  const active=await screen.findByRole('button',{name:'管理 东方财富'});
  const paused=screen.getByRole('button',{name:'管理 万得 Wind'});
  for(const button of [active,paused]){
    expect(button.textContent).toBe('✓');
    expect(button.classList.contains('is-added')).toBe(true);
  }
  expect(paused.title).toContain('已停用');
  expect(screen.getByRole('button',{name:'接入 恒生聚源'}).textContent).toBe('+');
  const dialogPrototype=HTMLDialogElement.prototype;
  const showModal=Object.getOwnPropertyDescriptor(dialogPrototype,'showModal');
  const close=Object.getOwnPropertyDescriptor(dialogPrototype,'close');
  Object.defineProperty(dialogPrototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true;}});
  Object.defineProperty(dialogPrototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.open=false;}});
  try{
    fireEvent.click(active);
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.getByRole('button',{name:'停用'})).toBeDefined();
    fireEvent.click(screen.getByRole('button',{name:'测试连接'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('status')).toBeNull();
  }finally{
    if(showModal)Object.defineProperty(dialogPrototype,'showModal',showModal);
    else Reflect.deleteProperty(dialogPrototype,'showModal');
    if(close)Object.defineProperty(dialogPrototype,'close',close);
    else Reflect.deleteProperty(dialogPrototype,'close');
  }
});
