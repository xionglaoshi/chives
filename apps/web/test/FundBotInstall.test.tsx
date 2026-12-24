import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FundBotInstall } from '../src/components/FundBotInstall';
import { jsonResponse } from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('previews before activation and preserves the request when retrying an ambiguous failure',async()=>{
  vi.stubGlobal('prompt',vi.fn(()=> '3'));
  const requests:{url:string;body:unknown}[]=[];
  const pkg={id:'breakout_fund',name:'寻势者'};
  vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
    if(String(url).endsWith('/automation'))return jsonResponse([{bot:'*',budget:{enabled:false}}]);
    if(String(url).endsWith('/availability'))return jsonResponse({name:'Codex',pull:false});
    requests.push({url:String(url),body:JSON.parse(String(init?.body))});
    if(requests.length===1)return jsonResponse({...pkg,fullId:null,strategyTitle:'趋势突破',existing:false});
    if(requests.length===2)throw Error('连接中断');
    return Response.json({id:pkg.id});
  }));
  render(<FundBotInstall/>);
  const file=new File([JSON.stringify(pkg)],'fund.json',{type:'application/json'});
  Object.defineProperty(file,'text',{value:async()=>JSON.stringify(pkg)});
  fireEvent.change(screen.getByLabelText('选择本机基金 Bot 包（JSON）'),{target:{files:[file]}});
  expect(await screen.findByText(/全部 Bot 已暂停自动运行/)).toBeTruthy();
  const preflight=await screen.findByRole('button',{name:'预检'}) as HTMLButtonElement;
  await waitFor(()=>expect(preflight.disabled).toBe(false));
  expect(screen.queryByRole('button',{name:'创建并公开'})).toBeNull();
  fireEvent.click(preflight);
  const activate=await screen.findByRole('button',{name:'创建并公开'});
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toMatch(/\/fund-bot-install-preview$/);
  fireEvent.click(activate);
  expect((await screen.findByRole('alert')).textContent).toBe('连接中断');
  fireEvent.click(activate);
  expect((await screen.findByRole('link',{name:'打开工作台'})).getAttribute('href')).toBe('#/bot/breakout_fund');
  expect(requests.slice(1).map(row=>row.url)).toEqual(Array(2).fill('/api/settings/desk/fund-bot-install'));
  expect(requests.map(row=>row.body)).toEqual(Array(3).fill(requests[0]?.body));
});

it('only accepts the four draft inputs and never an action parameter',async()=>{
  const {trendDraft}=await import('../src/components/trendPackage');
  const link='#/settings?tab=strategies&create=fund&name=寻势者&entry=15&exit=9&days=28';
  expect(trendDraft(encodeURI(link))).toEqual({name:'寻势者',entry:'15',exit:'9',days:'28'});
  for(const value of [link+'&publish=1',link.replace('15','121'),link.replace('9','0'),
    link.replace('寻势者','%GG'),link.replace('寻势者','两个'),'https://example.invalid/'+link]){
    expect(trendDraft(value)).toBeUndefined();
  }
});

it('documents the common entry filters and the configured volume window in new public packages',async()=>{
  const {trendPackage,trendPool}=await import('../src/components/trendPackage');
  const pkg=trendPackage('逐浪者',17,8,26,'abc12345');
  expect(pkg.guide).toContain(trendPool);
  expect(pkg.guide).toContain('前 17 根有效日线的平均成交量');
  expect(pkg.strategy.mechanical.metrics.activity.sessions).toBe(17);
  expect(trendPool).toContain('60 根有效日线');
  expect(trendPool).toContain('5000 万元');
});
