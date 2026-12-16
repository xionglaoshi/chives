import {afterEach,expect,it,vi} from 'vitest';
import {ModelAccountReader} from '../src/settings/model-account.js';
import type {ModelProviderConfig} from '../src/settings/model-provider.js';

const deepseek:ModelProviderConfig={baseURL:'https://api.deepseek.com/v1',api:'openai-completions',model:'deepseek-flash',deepseekThinking:true};
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

it('shares a balance request across models and refreshes it at most once per hour',async()=>{
  vi.useFakeTimers();
  const request=vi.fn(async()=>Response.json({balance_infos:[{currency:'CNY',total_balance:'12.34'}]}));
  vi.stubGlobal('fetch',request);
  const reader=new ModelAccountReader(async()=>({kind:'unavailable',reason:'unsupported'}));
  const first=reader.read(deepseek,'test-key');
  expect(reader.read({...deepseek,model:'deepseek-pro'},'test-key')).toBe(first);
  await expect(first).resolves.toEqual({kind:'balance',amounts:[{currency:'CNY',value:'12.34'}]});
  vi.advanceTimersByTime(3599999);
  await reader.read(deepseek,'test-key');
  expect(request).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await reader.read(deepseek,'test-key');
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not send keys to unrecognized billing hosts and reports RAM requirements',async()=>{
  const request=vi.fn();
  vi.stubGlobal('fetch',request);
  const reader=new ModelAccountReader(async()=>({kind:'unavailable',reason:'unsupported'}));
  await expect(reader.read({...deepseek,baseURL:'https://api.deepseek.com.example.test/v1'},'key')).resolves.toEqual({kind:'unavailable',reason:'unsupported'});
  await expect(reader.read({...deepseek,baseURL:'https://dashscope.aliyuncs.com/compatible-mode/v1'},'key')).resolves.toEqual({kind:'unavailable',reason:'ram'});
  expect(request).not.toHaveBeenCalled();
});

it('uses a separately configured RAM credential for the Alibaba Cloud account balance',async()=>{
  const request=vi.fn(async()=>Response.json({Success:true,Data:{AvailableCashAmount:'52.10',AvailableAmount:'100.00',Currency:'CNY'}}));
  vi.stubGlobal('fetch',request);
  const reader=new ModelAccountReader(async()=>({kind:'unavailable',reason:'unsupported'}));
  const config={...deepseek,baseURL:'https://dashscope.aliyuncs.com/compatible-mode/v1'};
  await expect(reader.read(config,'inference-key')).resolves.toEqual({kind:'unavailable',reason:'ram'});
  const billing={accessKeyId:'fixture-id',accessKeySecret:'fixture-secret',securityToken:'fixture-token'};
  await expect(reader.read(config,'inference-key',billing)).resolves.toEqual({kind:'balance',amounts:[{currency:'CNY',value:'52.10'}]});
  expect(request).toHaveBeenCalledExactlyOnceWith('https://business.aliyuncs.com/',expect.objectContaining({
    method:'POST',redirect:'error',headers:expect.objectContaining({
      Authorization:expect.stringContaining('Credential=fixture-id'),
      'x-acs-action':'QueryAccountBalance','x-acs-security-token':'fixture-token',
    }),
  }));
  const serialized=JSON.stringify(request.mock.calls);
  expect(serialized).not.toContain('inference-key');
  expect(serialized).not.toContain('fixture-secret');
});

it('retries a failed subscription lookup after 30 seconds and keeps a successful result',async()=>{
  vi.useFakeTimers();
  const account={kind:'weekly',remaining:99,resetsAt:1797401187000} as const;
  const lookup=vi.fn<()=>Promise<typeof account>>()
    .mockRejectedValueOnce(new Error('temporary upstream failure'))
    .mockResolvedValue(account);
  const reader=new ModelAccountReader(lookup);
  const config={...deepseek,api:'openai-codex-subscription' as const,baseURL:'https://chatgpt.com/backend-api'};
  await expect(reader.read(config,'')).resolves.toEqual({kind:'unavailable',reason:'request'});
  vi.advanceTimersByTime(29_999);
  await reader.read(config,'');
  expect(lookup).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await expect(reader.read(config,'')).resolves.toEqual(account);
  vi.advanceTimersByTime(60_000);
  await expect(reader.read(config,'')).resolves.toEqual(account);
  expect(lookup).toHaveBeenCalledTimes(2);
});
