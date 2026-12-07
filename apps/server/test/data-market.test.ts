import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {providers,publicProviders} from '../src/settings/data-providers.js';
import {addProvider,installed,manageConnection,mountConnections} from '../src/settings/mcp-connections.js';
import {startLogin,redeemLogin,savedLogin} from '../src/settings/provider-oauth.js';
import * as mcp from '../src/settings/mcp-client.js';

const dirs:string[]=[];
function temp(){const dir=mkdtempSync(join(tmpdir(),'chives-market-'));dirs.push(dir);return dir;}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
it('shows the catalog once per vendor and counts overlapping markets',()=>{
  expect(new Set(publicProviders.map(p=>p.id)).size).toBe(32);
  expect(['US','CN','HK','global'].map(r=>providers.filter(p=>p.regions.some(s=>s===r)).length)).toEqual([16,7,4,23]);
});
it('mounts only the tools the key can access and preserves a working connection on rejected replacement',async()=>{
  const dir=temp();
  vi.stubEnv('CHIVES_MCP_POLICY','approved');
  const spy=vi.spyOn(mcp,'discover').mockImplementation(async spec=>{
    if(!('url' in spec)||!(spec.url.endsWith('/a-share')||spec.url.endsWith('/meta')))throw Error('no entitlement');
    expect(spec.headers['X-api-key']).toBe('fixture-key');
    return ['daily_quotes'];
  });
  const result=await addProvider(dir,'hithink-finance','fixture-key');
  expect(result).toMatchObject({connected:2,total:6,marketAccess:true});
  expect(JSON.stringify(result)).not.toContain('fixture-key');
  expect(statSync(join(dir,'secrets/mcp-connections.json')).mode&0o777).toBe(0o600);
  expect(mountConnections(dir,[result.id])).toHaveLength(2);
  spy.mockRejectedValue(Error('no entitlement'));
  await expect(addProvider(dir,'hithink-finance','new-key')).rejects.toThrow();
  expect(installed(dir)[0]?.revision).toBe(result.revision);
  await manageConnection(dir,{action:'toggle',enabled:false,id:result.id,revision:result.revision},[]);
  expect(mountConnections(dir,[result.id])).toEqual([]);
});
it('exchanges the matching browser callback using PKCE and rejects reuse',async()=>{
  const dir=temp(),origin='http://127.0.0.1:8888',issuer='https://issuer.example',callback=origin+'/provider-callback.html';
  const resource=providers.find(p=>p.id==='quartr')!.urls[0]!;
  const metadata={issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',registration_endpoint:issuer+'/register',
    response_types_supported:['code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']};
  vi.stubGlobal('fetch',async (url:URL|string,init?:RequestInit)=>{
    const path=new URL(url).pathname;
    if(path.includes('/.well-known/oauth-protected-resource'))return Response.json({resource,authorization_servers:[issuer]});
    if(path.includes('/.well-known/'))return Response.json(metadata);
    if(path==='/register')return Response.json({client_id:'chives-test',...JSON.parse(String(init?.body))},{status:201});
    if(path==='/token'){
      const params=new URLSearchParams(String(init?.body));
      expect(params.get('code_verifier')!.length).toBeGreaterThan(30);expect(params.get('redirect_uri')).toBe(callback);
      return Response.json({access_token:'sample-access',refresh_token:'sample-refresh',token_type:'Bearer'});
    }
    throw Error('unexpected '+path);
  });
  await expect(startLogin('quartr','https://unrelated.example/provider-callback.html',origin)).rejects.toThrow();
  const login=await startLogin('quartr',callback,origin),url=new URL(login.url);
  expect(url.searchParams.get('state')).toBe(login.state);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  await expect(redeemLogin(dir,login.state,'sample-code','https://other.example')).rejects.toThrow();
  const session=await redeemLogin(dir,login.state,'sample-code',origin);
  expect((await savedLogin(dir,session.oauthId).tokens())?.access_token).toBe('sample-access');
  expect(readFileSync(join(dir,'secrets/provider-'+session.oauthId+'.json'),'utf8')).not.toContain('verifier');
  await expect(redeemLogin(dir,login.state,'sample-code',origin)).rejects.toThrow();
});
