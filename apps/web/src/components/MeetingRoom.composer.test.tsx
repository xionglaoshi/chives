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

it('selects a participant without submitting and keeps the tools outside the form',async()=>{
 const meeting={id:'room',phase:'open',rounds:[],revision:1};
 const fetch=vi.fn(async()=>Response.json({meeting,history:[],live:''}));vi.stubGlobal('fetch',fetch);
 history.replaceState(null,'','#/workspace/meeting');
 const view=render(<MeetingRoom bots={[]}/>);
 await view.findByRole('button',{name:/风控总监/});
 const input=view.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
 fireEvent.change(input,{target:{value:'@风控'}});
 fireEvent.keyDown(input,{key:'Enter'});
 expect(input.value).toBe('@风控总监 ');
 expect(fetch).toHaveBeenCalledTimes(1);
 const tools=view.getByRole('button',{name:'会议工具'});
 expect(tools.closest('form')).toBeNull();
 fireEvent.click(tools);expect(view.getByRole('button',{name:'发起投票'})).toBeTruthy();
});

it.each([false,true])('shares chat follow-up timing and acceptance after the first meeting turn (touch=%s)',async touch=>{
 vi.stubGlobal('matchMedia',()=>({matches:touch,addEventListener(){},removeEventListener(){}}));
 vi.useFakeTimers();
 try {
  const at='2026-12-07T00:00:00Z',draft='还需要核对哪些数据？';
  const first={id:'r1',at,question:'先核对口径',files:[],speeches:[],summary:'先核实数据来源',state:'done'};
  let sent=false;
  const suggest=vi.fn(()=>Response.json({draft}));
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
   if(url.endsWith('/suggest'))return suggest();
   if(url.endsWith('/question'))sent=true;
   return Response.json({meeting:{id:'room',at,phase:'open',rounds:sent?[first]:[],revision:sent?2:1},history:[],live:''});
  }));
  history.replaceState(null,'','#/workspace/meeting');
  const view=render(<MeetingRoom bots={[]}/>);
  const tick=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});};
  await tick(0);await tick(31000);expect(suggest).not.toHaveBeenCalled();
  const input=view.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:first.question}});
  fireEvent.keyDown(input,{key:'Enter'});await tick(0);
  await tick(29000);fireEvent.pointerMove(input);await tick(999);
  expect(suggest).not.toHaveBeenCalled();
  await tick(1);expect(suggest).toHaveBeenCalledTimes(1);
  expect(input.value).toBe('');
  if(touch){
   expect(input.placeholder).toBe(draft);
   fireEvent.click(view.getByRole('button',{name:'使用建议'}));
  }else{
   expect(view.getByText('【按Tab键 编辑该提示词】')).toBeTruthy();
   fireEvent.keyDown(input,{key:'Tab'});
  }
  expect(input.value).toBe(draft);
  fireEvent.change(input,{target:{value:''}});await tick(151000);
  expect(suggest).toHaveBeenCalledTimes(1);
 }finally{vi.useRealTimers();}
});
