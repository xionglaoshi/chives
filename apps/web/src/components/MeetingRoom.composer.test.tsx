// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {MeetingRoom} from './MeetingRoom';

const closeDescriptor=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close');
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:()=>{}});
});
afterEach(()=>{cleanup();if(closeDescriptor)Object.defineProperty(HTMLDialogElement.prototype,'close',closeDescriptor);else Reflect.deleteProperty(HTMLDialogElement.prototype,'close');vi.restoreAllMocks();vi.unstubAllGlobals();});

it('retains a draft through opening, error, retry and closed history; only submit continues the same meeting',async()=>{
  let resolve!: (response:Response)=>void;
  const fetch=vi.fn(()=>new Promise<Response>(r=>{resolve=r;}));
  vi.stubGlobal('fetch',fetch);

  const id='12340000-0000-4000-8000-000000000000',at='2026-12-04T00:00:00.000Z';
  history.replaceState(null,'','#/workspace/meeting?id='+id);
  const screen=render(<MeetingRoom bots={[]}/>);
  const f=screen.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
  fireEvent.change(f,{target:{value:'历史会议的新问题'}});
  expect((screen.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(true);
  await act(async()=>resolve(Response.json({error:{message:'断线'}},{status:503})));
  fireEvent.click(screen.getByRole('button',{name:'重试打开会议'}));
  const m={id,phase:'closed',at,end:at,topic:'历史议题',rounds:[{id:'r',at,files:[],question:'第一轮',speeches:[],state:'done',summary:''}],revision:1};
  await act(async()=>resolve(Response.json({meeting:m,history:[],live:''})));
  expect(screen.getByRole('textbox',{name:'给 Bot 发消息'})).toBe(f);
  expect(f.value).toBe('历史会议的新问题');
  expect(fetch.mock.calls.length).toBe(2);
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/'+id+'/question'),expect.objectContaining({
    method:'POST',body:expect.stringContaining('"resume":true'),
  })));
});

it.each(['closing','close-failed'])('keeps the meeting draft editable during %s without submitting',async phase=>{
  const at='2026-12-04T00:00:00.000Z',id='existing';
  const meeting={id,at,phase,topic:'会后整理',rounds:[{id:'r',files:[],question:'议题',speeches:[],state:'done'}],revision:2};
  const fetch=vi.fn(async()=>Response.json({meeting,history:[],live:''}));vi.stubGlobal('fetch',fetch);
  history.replaceState(null,'','#/workspace/meeting?id='+id);
  const screen=render(<MeetingRoom bots={[]}/>);
  await screen.findByRole('heading',{name:'Chives会议室'});
  const input=screen.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:'下一个议题'}});
  fireEvent.keyDown(input,{key:'Enter'});
  expect((screen.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(true);
  expect(input.disabled).toBe(false);expect(input.value).toBe('下一个议题');
  expect(fetch).toHaveBeenCalledTimes(1);
});
