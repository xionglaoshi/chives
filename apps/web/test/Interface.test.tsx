import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {SettingsNav} from '../src/components/SettingsNav';
import {MarketCurve} from '../src/components/MarketCurve';
import {TaskManagement} from '../src/components/TaskManagement';
import {HelpDesk} from '../src/components/DeskPanels';
import {jsonResponse} from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('uses the shared calendar periods, total-return data and keyboard controls on a public curve',async()=>{
  const curve=[{date:'2024-12-31',equity:90},{date:'2025-02-28',equity:105},{date:'2025-08-31',equity:110}];
  vi.stubGlobal('fetch',vi.fn(async()=>jsonResponse({code:'H00985',dates:curve.map(q=>q.date),closes:[5000,5500,6000]})));
  const {container}=render(<MarketCurve name="测试" curve={curve} initial={100}/>);
  const plot=screen.getByRole('group',{name:/左右键切换日期/});
  expect(await screen.findByText('中证全指全收益')).toBeTruthy();
  expect(screen.getByText('+20.00%')).toBeTruthy();
  expect(container.querySelectorAll('.fd-plot svg path[fill="none"]')).toHaveLength(2);
  fireEvent.keyDown(plot,{key:'Home'});
  expect(screen.getByRole('status').textContent).toContain('0.9000');
  fireEvent.keyDown(plot,{key:'ArrowRight'});
  expect(screen.getByRole('status').textContent).toContain('1.0500');
  fireEvent.click(screen.getByText('近半年'));
  expect(screen.getByText('+9.09%')).toBeTruthy();
  fireEvent.keyDown(plot,{key:'Home'});
  expect(screen.getByRole('status').textContent).toContain('2025-02-28');
  fireEvent.keyDown(plot,{key:'Escape'});
  expect(screen.queryByRole('status')).toBeNull();
});
it('does not invent a curve without a principal or a usable quote',()=>{
  const {rerender}=render(<MarketCurve initial={0} curve={[{date:'2026-01-01',equity:100}]}/>);
  expect(screen.queryByRole('img')).toBeNull();
  rerender(<MarketCurve initial={100} curve={[{date:'2026-01-01',equity:null}]}/>);
  expect(screen.getByText('暂无净值记录')).toBeTruthy();
});
it('navigates to the first filtered setting after composition and clears on Escape',()=>{
  const go=vi.fn();
  render(<SettingsNav page="account" go={go}/>);
  const field=screen.getByLabelText('搜索设置') as HTMLInputElement;
  fireEvent.change(field,{target:{value:'任务管理'}});
  fireEvent.keyDown(field,{key:'Enter',isComposing:true});
  expect(go).not.toHaveBeenCalled();
  fireEvent.keyDown(field,{key:'Enter'});
  expect(go).toHaveBeenCalledWith('tasks');
  fireEvent.keyDown(field,{key:'Escape'});
  expect(field.value).toBe('');
});
it('filters by the task switch and condition without changing the schedule or making a second request',async()=>{
  const base={kind:'routine',botId:'expert',botName:'研究员',canEnable:true};
  const request=vi.fn(async(input:RequestInfo|URL)=>jsonResponse(String(input).includes('/settings/tasks')?[
    {...base,id:'first',title:'盘前检查',enabled:true,scheduleText:'开市前'},
    {...base,id:'second',title:'复盘',enabled:false,scheduleText:'每周五'}
  ]:[]));
  vi.stubGlobal('fetch',request);
  render(<TaskManagement/>);
  fireEvent.click(await screen.findByRole('button',{name:/已关闭/}));
  expect(screen.queryByText(/盘前检查/)).toBeNull();
  expect(screen.getByText('每周五')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('搜索任务'),{target:{value:'开市前'}});
  fireEvent.click(screen.getByText('清空筛选'));
  expect(screen.getAllByRole('switch')).toHaveLength(2);
  expect(request.mock.calls.filter(([url])=>String(url).includes('/settings/tasks'))).toHaveLength(1);
});
it('keeps manual anchors intact after searching question titles',async()=>{
  vi.stubGlobal('fetch',async()=>new Response('<section><h2>设置</h2><article id="help-1"><h3>绑定</h3></article><article id="help-2"><h3>备份</h3></article></section>'));
  render(<HelpDesk/>);
  await screen.findByText('备份');
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'绑定'}});
  expect(screen.queryByText('备份')).toBeNull();
  expect(screen.getByText('绑定').getAttribute('href')).toContain('manual.html#help-1');
});

it('groups tasks by type, temporarily reveals matches and opens read-only logs on demand',async()=>{
  const proto=HTMLDialogElement.prototype;
  const old=[proto.showModal,proto.close];
  proto.showModal=function(){this.open=true;};
  proto.close=function(){this.open=false;};
  try{
    const base={botId:'advisor',botName:'总顾问',canEnable:true,enabled:true,conditionText:'说明'};
    const tasks=[{...base,kind:'technical',id:'a',title:'盯盘样例',sources:[]},
      {...base,kind:'fund-review',id:'b',title:'自定义复盘名'},
      {...base,kind:'advisor-service',id:'suggestions',title:'请示与建议'},
      {...base,kind:'archive',id:'ceo-daily',title:'每日客户档案整理'}];
    const request=vi.fn(async(input:RequestInfo|URL)=>jsonResponse(String(input).endsWith('/logs')?
      [{at:'2026-12-31T01:00:00Z',title:'盘前分析',detail:'等待卖出 3 只'}]:String(input).endsWith('/settings/tasks')?tasks:{items:[]}));
    vi.stubGlobal('fetch',request);
    const {container}=render(<TaskManagement/>);
    await screen.findByText(/总顾问：请示与建议/);
    expect(Array.from(container.querySelectorAll('.routine-manager__heading')).map(b=>b.textContent?.trim())).toEqual(['总顾问常驻任务 2','每周策略复盘 1','盯盘任务 1']);
    expect(screen.queryByText(/自定义复盘名/)).toBeNull();
    expect(screen.getAllByRole('switch').every(t=>(t as HTMLInputElement).disabled)).toBe(true);
    expect(screen.queryByRole('button',{name:/编辑/})).toBeNull();
    fireEvent.change(screen.getByLabelText('搜索任务'),{target:{value:'自定义复盘名'}});
    expect(screen.getByText(/总顾问：自定义复盘名/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('搜索任务'),{target:{value:''}});
    expect(screen.queryByText(/自定义复盘名/)).toBeNull();
    expect(request.mock.calls.some(([u])=>String(u).endsWith('/logs'))).toBe(false);
    fireEvent.click(screen.getByRole('button',{name:/查看日志 总顾问：请示与建议/}));
    fireEvent.click(await screen.findByText(/盘前分析/));
    expect(await screen.findByText('等待卖出 3 只')).toBeTruthy();
    fireEvent.click(screen.getByText('关闭'));
    expect(screen.queryByRole('dialog')).toBeNull();
  }finally{cleanup();[proto.showModal,proto.close]=old as [typeof proto.showModal,typeof proto.close];}
});
