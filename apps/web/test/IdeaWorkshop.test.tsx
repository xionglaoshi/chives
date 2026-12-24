import {IdeaDesk} from '../src/components/IdeaDesk';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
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
