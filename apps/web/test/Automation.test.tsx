import {act,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {Automation,PublicIdentitySync} from '../src/components/Automation';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
const status=(ack=2,problem='')=>({uid:'test_owner',pending:2-ack,problem,bots:[{bot:'demo',seq:2,ack}]});
const reply=(value:unknown)=>({ok:true,json:async()=>value});
async function mount(){
 vi.useFakeTimers();
 const read=vi.fn(async()=>reply(status(1,'HTTP 503')));
 const fetch=vi.fn(async(url:string)=>{
  if(url.endsWith('/automation'))return reply([{bot:'*',name:'全局',calls:{daily:0,monthly:0},budget:{enabled:true,dailyCalls:null,monthlyCalls:null}}]);
  if(url.endsWith('/sync'))return reply(status());
  return read();
 });
 vi.stubGlobal('fetch',fetch);
 let unmount=()=>{};
 await act(async()=>{unmount=render(<><PublicIdentitySync/><Automation/></>).unmount;});
 return {read,fetch,unmount};
}
const tick=()=>act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
it('shows both the retry count and error, then refreshes acknowledgements without overwriting edits or writing',async()=>{
 const {read,fetch,unmount}=await mount();
 expect(screen.getByText(/HTTP 503/)).toBeTruthy();
 expect(screen.getByText(/有 1 条记录等待上传/)).toBeTruthy();
 const input=screen.getByLabelText('每日上限') as HTMLInputElement;
 fireEvent.change(input,{target:{value:'17'}});
 read.mockResolvedValue(reply(status()));
 await tick();
 expect(screen.getByText(/服务端已确认 2 \/ 2/)).toBeTruthy();
 expect(screen.queryByText(/HTTP 503/)).toBeNull();
 expect(input.value).toBe('17');
 expect(fetch.mock.calls.map(([url])=>url.split('/').pop())).toEqual(['status','automation','status']);
 unmount();
 await tick();
 expect(read).toHaveBeenCalledTimes(2);
});
it('marks retained counts stale on read failure and recovers on reconnect',async()=>{
 const {read}=await mount();
 read.mockRejectedValueOnce(Error('offline'));
 await tick();
 expect(screen.getByText(/上次读取结果/)).toBeTruthy();
 expect(screen.getByText(/服务端已确认 1 \/ 2/)).toBeTruthy();
 read.mockResolvedValue(reply(status()));
 await act(async()=>{window.dispatchEvent(new Event('online'));});
 expect(screen.queryByText(/上次读取结果/)).toBeNull();
 expect(screen.getByText(/服务端已确认 2 \/ 2/)).toBeTruthy();
});
it('ignores an older poll after a manual sync and clears the success notice on revocation',async()=>{
 const {read}=await mount();
 let finish!:(value:ReturnType<typeof reply>)=>void;
 read.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 await tick();
 await act(async()=>{fireEvent.click(screen.getByText('检查并同步'));});
 await act(async()=>finish(reply(status(1))));
 expect(screen.getByText(/服务器已确认本机写入权限/)).toBeTruthy();
 expect(screen.getByText(/服务端已确认 2 \/ 2/)).toBeTruthy();
 read.mockResolvedValue(reply(status(2,'HTTP 403')));
 await tick();
 expect(screen.queryByText(/服务器已确认本机写入权限/)).toBeNull();
 expect(screen.getByText(/HTTP 403/)).toBeTruthy();
});
it('only polls while visible and refreshes on returning to the tab',async()=>{
 const {read}=await mount();
 const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
 await tick();
 expect(read).toHaveBeenCalledTimes(1);
 hidden.mockReturnValue(false);
 await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
 expect(read).toHaveBeenCalledTimes(2);
});
