import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  BotProfile,
  MessageDto,
  TaskDto,
  TimelinePage
} from '@chives/server/protocol';
import { App } from '../src/App';
import { emptyTimeline, jsonResponse, makeBot, MockEventSource, resetEventSources } from './testUtils';

const advisorBot = makeBot({id:'advisor'});
const bots = [
  advisorBot,
  makeBot({ id: 'research', name: '研究员', background: true, avatar: { emblem: 'bars', tone: 'ink' } })
];

function advisorProfile(): BotProfile {
  return {
    bot: advisorBot,
    role: advisorBot.role,
    personaSummary: '你是面向 A 股的个人投资研究助手。',
    skills: [],
    mcp: [],
    tools: { code: 'sandboxed', write: 'workspace-only' },
    canDelegateTo: [],
    routines: [],
    memoryPolicy: { user: 'read', bot: 'read-write' },
    tradingGuard: false,
    model: 'deepseek-v4.1-flash',
    workspace: { path: '/Users/me/Chives/bots/advisor/workspace', fileCount: 0, totalBytes: 0 },
    recentDeliverables: [],
    memory: { count: 0, limit: 200, items: [], available: true, updatedAt: null },
    defaults: { name: '投资专家', avatar: advisorBot.avatar }
  };
}

function pageWithMessages(): TimelinePage {
  const task: TaskDto = {
    id: 't1',
    botId: 'advisor',
    title: '已有任务',
    status: 'done',
    harnessSessionId: null,
    startedAt: '2026-11-16T09:58:00.000Z',
    endedAt: '2026-11-16T10:00:00.000Z',
    parentTaskId: null
  };
  const messages: MessageDto[] = [
    {
      id: 'm1',
      botId: 'advisor',
      taskId: 't1',
      role: 'user',
      kind: 'text',
      content: '看下茅台',
      meta: null,
      createdAt: '2026-11-16T09:58:00.000Z',
      seq: 1
    },
    {
      id: 'm2',
      botId: 'advisor',
      taskId: 't1',
      role: 'bot',
      kind: 'text',
      content: '已有的回复',
      meta: null,
      createdAt: '2026-11-16T10:00:00.000Z',
      seq: 2
    }
  ];
  return { messages, tasks: [task], toolEvents: [], hasMore: false, nextBeforeSeq: null };
}

function createFetch(timeline: TimelinePage = emptyTimeline()) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/bots') return jsonResponse(bots);
    if (url.startsWith('/api/settings/desk/funds/')) return jsonResponse({initial:1000000,days:0,last:null,trades:[],curve:[],drawdown:null,status:'running',reviews:[]});
    if (url === '/api/bots/advisor/profile') return jsonResponse(advisorProfile());
    if (url.startsWith('/api/bots/advisor/files')) {
      return jsonResponse({ dir: '', files: [] });
    }
    if (url.startsWith('/api/bots/research/timeline')) return jsonResponse(emptyTimeline());
    if (url.startsWith('/api/bots/advisor/timeline')) return jsonResponse(timeline);
    if (url === '/api/bots/advisor/messages' && init?.method === 'POST') {
      return jsonResponse({ messageId: 'm1', taskId: 't1' }, 202);
    }
    if (url === '/api/bots/advisor/cancel' && init?.method === 'POST') {
      return jsonResponse({ taskId: 't1' }, 202);
    }
    return jsonResponse({ error: { code: 'not_found', message: 'not found' } }, 404);
  });
}

beforeEach(() => {
  resetEventSources();
  vi.stubGlobal('EventSource', MockEventSource);
  window.history.replaceState(null, '', '/#/bot/advisor');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  delete document.documentElement.dataset.timezone;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('App', () => {
  it.each([true,false])('keeps global folding and applies the selected split mode (%s)',async unifiedBotLayout=>{
    const base=createFetch();
    vi.stubGlobal('fetch',(url:RequestInfo|URL,init?:RequestInit)=>String(url)==='/api/settings/desk/prefs'
      ? Promise.resolve(jsonResponse({name:'',avatar:'',unifiedBotLayout,locale:'zh-CN',timezone:'Asia/Shanghai'})) : base(url,init));
    render(<App/>);
    const grip=async()=>screen.findByRole('separator',{name:'调整工作台占比'});
    const share=async()=>Number((await grip()).getAttribute('aria-valuenow'));
    const initial=await share();
    fireEvent.keyDown(await grip(),{key:'ArrowRight'});
    expect(await share()).toBe(initial+2);
    fireEvent.click(screen.getByRole('button',{name:/研究员，/}));
    expect(await share()).toBe(unifiedBotLayout?initial+2:initial);
    fireEvent.click(screen.getByRole('button',{name:'折叠 Bot资料与会话区'}));
    fireEvent.click(screen.getByRole('button',{name:new RegExp(advisorBot.name+'，')}));
    expect(await share()).toBe(100);
    fireEvent.click(screen.getByRole('button',{name:'展开 Bot资料与会话区'}));
    expect(await share()).toBe(initial+2);
  });

  it('shows the first-run page for an empty timeline and sends a starter', async () => {
    const fetchMock = createFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    expect(await screen.findByRole('heading', { name: '今天想研究什么？' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /今天盘面怎么样/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/bots/advisor/messages',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ text: '今天盘面怎么样' })
        })
      );
    });
    expect(await screen.findByText('今天盘面怎么样')).toBeTruthy();
  });

  it('renders an existing timeline instead of the first-run page', async () => {
    vi.stubGlobal('fetch', createFetch(pageWithMessages()));
    render(<App />);

    expect(await screen.findByText('已有的回复')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '今天想研究什么？' })).toBeNull();
  });

  it('routes SSE events by bot id without reconnecting when switching bots', async () => {
    const fetchMock = createFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await screen.findByRole('heading', { name: '今天想研究什么？' });

    expect(MockEventSource.instances).toHaveLength(1);
    const source = MockEventSource.instances[0];
    expect(source).toBeDefined();

    act(() => {
      source?.emit('message.created', {
        type: 'message.created',
        id: 7,
        at: '2026-11-16T10:00:00.000Z',
        botId: 'advisor',
        taskId: null,
        message: {
          id: 'm9',
          botId: 'advisor',
          taskId: null,
          role: 'bot',
          kind: 'text',
          content: '来自 SSE 的回复',
          meta: null,
          createdAt: '2026-11-16T10:00:00.000Z',
          seq: 9
        }
      });
    });
    expect(await screen.findByText('来自 SSE 的回复')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^研究员，/ }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/bots/research/timeline'))).toBe(true);
    });
    expect(MockEventSource.instances).toHaveLength(1);
  });


  it('stops a pending file batch on navigation and ignores late completion after returning',async()=>{
    const base=createFetch();
    const requests:{signal:AbortSignal|undefined|null;finish:(r:Response)=>void}[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      if(String(input).endsWith('/uploads'))return new Promise<Response>(finish=>requests.push({signal:init?.signal,finish}));
      return base(input,init);
    }));
    const view=render(<App/>);
    await screen.findByRole('heading',{name:'今天想研究什么？'});
    const upload=()=>screen.getByRole('button',{name:'上传文件'}) as HTMLButtonElement;
    const pick=(...names:string[])=>fireEvent.change(view.container.querySelector('input.composer__file-input')!,
      {target:{files:names.map(name=>new File(['x'],name,{type:'text/plain'}))}});
    pick('旧稿.txt','未开始.txt');
    expect(upload().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:/^研究员，/}));
    expect(upload().disabled).toBe(false);
    expect(requests[0]?.signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:/^投资专家，/}));
    pick('新稿.txt');
    const file=(name:string)=>jsonResponse({name,path:'uploads/'+name,kind:'text',size:1});
    await act(async()=>requests[0]!.finish(file('旧稿.txt')));
    expect(upload().disabled).toBe(true);
    expect(requests).toHaveLength(2);
    expect(screen.queryByText('旧稿.txt')).toBeNull();
    await act(async()=>requests[1]!.finish(file('新稿.txt')));
    expect(screen.getByText('新稿.txt')).toBeTruthy();
    expect(upload().disabled).toBe(false);
  });

  it('restores only the current profile and Bot draft and clears sent text',async()=>{
    let draftScope='profile-one';
    const base=createFetch();
    vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>
      String(input)==='/api/chivesmcp/availability'?jsonResponse({name:'Codex',pull:false,draftScope}):base(input,init)));
    const editor=()=>screen.getByLabelText('给 Bot 发消息') as HTMLTextAreaElement;
    let view=render(<App/>);
    await screen.findByRole('heading',{name:'今天想研究什么？'});
    fireEvent.change(editor(),{target:{value:'仅总顾问'}});
    fireEvent.click(screen.getByRole('button',{name:/^研究员，/}));
    expect(editor().value).toBe('');
    fireEvent.change(editor(),{target:{value:'仅研究员'}});
    fireEvent.click(screen.getByRole('button',{name:/^投资专家，/}));
    await waitFor(()=>expect(editor().value).toBe('仅总顾问'));
    view.unmount();
    draftScope='profile-two';
    view=render(<App/>);
    await screen.findByRole('heading',{name:'今天想研究什么？'});
    expect(editor().value).toBe('');
    view.unmount();
    draftScope='profile-one';
    render(<App/>);
    await waitFor(()=>expect(editor().value).toBe('仅总顾问'));
    fireEvent.click(screen.getByRole('button',{name:'发送'}));
    await waitFor(()=>expect(sessionStorage.getItem('chives.draft.profile-one.advisor')).toBeNull());
    expect(sessionStorage.getItem('chives.draft.profile-one.research')).toBe('仅研究员');
  });

  it.each([true,false])('isolates delayed busy replies from subsequent edits and Bot switches (%s)',async switchBot=>{
    const base=createFetch();
    let rejectBusy!:()=>void;
    vi.stubGlobal('fetch',vi.fn(async (input:RequestInfo|URL,init?:RequestInit)=>{
      if(String(input)==='/api/bots/advisor/messages'&&init?.method==='POST')
        return new Promise<Response>(resolve=>{rejectBusy=()=>resolve(jsonResponse({error:{code:'bot_busy',message:'busy'}},409));});
      return base(input,init);
    }));
    render(<App/>);
    fireEvent.click(await screen.findByRole('button',{name:/今天盘面怎么样/}));
    await waitFor(()=>expect(rejectBusy).toBeTypeOf('function'));
    if(switchBot)fireEvent.click(screen.getByRole('button',{name:/^研究员，/}));
    const input=screen.getByLabelText('给 Bot 发消息') as HTMLTextAreaElement;
    fireEvent.change(input,{target:{value:'新的私人草稿'}});
    await act(async()=>rejectBusy());
    expect(input.value).toBe('新的私人草稿');
    if(switchBot){
      expect(screen.queryByText('发送失败')).toBeNull();
      fireEvent.click(screen.getByRole('button',{name:/^投资专家，/}));
    }
    expect(await screen.findByText('发送失败')).toBeTruthy();
  });

  it('keeps the text and explains a 409 instead of adding a failed bubble', async () => {
    const base = createFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/bots/advisor/messages' && init?.method === 'POST') {
        return jsonResponse({ error: { code: 'bot_busy', message: 'bot is busy' } }, 409);
      }
      return base(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await screen.findByRole('heading', { name: '今天想研究什么？' });

    fireEvent.click(screen.getByRole('button', { name: /今天盘面怎么样/ }));
    expect((await screen.findByText(/上一个任务还在进行/)).textContent).toContain('上一个任务还在进行');
    const input = screen.getByLabelText('给 Bot 发消息') as HTMLTextAreaElement;
    expect(input.value).toBe('今天盘面怎么样');
  });

  it('shows a retry action when posting a message fails', async () => {
    const base = createFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/bots/advisor/messages' && init?.method === 'POST') {
        throw new Error('offline');
      }
      return base(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await screen.findByRole('heading', { name: '今天想研究什么？' });
    fireEvent.click(screen.getByRole('button', { name: /今天盘面怎么样/ }));
    expect(await screen.findByText('发送失败')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '重试' }).some(node=>node.closest('.timeline'))).toBe(true);
  });

  it('shows a retrying banner when the server is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<App />);
    expect(await screen.findAllByText(/连不上 Chives 服务/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '立即重试' })).toBeTruthy();
  });

  it('opens the manager market and returns to the advisor from the sidebar', async () => {
    vi.stubGlobal('fetch', createFetch());
    window.history.replaceState(null, '', '#/bots');
    render(<App />);

    expect(await screen.findByRole('heading', { name: /AI 大逃杀/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Bot市场' })).toBeNull();
    const market = screen.getByRole('button', {name:'Bot市场'});
    fireEvent.click(market);
    expect(await screen.findByRole('heading',{name:'Bot 市场'})).toBeTruthy();
    expect(window.location.hash).toBe('#/bots/market');
    expect(market.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button',{name:'AI大逃杀'}).hasAttribute('aria-current')).toBe(false);
    fireEvent.click(screen.getByRole('button',{name:'AI大逃杀'}));
    expect(screen.queryByRole('button', { name: /进入Bot/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bot 数据' })).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:/^投资专家，/}));
    await waitFor(() => expect(window.location.hash).toBe('#/bot/advisor'));
    expect(await screen.findByRole('heading', { name: '今天想研究什么？' })).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: /AI大逃杀/,hidden:true })[0]!);
    await waitFor(() => expect(window.location.hash).toBe('#/bots'));
    expect(await screen.findByRole('heading', { name: /AI 大逃杀/ })).toBeTruthy();
  });


  it('opens the search layer with / and shows a continuation hint after reopen', async () => {
    const base = createFetch(pageWithMessages());
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/bots/advisor/search')) {
        return jsonResponse({
          query: '茅台',
          totalGroups: 1,
          totalHits: 1,
          groups: [
            {
              taskId: 't1',
              botId: 'advisor',
              botName: '投资专家',
              title: '已有任务',
              lastActivityAt: '2026-11-16T10:00:00.000Z',
              startedAt: '2026-11-16T09:58:00.000Z',
              endedAt: '2026-11-16T10:00:00.000Z',
              steps: 3,
              summary: null,
              snippets: [],
              hitCount: 1,
              deliverables: [],
              taskIds: ['t1'],
              locateMessageId: 'm1'
            }
          ]
        });
      }
      if (url === '/api/tasks/t1/reopen' && init?.method === 'POST') {
        return jsonResponse({
          id: 't1',
          botId: 'advisor',
          title: '已有任务',
          status: 'done',
          harnessSessionId: null,
          startedAt: '2026-11-16T09:58:00.000Z',
          endedAt: '2026-11-16T10:00:00.000Z',
          parentTaskId: null,
          closedAt: null
        });
      }
      if (url === '/api/tasks/t1/reopen/cancel' && init?.method === 'POST') {
        return jsonResponse({
          id: 't1',
          botId: 'advisor',
          title: '已有任务',
          status: 'done',
          harnessSessionId: null,
          startedAt: '2026-11-16T09:58:00.000Z',
          endedAt: '2026-11-16T10:00:00.000Z',
          parentTaskId: null,
          closedAt: '2026-11-16T10:01:00.000Z'
        });
      }
      return base(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await screen.findByText('已有的回复');

    fireEvent.keyDown(window, { key: '/' });
    fireEvent.click(await screen.findByRole('button', {name:'搜索与投资专家的时间线'}));
    expect(
      await screen.findByRole('dialog', { name: /搜索与投资专家的时间线/ })
    ).toBeTruthy();
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'), { target: { value: '茅台' } });
    fireEvent.click(await screen.findByRole('button', { name: '接着这个任务聊' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tasks/t1/reopen',
        expect.objectContaining({ method: 'POST' })
      );
    });
    expect(await screen.findByText('接着：已有任务')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('给 Bot 发消息'));

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tasks/t1/reopen/cancel',
        expect.objectContaining({ method: 'POST' })
      );
    });
    await waitFor(() => expect(screen.queryByText('接着：已有任务')).toBeNull());
  });

  it('applies bot.updated to the bot list without a reload', async () => {
    const fetchMock = createFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await screen.findByRole('heading', { name: '今天想研究什么？' });
    const callsBefore = fetchMock.mock.calls.length;
    const source = MockEventSource.instances[0];

    act(() => {
      source?.emit('bot.updated', {
        type: 'bot.updated',
        id: 12,
        at: '2026-11-16T10:00:00.000Z',
        botId: 'advisor',
        bot: { ...advisorBot, name: '阿金', avatar: { emblem: 'lamp', tone: 'jade' } }
      });
    });

    expect(await screen.findByRole('button', { name: /阿金，空闲/ })).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });
});
