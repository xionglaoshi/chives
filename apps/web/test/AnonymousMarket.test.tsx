import {fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PublicMarket} from '../src/components/PublicMarket';
import {jsonResponse} from './testUtils';

afterEach(()=>vi.unstubAllGlobals());

it.each([true,false])('reads public records without a local identity or login (race=%s)',async race=>{
  const prefix='/api/chivesmcp/market/';
  const path=prefix+(race?'rankings':'site-page?q=&limit=100&sort=annual');
  const request=vi.fn<(url:string,opts?:RequestInit)=>Promise<Response>>(async url=>{
    if(url===prefix+'status')throw Error('local identity unavailable');
    return jsonResponse({cursor:1,bots:[],offline:false});
  });
  vi.stubGlobal('fetch',request);
  render(<PublicMarket race={race} enter={vi.fn()}/>);
  expect(await screen.findByText(/还没有公开记录/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('form')).toBeNull();
  expect(request.mock.calls.map(([url])=>url).sort()).toEqual([prefix+'status',path,...(race?[]:[path+'&cache=only'])].sort());
  for(const [,options] of request.mock.calls)expect(options).toMatchObject({cache:'no-store'});
  if(race){
    const hits=screen.getByRole('button',{name:'持仓命中涨停数'});
    fireEvent.click(hits);
    expect(hits.getAttribute('aria-pressed')).toBe('true');
    expect(request).toHaveBeenCalledTimes(2);
  }else{
    expect(screen.getByRole('button',{name:'创建基金 Bot'})).toBeTruthy();
  }
});

it('keeps anonymous refresh available after the local market loses connectivity',async()=>{
  let online=false;
  const request=vi.fn(async (url:string)=>{
    if(url.endsWith('/status'))return jsonResponse({uid:'viewer'});
    if(!online&&url.includes('site-page'))return jsonResponse({message:'暂时离线'},503);
    return jsonResponse({cursor:2,bots:[],offline:true,cachedAt:'2026-12-18T02:11:00Z'});
  });
  vi.stubGlobal('fetch',request);
  render(<PublicMarket race={false} enter={vi.fn()}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('暂时离线');
  online=true;fireEvent.click(screen.getByRole('button',{name:'刷新'}));
  expect(await screen.findByText(/当前显示本机缓存/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(request).toHaveBeenCalledWith(expect.stringContaining('/api/chivesmcp/market/site-page?'),expect.objectContaining({cache:'no-store'}));
});
