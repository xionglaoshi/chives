import {createHash} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {redeemOpenRouterLogin,startOpenRouterLogin} from '../src/settings/openrouter-login.js';

const origin='http://127.0.0.1:8888';
const callback=origin+'/provider-callback.html';

afterEach(()=>vi.unstubAllGlobals());

describe('OpenRouter login',()=>{
  it('exchanges a code once using the original PKCE verifier',async()=>{
    const fetchMock=vi.fn(async (_url:string,_init:RequestInit)=>Response.json({key:'sk-or-test'}));
    vi.stubGlobal('fetch',fetchMock);
    const {state,url}=startOpenRouterLogin(callback,origin);
    const authorization=new URL(url);
    expect(authorization.origin).toBe('https://openrouter.ai');
    expect(new URL(authorization.searchParams.get('callback_url')!).searchParams.get('model_login')).toBe(state);
    await expect(redeemOpenRouterLogin(state,'code','http://localhost:8888')).rejects.toMatchObject({code:'model_login_expired'});
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(redeemOpenRouterLogin(state,'code',origin)).resolves.toBe('sk-or-test');
    const [endpoint,{body}]=fetchMock.mock.calls[0]!;
    expect(endpoint).toBe('https://openrouter.ai/api/v1/auth/keys');
    const grant=JSON.parse(String(body));
    expect(grant).toMatchObject({code:'code',code_challenge_method:'S256'});
    expect(createHash('sha256').update(grant.code_verifier).digest('base64url')).toBe(authorization.searchParams.get('code_challenge'));
    await expect(redeemOpenRouterLogin(state,'code',origin)).rejects.toMatchObject({code:'model_login_expired'});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a callback outside the workbench',()=>{
    expect(()=>startOpenRouterLogin('https://example.com/provider-callback.html',origin)).toThrow();
    expect(()=>startOpenRouterLogin(callback+'?model_login=foreign',origin)).toThrow();
  });
});
