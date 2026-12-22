import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {ModelDeviceLogin} from '../src/settings/model-device-login.js';

it('binds device grants to the initiating origin and refreshes the inference token once',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-oauth-'));
  const origin='http://127.0.0.1:8888';
  const fetch=vi.spyOn(globalThis,'fetch');
  vi.useFakeTimers();
  try{
    const service=new ModelDeviceLogin(dir);
    fetch.mockResolvedValueOnce(Response.json({device_code:'private',user_code:'PUBLIC',
      verification_uri:'https://auth.x.ai/activate',expires_in:120,interval:2}));
    const login=await service.start('xai',origin);
    expect(login).toMatchObject({code:'PUBLIC',interval:2000});
    expect(login).not.toHaveProperty('device_code');
    await expect(service.poll(login.state,'https://different.test')).rejects.toMatchObject({code:'model_oauth_expired'});
    await expect(service.poll(login.state,origin)).resolves.toBeNull();
    vi.advanceTimersByTime(2000);
    fetch.mockResolvedValueOnce(Response.json({access_token:'original',refresh_token:'refresh',expires_in:40}));
    const connection=await service.poll(login.state,origin);
    expect(connection).toMatchObject({provider:'xai',model:'grok-4.6'});
    await expect(service.poll(login.state,origin)).rejects.toMatchObject({code:'model_oauth_expired'});

    fetch.mockResolvedValueOnce(Response.json({access_token:'replacement',refresh_token:'new-refresh',expires_in:3600}))
      .mockResolvedValueOnce(Response.json({output:[]})).mockResolvedValueOnce(Response.json({output:[]}));
    const signal=new AbortController().signal;
    const forward=()=>service.forward(connection!.key,'xai','responses',{input:'OK'},signal);
    await Promise.all([forward(),forward()]);
    expect(fetch.mock.calls.map(([url])=>url)).toEqual([
      'https://auth.x.ai/oauth2/device/code','https://auth.x.ai/oauth2/token','https://auth.x.ai/oauth2/token',
      'https://api.x.ai/v1/responses','https://api.x.ai/v1/responses',
    ]);
    expect(fetch.mock.calls.at(-1)?.[1]?.headers).toMatchObject({Authorization:'Bearer replacement'});
    await expect(service.forward(connection!.key,'nous','models',undefined,signal)).rejects.toMatchObject({code:'model_oauth_key'});
    service.remove(connection!.key);
    await expect(forward()).rejects.toMatchObject({code:'model_oauth_key'});
  }finally{fetch.mockRestore();vi.useRealTimers();rmSync(dir,{recursive:true,force:true});}
});

it('rejects mismatched MiniMax PKCE state and foreign verification links',async()=>{
  const service=new ModelDeviceLogin(tmpdir());
  const response={user_code:'PUBLIC',verification_uri:'https://api.minimax.io/activate',expired_in:120};
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(Response.json({...response,state:'other'}))
    .mockImplementationOnce(async(_url,options)=>{
      const state=(options?.body as URLSearchParams).get('state');
      return Response.json({...response,state,verification_uri:'https://unrelated.test/activate'});
    });
  try{
    for(let i=0;i<2;i++)await expect(service.start('minimax-global','http://127.0.0.1:8888')).rejects.toMatchObject({code:'model_oauth_start'});
  }finally{fetch.mockRestore();}
});
