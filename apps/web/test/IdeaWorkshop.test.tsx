import {IdeaDesk} from '../src/components/IdeaDesk';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {BotManagement} from '../src/components/BotManagement';
import {jsonResponse} from './testUtils';

const key='chives.workshop.current';
afterEach(()=>{cleanup();sessionStorage.removeItem(key);location.hash='';vi.unstubAllGlobals();});

it('keeps the meeting when offline, then retries only sync for a committed account',async()=>{
  location.hash='#/settings?tab=strategies&create=fund';
  sessionStorage.setItem(key,'meeting');
  const actions:string[]=[];
  let sync=0;
  vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
    if(String(url).endsWith('/bot-management'))return jsonResponse({bots:[],questions:[],pool:[],portraits:[],host:{}});
    if(String(url).endsWith('/market/sync')){
      const seq=++sync===1?0:1;
      return jsonResponse({bots:[{bot:'case_fund',ack:seq,seq}]});
    }
    const request=JSON.parse(init.body);
    actions.push(request.action);
    if(actions.length===1)throw Error('断网');
    return jsonResponse({created:'case_fund',id:'meeting',pool:[],messages:[],profile:{id:'case_fund',name:'量价观察者',introduction:'量价',portrait:'man-01'}});
  }));
  render(<BotManagement/>);
  fireEvent.click(await screen.findByText('重新读取'));
  expect(sessionStorage.getItem(key)).toBe('meeting');
  expect(await screen.findByText('已在本机创建，等待市场同步。')).toBeTruthy();
  fireEvent.click(screen.getByText('重新同步'));
  expect(await screen.findByText('市场已确认接收。')).toBeTruthy();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(actions).toEqual(['read','read']);
  expect(sync).toBe(2);
});

it('retains corrections after overflow and never removes a repeated negation from another cue',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>jsonResponse({items:[]})));
  vi.stubGlobal('URL',class extends URL {
    static override createObjectURL(){return 'blob:local';}
    static override revokeObjectURL(){}
  });
  sessionStorage.setItem('chives.idea.text','已有研究材料');
  render(<IdeaDesk/>);
  fireEvent.click(screen.getByText('读入视频、音频、图片或字幕'));
  const editor=screen.getByLabelText('材料原文') as HTMLTextAreaElement;
  const load=async(text:string)=>{
    const file=Object.assign(new File([text],'excerpt.srt'),{text:async()=>text});
    fireEvent.change(screen.getByLabelText('选择本机材料'),{target:{files:[file]}});
    fireEvent.click(screen.getByText('本机读取'));
    await screen.findByLabelText('校对文字');
    fireEvent.click(screen.getByLabelText('已核对原意、否定词、数字和单位'));
    fireEvent.click(screen.getByText('加入原文'));
  };
  fireEvent.change(editor,{target:{value:'甲'.repeat(23999)}});
  const a='突破前高\n我不建议追涨。',b='成交量放大\n我不建议追涨。';
  await load(a);
  expect((screen.getByLabelText('校对文字') as HTMLTextAreaElement).value).toBe(a);
  fireEvent.change(editor,{target:{value:''}});
  fireEvent.click(screen.getByText('加入原文'));
  await load(b);
  await load(b);
  expect(editor.value).toBe('[文字 00:00] '+a+'\n[文字 00:00] '+b);
});

it('keeps an unreadable draft, checks a changed link and transfers it once without asking again',async()=>{
  localStorage.removeItem('chives.ideas.draft.v1');
  const actions:Record<string,string>[]=[];
  vi.stubGlobal('fetch',vi.fn(async(_u,init)=>{
    const data=JSON.parse(init.body);actions.push(data);
    if(data.action==='probe'){
      if(data.url.includes('bad'))throw Error('blocked');
      return jsonResponse({platform:'雪球',kind:'公开正文',characters:420});
    }
    if(data.action==='start')return jsonResponse({id:'studio'});
    return jsonResponse({items:[]});
  }));
  const renderPortal=()=>render(<IdeaDesk/>);
  const first=renderPortal();
  expect(screen.queryByText(/本机材料校对与样本研究/)).toBeNull();
  expect(screen.queryByText(/可尝试解析公开内容/)).toBeNull();
  fireEvent.change(screen.getByLabelText('外部链接'),{target:{value:'https://bad.example/demo'}});
  fireEvent.change(screen.getByLabelText(/想法与测试要求/),{target:{value:'要求交易成本翻倍'}});
  fireEvent.click(screen.getByText('开始验证'));
  expect(await screen.findByText(/链接不可读，请检查该链接是否可由AI读取/)).toBeTruthy();
  expect(actions.some(a=>a.action==='start')).toBe(false);
  first.unmount();renderPortal();
  expect((screen.getByLabelText(/想法与测试要求/) as HTMLTextAreaElement).value).toBe('要求交易成本翻倍');
  fireEvent.change(screen.getByLabelText('外部链接'),{target:{value:'https://xueqiu.com/123'}});
  fireEvent.click(screen.getByText('测试可读性'));await screen.findByText(/公开正文 · 420/);
  fireEvent.click(screen.getByText('开始验证'));
  await waitFor(()=>expect(location.hash).toContain('session=studio'));
  expect(actions.filter(a=>a.action==='probe')).toHaveLength(2);
  expect(actions.filter(a=>a.action==='start')).toMatchObject([{mode:'validate',notes:'要求交易成本翻倍',url:'https://xueqiu.com/123'}]);
  expect(localStorage.getItem('chives.ideas.draft.v1')).toBeNull();
  sessionStorage.removeItem('chives.validation.current');
});

it('opens a local report from history and branches into adjustments',async()=>{
 const actions:Record<string,string>[]=[];
 const info={id:'case',created:0,title:'样本策略',origin:'公开材料',total:10,dd:1};
 vi.stubGlobal('fetch',vi.fn(async(_u,init)=>{
   const data=JSON.parse(init.body);actions.push(data);
   if(data.action==='report')return jsonResponse({info,path:'/local/report.html',html:'<h2>研究看板</h2>'});
   if(data.action==='fork')return jsonResponse({id:'copy'});
   return jsonResponse({items:data.action==='reports'?[info]:[]});
 }));
 render(<IdeaDesk/>);
 fireEvent.click(await screen.findByText('样本策略'));
 const frame=await screen.findByTitle('三年历史模拟研究看板');
 expect(frame.getAttribute('sandbox')).toBe('');
 expect(frame.getAttribute('srcdoc')).toContain('研究看板');
 fireEvent.click(screen.getByText('继续创建Bot'));
 await waitFor(()=>expect(location.hash).toContain('session=copy'));
 expect(actions.at(-1)).toEqual({action:'fork',reportId:'case'});
});
