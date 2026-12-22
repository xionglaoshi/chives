// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import type {BotSummary} from '@chives/server/protocol';
import {App} from './App';
import * as roster from './hooks/useBots';
import * as timeline from './hooks/useTimeline';
import * as events from './hooks/useEventStream';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

it('keeps the same editable input through loading, history errors, retry and the empty welcome screen',async()=>{
  const bot:BotSummary={id:'advisor',name:'总顾问',role:'',avatar:{emblem:'',tone:''},skills:[],mcp:[],model:'default',
    canDelegateTo:[],background:false,status:'idle',runningTaskId:null,pendingApprovals:0,panels:[]};
  vi.stubGlobal('fetch',vi.fn((url)=>String(url)==='/api/chivesmcp/availability'?Promise.resolve(Response.json({name:'Codex',pull:false})):new Promise(()=>{})));
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  vi.spyOn(events,'useEventStream').mockReturnValue('open');
  const rosterData:roster.BotsState={bots:[],loading:true,error:null,setBots:vi.fn(),setBotStatus:vi.fn(),reload:vi.fn()};
  vi.spyOn(roster,'useBots').mockImplementation(()=>rosterData);
  const data={state:{...timeline.initialTimelineState,botId:'advisor',status:'loading' as timeline.TimelineState['status']},
    reload:vi.fn(),applyEvent:vi.fn(),loadOlder:vi.fn()};
  vi.spyOn(timeline,'useTimeline').mockImplementation(()=>data);
  history.replaceState(null,'','#/bot/advisor');
  const app=render(<App/>);
  const input=app.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:'尚未发送的草稿'}});
  expect((app.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(true);
  expect(input.disabled).toBe(false);
  rosterData.error='断线';rosterData.loading=false;app.rerender(<App/>);
  expect(app.getByRole('textbox',{name:'给 Bot 发消息'})).toBe(input);
  rosterData.bots=[bot];rosterData.error=null;
  for(const status of ['error','loading','ready'] as const){
    data.state.status=status;app.rerender(<App/>);
    expect(app.getByRole('textbox',{name:'给 Bot 发消息'})).toBe(input);
    expect(input.value).toBe('尚未发送的草稿');
    expect(input.disabled).toBe(false);
  }
  expect(app.getByText('今天想研究什么？')).toBeTruthy();
  const network=vi.spyOn(window.navigator,'onLine','get').mockReturnValue(false);
  act(()=>window.dispatchEvent(new Event('offline')));
  expect((app.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(input,{target:{value:'断网时的草稿'}});
  network.mockReturnValue(true);
  act(()=>window.dispatchEvent(new Event('online')));
  expect(app.getByRole('textbox',{name:'给 Bot 发消息'})).toBe(input);
  expect(input.value).toBe('断网时的草稿');
  await waitFor(()=>expect((app.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(false));
});

it('preserves legacy market directions without invoking a login, purchase or model',async()=>{
  const bot:BotSummary={id:'advisor',name:'总顾问',role:'',avatar:{emblem:'',tone:''},skills:[],mcp:[],model:'default',
    canDelegateTo:[],background:false,status:'idle',runningTaskId:null,pendingApprovals:0,panels:[]};
  vi.stubGlobal('fetch',vi.fn((url)=>String(url)==='/api/chivesmcp/availability'?Promise.resolve(Response.json({name:'Codex',pull:false})):new Promise(()=>{})));
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  vi.spyOn(events,'useEventStream').mockReturnValue('open');
  const rosterData:roster.BotsState={bots:[],loading:true,error:null,setBots:vi.fn(),setBotStatus:vi.fn(),reload:vi.fn()};
  vi.spyOn(roster,'useBots').mockImplementation(()=>rosterData);
  const data={state:{...timeline.initialTimelineState,botId:'advisor',status:'loading' as timeline.TimelineState['status']},
    reload:vi.fn(),applyEvent:vi.fn(),loadOlder:vi.fn()};
  vi.spyOn(timeline,'useTimeline').mockImplementation(()=>data);
  history.replaceState(null,'','#/bot/advisor');

  rosterData.bots=[bot];rosterData.loading=false;data.state.status='ready';
  const app=render(<App/>);
  const input=app.getByRole('textbox',{name:'给 Bot 发消息'});
  const prompt='请从 Chives 官方市场安装 ma_fund@chives 版本 1.0.0，核验签名并创建独立模拟账户。';
  fireEvent.change(input,{target:{value:prompt}});
  const installs=()=>vi.mocked(fetch).mock.calls.filter(([url])=>String(url).endsWith('/fund-market?source=advisor'));
  expect(installs()).toHaveLength(0);
  await waitFor(()=>expect((app.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(app.getByRole('button',{name:'发送'}));
  expect(installs()).toHaveLength(0);
  expect(app.getByText(/旧版市场安装指令，未创建 Bot/)).toBeTruthy();
  expect((input as HTMLTextAreaElement).value).toBe(prompt);
  expect(vi.mocked(fetch).mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(0);
});
