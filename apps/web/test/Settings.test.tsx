import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ActiveRoutineDto,
  AppearanceSettingsDto,
  ModelSettingsDto,
  ProactiveSettingsDto,
  RuntimeSettingsDto
} from '@chives/server/protocol';
import { Change } from '../src/components/Change';
import { Settings } from '../src/components/Settings';
import { Sidebar } from '../src/components/Sidebar';
import { jsonResponse } from './testUtils';

const proactive: ProactiveSettingsDto = { enabled: true, autoAnalysis: true, observeOnly: false };

const routines: ActiveRoutineDto[] = [
  {
    id: 'premarket-brief',
    botId: 'expert',
    source: 'manifest',
    title: '盘前简报',
    schedule: { cron: '30 8 * * 1-5', tz: 'Asia/Shanghai' },
    scheduleText: '工作日 08:30（北京时间）',
    prompt: '简报',
    promptSummary: '简报',
    tradingDaysOnly: true,
    enabled: true,
    createdAt: '2026-11-16T08:00:00.000Z',
    lastRunAt: null,
    nextRunAt: null,
    botName: '投资专家'
  }
];

function runtime(): RuntimeSettingsDto {
  return {
    harness: { name: 'DeepSeek Harness', version: null, connected: true },
    bots: [
      { id: 'expert', name: '投资专家', process: 'running' },
      { id: 'research', name: '研究员', process: 'not_started' }
    ],
    engines: [
      { port: 8865, healthy: true },
      { port: 8866, healthy: false },
      { port: 8867, healthy: true }
    ]
  };
}

function models(selected: string | null = 'm1'): ModelSettingsDto {
  return {
    selected,
    options: [
      { value: 'm1', name: 'Model One' },
      { value: 'm2', name: 'Model Two' }
    ]
  };
}

interface Options {
  assessmentError?: string;
  appearance?: AppearanceSettingsDto;
}

function createFetch(options: Options = {}) {
  let prefs = {name:'',email:'',phone:'',avatar:'',locale:'zh-CN',timezone:'Asia/Shanghai',
    fontSize:'standard',density:'comfortable',unifiedBotLayout:true};
  let appearance: AppearanceSettingsDto = options.appearance ?? {theme:'dark',changeColor:'red-up'};
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body =
      init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
    if (url === '/api/settings/desk/prefs') {
      if (init?.method === 'PATCH') prefs = {...prefs,...body};
      return jsonResponse(prefs);
    }
    if (url === '/api/settings/desk/models') return jsonResponse([]);
    if (url === '/api/settings/desk/portrait') {
      if(init?.method==='POST')return jsonResponse({revision:'new',fields:[],saved:{comment:{style:'测试点评',analogy:'测试人物类比'}}});
      if(init?.method==='PATCH')return jsonResponse({revision:body?.revision==='current'?'next':body?.revision==='next'?'ready':'defaults-saved',saved:null,fields:[
        {key:'sample',label:'资料核验',question:'您平时怎样核验资料？',value:null,answered:true,multi:false,
          scale:[{label:'由他人核验',value:false},{label:'自行核验',value:true}],options:[]},
        {key:'unanswered',label:'另一项',question:'您是否填过另一项？',value:null,answered:false,multi:false,
          scale:[{label:'否',value:false},{label:'是',value:true}],options:[]},
      ]});
      return options.assessmentError ? new Response(JSON.stringify({error:{message:options.assessmentError}}),{status:503}) : jsonResponse({revision:'current',saved:null,fields:[
        {key:'sample',label:'资料核验',question:'您平时怎样核验资料？',value:null,answered:false,multi:false,scale:[{label:'由他人核验',value:false},{label:'自行核验',value:true}],
          options:[{label:'自行核验',value:true},{label:'暂不确定或不填写',value:null}]},
        {key:'unanswered',label:'另一项',question:'您是否填过另一项？',value:null,answered:false,multi:false,
          scale:[{label:'否',value:false},{label:'是',value:true}],options:[]},
        {key:'industry',label:'行业',question:'您熟悉哪些行业？',value:null,answered:false,multi:true,
          options:[{label:'能源',value:'能源'},{label:'暂不确定或不填写',value:null}]},
      ]});
    }
    if (url === '/api/settings/proactive' && init?.method === 'PUT') {
      return jsonResponse({ ...proactive, ...(body ?? {}) });
    }
    if (url === '/api/settings/proactive') return jsonResponse(proactive);
    if (url === '/api/settings/routines?scope=all') return jsonResponse(routines);
    if (url === '/api/settings/tasks') return jsonResponse(routines.map(routine=>({...routine,kind:'routine',canEnable:true})));
    if (url === '/api/settings/runtime') return jsonResponse(runtime());
    if (url === '/api/settings/models' && init?.method === 'PUT') {
      return jsonResponse(models((body?.['value'] as string | null) ?? null));
    }
    if (url === '/api/settings/models') return jsonResponse(models());
    if (url === '/api/settings/appearance' && init?.method === 'PUT') {
      appearance = {...appearance,...body};
      return jsonResponse(appearance);
    }
    if (url === '/api/settings/appearance') {
      return jsonResponse(appearance);
    }
    if (url === '/api/settings/data') return jsonResponse({ path: '/Users/me/Chives', bytes: 1234 });
    if (url === '/api/settings/data/reveal') return jsonResponse({ ok: true });
    return jsonResponse({ error: { code: 'not_found', message: 'not found' } }, 404);
  });
}

afterEach(() => {
  delete document.documentElement.dataset['theme'];
  delete document.documentElement.dataset['themePreference'];
  delete document.documentElement.dataset['changeColor'];
  document.documentElement.style.colorScheme = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Settings', () => {
  it('saves portrait selections with the CEO comment and saves the automatic analysis permission', async () => {
    const fetchMock = createFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<Settings />);

    expect(await screen.findByRole('heading', { name: '用户资料' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'用户画像',exact:true}));
    const option=await screen.findByRole('slider',{name:'您平时怎样核验资料？'});
    const save=screen.getByRole('button',{name:'保存'}) as HTMLButtonElement;
    expect((option as HTMLInputElement).value).toBe('1');
    expect(screen.getByText('由他人核验')).toBeTruthy();
    expect((screen.getByRole('searchbox',{name:'行业搜索选项'}) as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('暂不确定或不填写')).toBeNull();
    expect(fetchMock.mock.calls.some(([,init])=>init?.method==='PATCH')).toBe(false);
    expect(save.disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('已选 2 / 3 项');
    fireEvent.keyDown(option,{key:'Enter'});
    expect(save.disabled).toBe(false);
    fireEvent.change(option,{target:{value:'2'}});
    await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('已自动保存'));
    fireEvent.click(save);
    expect(await screen.findByText('测试点评')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/settings/desk/portrait',expect.objectContaining({
      method:'PATCH',body:JSON.stringify({revision:'current',values:{sample:false}}),
    }));
    expect(fetchMock).toHaveBeenCalledWith('/api/settings/desk/portrait',expect.objectContaining({
      method:'PATCH',body:JSON.stringify({revision:'next',values:{sample:true}}),
    }));
    expect(fetchMock).toHaveBeenCalledWith('/api/settings/desk/portrait',expect.objectContaining({
      method:'PATCH',body:JSON.stringify({revision:'ready',values:{unanswered:false}}),
    }));
    expect(fetchMock).toHaveBeenCalledWith('/api/settings/desk/portrait',expect.objectContaining({
      method:'POST',body:JSON.stringify({revision:'defaults-saved',values:{}}),
    }));

    fireEvent.click(screen.getByRole('button',{name:'消息权限',exact:true}));
    expect(screen.queryByText('高级')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'任务管理',exact:true}));
    expect(await screen.findByRole('switch',{name:'启用 投资专家：盘前简报'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'编辑 投资专家：盘前简报'})).toBeTruthy();
    expect(screen.queryByLabelText(/每天自动分析的上限/)).toBeNull();
    expect(screen.queryByRole('switch',{name:'允许Bot开启自动分析'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'权限设置',exact:true}));
    fireEvent.click(await screen.findByRole('switch',{name:'允许Bot开启自动分析'}));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/settings/proactive',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ autoAnalysis: false })
        })
      );
    });
  });

  it('switches theme and price colours while Change keeps its class and arrow', async () => {
    vi.stubGlobal('fetch', createFetch());
    render(
      <>
        <Settings />
        <Change value={1.23} />
      </>
    );

    fireEvent.click(screen.getByRole('button',{name:'外观设置',exact:true}));
    expect(await screen.findByLabelText('涨跌颜色')).toBeTruthy();
    const change = screen.getByText('▲ 1.23%');
    expect(change.className).toContain('change--up');

    fireEvent.change(screen.getByRole('combobox', { name: '涨跌颜色' }),{target:{value:'green-up'}});
    await waitFor(() => {
      expect(document.documentElement.dataset['changeColor']).toBe('green-up');
    });
    expect(screen.getByText('▲ 1.23%').className).toContain('change--up');

    fireEvent.change(screen.getByRole('combobox', { name: '主题' }),{target:{value:'light'}});
    await waitFor(() => {
      expect(document.documentElement.dataset['theme']).toBe('light');
      expect(document.documentElement.style.colorScheme).toBe('light');
    });
    expect((screen.getByRole('combobox', { name: '主题' }) as HTMLSelectElement).value).toBe('light');
    expect(screen.getByText('设置已保存')).toBeTruthy();
    expect(screen.getByText('▲ 1.23%').className).toContain('change--up');
  });

  it('saves the unified layout switch immediately and reads it back after reopening',async()=>{
    const fetchMock=createFetch();
    const onLayoutSaved=vi.fn();
    vi.stubGlobal('fetch',fetchMock);
    window.history.replaceState(null,'','/#/settings?tab=appearance');
    const ui=render(<Settings onLayoutSaved={onLayoutSaved}/>);
    const control=await screen.findByRole<HTMLInputElement>('switch',{name:'布局统一'});
    await waitFor(()=>expect(control.disabled).toBe(false));
    expect(control.checked).toBe(true);
    fireEvent.click(control);
    expect(await screen.findByText('设置已保存')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/settings/desk/prefs',expect.objectContaining({
      method:'PATCH',body:JSON.stringify({unifiedBotLayout:false}),
    }));
    expect(onLayoutSaved).toHaveBeenCalledWith(false);
    ui.unmount();
    render(<Settings/>);
    await waitFor(()=>expect(screen.getByRole<HTMLInputElement>('switch',{name:'布局统一'}).checked).toBe(false));
  });

  it('shows host connections without requesting key status', async () => {
    const fetchMock = createFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<Settings />);
    fireEvent.click(screen.getByRole('button',{name:'宿主连接',exact:true}));
    expect(await screen.findByRole('heading', {name:'选择已有 Agent'})).toBeTruthy();
    expect(document.querySelector('.desk-header')?.textContent).not.toContain('Agent 设置');
    expect(screen.queryByRole('heading', {name:'各 Bot 的默认模型'})).toBeNull();
    expect(screen.queryByText('模型密钥')).toBeNull();
    expect(fetchMock.mock.calls.some(([url])=>String(url)==='/api/settings/keys')).toBe(false);
  });

  function renderSidebar() {
    const onOpenSettings = vi.fn();
    const onTool = vi.fn();
    render(
      <Sidebar
        bots={[]}
        selectedId={null}
        loading={false}
        settingsActive
        activeTool={null}
        onTool={onTool}
        onSelect={() => undefined}
        onShowAll={() => undefined}
        onShowMarket={() => undefined}
        onOpenSettings={onOpenSettings}
      />
    );
    return { onOpenSettings, onTool };
  }

  it('shares a self-contained AI installation prompt even when the clipboard is unavailable', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Clipboard unavailable'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    renderSidebar();
    const copy = screen.getByText('一键复制推荐信息');
    fireEvent.click(copy);
    await screen.findByText('已复制推荐信息');
    const text = writeText.mock.calls[0][0];
    const url = 'https://github.com/xionglaoshi/chives';
    const [intro, website, setup] = text.split('\n\n');
    expect(intro).toMatch(/Chives 老韭菜.*AI Agent.*A 股.*模拟交易 Bot.*Bot 市场.*克隆.*比赛/);
    expect(website).toBe('官网地址\n' + url);
    expect(setup.split('\n')[1]).toContain(url);
    expect(setup.split('\n')[1]).toMatch(/安装 Chives.*依赖.*启动.*确认.*工作台.*AI Agent/);
    expect(text).not.toMatch(/curl |PowerShell|iex /);
    fireEvent.click(copy);
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { hidden: true })).value).toBe(text);
  });

  it('orders the account actions and keeps investment shortcuts in the sidebar', () => {
    const { onOpenSettings, onTool } = renderSidebar();
    const menu=screen.getByLabelText('用户菜单');
    expect(Array.from(menu.querySelectorAll('button, a'), item => item.textContent)).toEqual([
      '向好友推荐 Chives', '帮助', '数据接入', '用量账单正在查询…', '设置'
    ]);
    fireEvent.click(screen.getByRole('button', { name: /用量账单/, hidden: true }));
    expect(onOpenSettings).toHaveBeenLastCalledWith('billing');
    fireEvent.click(screen.getByRole('button', { name: '帮助', hidden: true }));
    expect(onOpenSettings).toHaveBeenLastCalledWith('help');
    fireEvent.click(screen.getByRole('button', { name: '数据接入', hidden: true }));
    expect(onTool).toHaveBeenLastCalledWith('data');
    for (const [name, id] of [['自选股', 'watchlist'], ['开始会议', 'meeting']]) {
      fireEvent.click(screen.getByRole('button', { name, exact: true }));
      expect(onTool).toHaveBeenLastCalledWith(id);
    }
    expect(Array.from(screen.getByLabelText('快捷入口区').querySelectorAll('button:not(.shortcut-pin)'), item => item.textContent)).toEqual([
      'Bot市场', 'AI大逃杀', '自选股', '验证想法', '开始会议'
    ]);
    menu.showPopover?.();
    const button = screen.getByRole('button', { name: '设置',hidden:true });
    expect(button.getAttribute('aria-current')).toBe('page');
    fireEvent.click(button);
    expect(onOpenSettings).toHaveBeenCalledTimes(3);
    expect(onOpenSettings).toHaveBeenLastCalledWith();
  });

  it('shows the profile service reason without hiding other settings', async () => {
    vi.stubGlobal(
      'fetch',
      createFetch({assessmentError:'评测服务暂时不可用'})
    );
    render(<Settings />);

    fireEvent.click(screen.getByRole('button',{name:'用户画像',exact:true}));
    expect(await screen.findByText('评测服务暂时不可用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'备份及导入',exact:true}));
    expect(screen.getByText('/Users/me/Chives')).toBeTruthy();
  });
});
