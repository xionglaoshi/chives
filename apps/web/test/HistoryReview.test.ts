import {afterEach,expect,it,vi} from 'vitest';
import {reviewFetch} from '../src/components/deskApi';

afterEach(()=>vi.unstubAllGlobals());
it.each([false,true])('只在允许结转并明确确认后使用原请求创建，确认=%s',async keep=>{
  vi.stubGlobal('prompt',vi.fn(()=>'3'));
  vi.stubGlobal('confirm',vi.fn(()=>keep));
  const send=vi.fn(async (_url:string,init:RequestInit)=>{
    const headers=new Headers(init.headers);
    if(headers.get('X-Chives-Simulate')==='3')
      return Response.json({historyReview:{allowed:true,receipt:'review'}});
    expect(headers.get('X-Chives-Reviewed')).toBe('review');
    expect(init.body).toBe('same');
    return Response.json({id:'test'});
  });
  vi.stubGlobal('fetch',send);
  const request=reviewFetch('/install',{method:'POST',body:'same'});
  if(keep)expect(await (await request).json()).toEqual({id:'test'});
  else await expect(request).rejects.toThrow('未创建');
  expect(send).toHaveBeenCalledTimes(keep?2:1);
});
it('缺少证据时保留报告并禁止提交',async()=>{
  vi.stubGlobal('prompt',()=> '3');
  const send=vi.fn(async()=>Response.json({historyReview:{allowed:false,reason:'缺盘口'}}));
  vi.stubGlobal('fetch',send);
  await expect(reviewFetch('/install',{})).rejects.toThrow('缺盘口');
  expect(send).toHaveBeenCalledTimes(1);
});
