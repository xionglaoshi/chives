import {fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {BotWorkbench} from '../src/components/BotWorkbench';
import {jsonResponse,makeBot} from './testUtils';

afterEach(()=>{localStorage.clear();vi.unstubAllGlobals();});
function workbench(){
  return <BotWorkbench bot={makeBot({id:'ceo',name:'总经理'})} watchRevision={0}
    onLocateTask={vi.fn()}
    adviceRevision={0} onAdvice={vi.fn()}/>;
}
function mockWorkbench(){
  vi.stubGlobal('fetch',vi.fn(async url=>String(url).startsWith('/api/advice/')
    ?jsonResponse({entries:[],more:false}):jsonResponse([])));
}
it('keeps the workbench open and remembers the split ratio after keyboard resizing',()=>{
  mockWorkbench();
  localStorage.setItem('chives.bot-workbench.ceo.collapsed','true');
  const ui=render(workbench());
  const panel=screen.getByRole('complementary',{name:'总经理 · Bot工作台'});
  const grip=within(panel).getByRole('separator',{name:'调整工作台占比'});
  const original=Number(grip.getAttribute('aria-valuenow'));
  fireEvent.keyDown(grip,{key:'ArrowRight'});
  expect(grip.getAttribute('aria-valuenow')).toBe(String(original+2));
  expect(within(panel).queryByRole('button',{name:'折叠或展开工作台'})).toBeNull();
  ui.unmount();
  render(workbench());
  expect(screen.getByRole('separator',{name:'调整工作台占比'}).getAttribute('aria-valuenow')).toBe(String(original+2));
});

it('keeps the workbench usable when the advice response is malformed',async()=>{
  let valid=false;
  vi.stubGlobal('fetch',vi.fn(async url=>String(url).startsWith('/api/advice/')
    ?jsonResponse(valid?{entries:[],more:false}:[]):jsonResponse([])));
  render(workbench());
  expect((await screen.findByRole('alert')).textContent).toContain('暂时无法读取');
  valid=true;
  fireEvent.click(screen.getByRole('button',{name:'重试',exact:true}));
  expect(await screen.findByText('暂无未读请示及建议')).toBeTruthy();
});

it('shows only this desk’s enabled task names and short statuses',async()=>{
  const tasks=[
    {id:'daily',botId:'ceo',kind:'archive',title:'每日客户档案整理',enabled:true,canEnable:true,state:'失败：内部详情'},
    {id:'other',botId:'cio',kind:'routine',title:'其他岗位简报',enabled:true,canEnable:true},
    {id:'disabled',botId:'ceo',kind:'routine',title:'暂停的简报',enabled:false,canEnable:true},
  ];
  vi.stubGlobal('fetch',vi.fn(async url=>String(url)==='/api/settings/tasks'
    ?jsonResponse(tasks):jsonResponse({entries:[],more:false})));
  render(workbench());
  const task=await screen.findByRole('link',{name:/每日客户档案整理/});
  expect(task.textContent).toContain('错误');
  expect(task.textContent).not.toContain('内部详情');
  expect(screen.queryByText('其他岗位简报')).toBeNull();
  expect(screen.queryByText('暂停的简报')).toBeNull();
});

it('shows only unread entries even when older servers include a daily archive',async()=>{
  vi.stubGlobal('fetch',vi.fn(async url=>String(url).startsWith('/api/advice/')
    ?jsonResponse({entries:[],more:false,today:[{messageId:'m',title:'研究优先级',summary:'请确认重点',kind:'inspiration',createdAt:'2026-12-05T02:00Z'}]}):jsonResponse([])));
  render(workbench());
  expect(await screen.findByText('暂无未读请示及建议')).toBeTruthy();
  expect(screen.queryByText(/今日主动建议|今日已提交|查看全部|返回未读/)).toBeNull();
  expect(screen.queryByText('研究优先级')).toBeNull();
});
