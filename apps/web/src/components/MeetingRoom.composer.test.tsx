// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {MeetingRoom} from './MeetingRoom';
import {makeBot} from '../../test/testUtils';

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
  fireEvent.click(screen.getByRole('button',{name:'历史会议'}));
  expect(screen.getByText('结束后可在这里回看。').closest('section')?.hidden).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'会议纪要'}));
  expect(screen.getByText('结束后可在这里回看。').closest('section')?.hidden).toBe(true);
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
 await view.findByRole('button',{name:/主升浪/});
 const input=view.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
 fireEvent.change(input,{target:{value:'@主升'}});
 fireEvent.keyDown(input,{key:'Enter'});
 expect(input.value).toBe('@主升浪 ');
 expect(fetch).toHaveBeenCalledTimes(1);
 const tools=view.getByRole('button',{name:'会议工具'});
 expect(tools.closest('form')).toBeNull();
 fireEvent.click(tools);expect(view.getByRole('button',{name:'发起投票'})).toBeTruthy();
});

it('adds and removes a Bot during a round without clearing the meeting or draft',async()=>{
 const id='work-room';
 history.replaceState(null,'','#/workspace/meeting?id='+id);
 Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true;}});
 Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.open=false;}});
 const meeting={id,phase:'open',topic:'议题',participants:{advisor:'总顾问',wave_fund:'主升浪'},
  attendees:['advisor'],revision:1,rounds:[{id:'r',at:'2026-12-10T03:00:00Z',question:'进行中的议题',
    state:'working',files:[],speeches:[],summary:''}]};
 const fetch=vi.fn(async(path:string)=>{
  if(path.endsWith('/invite')){meeting.attendees.push('wave_fund');meeting.revision++;}
  if(path.endsWith('/remove')){meeting.attendees=['advisor'];meeting.revision++;}
  return Response.json({meeting,history:[],live:''});
 });
 vi.stubGlobal('fetch',fetch);
 try{
  const view=render(<MeetingRoom bots={[makeBot({id:'advisor',name:'总顾问'}),makeBot({id:'wave_fund',name:'主升浪'})]}/>);
  const add=await view.findByRole('button',{name:'添加 Bot'});
  expect(view.queryByRole('button',{name:/^主升浪，/})).toBeNull();
  const input=view.getByRole('textbox',{name:'给 Bot 发消息'}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:'下一轮草稿'}});
  fireEvent.click(add);
  fireEvent.click(view.getByRole('button',{name:'添加 主升浪'}));
  await view.findByRole('button',{name:'移出 主升浪'});
  expect(add.previousElementSibling?.getAttribute('data-seat')).toBe('wave_fund');
  expect(add.nextElementSibling).toBeNull();
  fireEvent.click(view.getByRole('button',{name:'移出 主升浪'}));
  await view.findByRole('button',{name:'添加 主升浪'});
  fireEvent.click(view.getByRole('button',{name:'关闭'}));
  expect(input.value).toBe('下一轮草稿');
  expect(view.getByText('进行中的议题')).toBeTruthy();
  expect(view.queryByRole('button',{name:/^主升浪，/})).toBeNull();
  expect(add.previousElementSibling?.getAttribute('data-seat')).toBe('advisor');
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/'+id+'/remove'),expect.objectContaining({method:'POST'}));
 }finally{Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');}
});

it('moves only the opened seat after five idle seconds and leaves the other nine unread seats first',async()=>{
 vi.stubGlobal('matchMedia',(query:string)=>({matches:query.includes('prefers-reduced-motion'),addEventListener(){},removeEventListener(){}}));
 vi.useFakeTimers();
 try {
  vi.spyOn(document,'hidden','get').mockReturnValue(false);
  const raised=Array.from({length:10},(_,index)=>({id:'fund_'+index,name:'经理'+(index+1),fundNetAssetValue:1.1-index/100}));
  const bots=[makeBot({id:'advisor',name:'总顾问'}),...raised.map(bot=>makeBot(bot)),
    makeBot({id:'thinking_fund',name:'思考中经理',fundNetAssetValue:1.4})];
  const at='2026-12-10T04:00:00Z',room='abc',roundId='12340000-0000-4000-8000-000000000000';
  const speech=(bot:string,state:string,text='')=>({bot,state,text,task:'测试任务',note:''});
  const rounds=[{id:roundId,at,question:'议题',files:[],summary:'',state:'working',speeches:[
   ...raised.map(bot=>speech(bot.id,'raised',bot.name+'的发言')),
   speech('thinking_fund','thinking'),
  ]}];
  let revision=1;
  const fetch=vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>(async url=>{
   if(url.endsWith('/read')){rounds[0]!.speeches[0]!.state='read';revision++;}
   return Response.json({meeting:{id:room,phase:'open',at,revision,rounds,
    participants:Object.fromEntries(bots.map(bot=>[bot.id,bot.name]))},history:[],live:''});
  });
  vi.stubGlobal('fetch',fetch);
  history.replaceState(null,'','#/workspace/meeting?id='+room);
  const view=render(<MeetingRoom bots={bots}/>);
  const tick=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});};
  await tick(0);
  const order=()=>Array.from(view.container.querySelectorAll('.meeting-seats button[data-seat]')).map(el=>el.getAttribute('data-seat'));
  const acknowledgements=()=>fetch.mock.calls.filter(([url])=>url.endsWith('/read'));
  expect(order()).toEqual(['advisor',...raised.map(bot=>bot.id),'thinking_fund']);
  fireEvent.click(view.getByRole('button',{name:'经理1，已举手'}));
  expect(view.getByText('经理1的发言')).toBeTruthy();
  await tick(3000);
  fireEvent.pointerMove(view.getByText('经理1的发言'));
  await tick(4999);
  expect(acknowledgements()).toHaveLength(0);
  await tick(1);
  expect(acknowledgements()).toHaveLength(1);
  expect(JSON.parse(String(acknowledgements()[0]![1]!.body))).toEqual({bot:'fund_0',roundIds:[roundId]});
  expect(view.getByRole('button',{name:'经理1，已读'})).toBeTruthy();
  expect(view.getAllByRole('button',{name:/经理\d+，已举手/})).toHaveLength(9);
  expect(order()).toEqual(['advisor',...raised.slice(1).map(bot=>bot.id),'thinking_fund','fund_0']);
 } finally {vi.useRealTimers();}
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

it('drops a stale upload failure and stops sending files after opening a different meeting',async()=>{
 let room='first';
 let signal:AbortSignal|null|undefined;
 let fail!:(cause:Error)=>void;
 vi.stubGlobal('fetch',vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>{
   if(String(url).endsWith('/uploads'))return new Promise<Response>((_,reject)=>{signal=init?.signal;fail=reject;});
   return Response.json({meeting:{id:room,phase:'open',rounds:[],revision:1},history:[],live:''});
 }));
 history.replaceState(null,'','#/workspace/meeting');
 const view=render(<MeetingRoom bots={[]}/>);
 await view.findByRole('button',{name:/主升浪/});
 const upload=()=>view.getByRole('button',{name:'上传文件'}) as HTMLButtonElement;
 fireEvent.change(view.container.querySelector('input.composer__file-input')!,{target:{files:[new File(['x'],'旧会.txt')]}});
 expect(upload().disabled).toBe(true);
 room='second';
 await act(async()=>{window.dispatchEvent(new Event('chives-start-meeting'));});
 expect(signal?.aborted).toBe(true);
 expect(upload().disabled).toBe(false);
 await act(async()=>fail(Error('旧会文件上传失败')));
 expect(view.queryByText(/旧会文件上传失败/)).toBeNull();
});
