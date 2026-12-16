import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FundBotInstall } from '../src/components/FundBotInstall';
import { jsonResponse } from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('previews before activation and preserves the request when retrying an ambiguous failure',async()=>{
  const requests:{url:string;body:unknown}[]=[];
  const pkg={id:'breakout_fund',name:'寻势者'};
  vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
    requests.push({url:String(url),body:JSON.parse(String(init?.body))});
    if(requests.length===1)return jsonResponse({...pkg,fullId:null,strategyTitle:'趋势突破',existing:false});
    if(requests.length===2)throw Error('连接中断');
    return jsonResponse({id:pkg.id});
  }));
  render(<FundBotInstall/>);
  fireEvent.click(screen.getByRole('button',{name:'创建基金 Bot'}));
  const file=new File([JSON.stringify(pkg)],'fund.json',{type:'application/json'});
  Object.defineProperty(file,'text',{value:async()=>JSON.stringify(pkg)});
  fireEvent.change(screen.getByLabelText('选择本机基金 Bot 包（JSON）'),{target:{files:[file]}});
  const preflight=screen.getByRole('button',{name:'预检'}) as HTMLButtonElement;
  await waitFor(()=>expect(preflight.disabled).toBe(false));
  expect(screen.queryByRole('button',{name:'创建并激活'})).toBeNull();
  fireEvent.click(preflight);
  const activate=await screen.findByRole('button',{name:'创建并激活'});
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toMatch(/\/fund-bot-install-preview$/);
  fireEvent.click(activate);
  expect((await screen.findByRole('alert')).textContent).toBe('连接中断');
  fireEvent.click(activate);
  expect((await screen.findByRole('link',{name:'打开工作台'})).getAttribute('href')).toBe('#/bot/breakout_fund');
  expect(requests.slice(1).map(row=>row.url)).toEqual(Array(2).fill('/api/settings/desk/fund-bot-install'));
  expect(requests.map(row=>row.body)).toEqual(Array(3).fill(requests[0]?.body));
});
