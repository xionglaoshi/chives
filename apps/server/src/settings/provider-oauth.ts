import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { AppError } from '../errors.js';
import { getProvider } from './data-providers.js';

type Credentials = { redirect:string; client?:OAuthClientInformationMixed; tokens?:OAuthTokens; verifier?:string; discovery?:OAuthDiscoveryState };
type Pending = { source:string; expires:number; credentials:Credentials };
const pending = new Map<string,Pending>();
function driver(read:()=>Credentials,change:(patch:Partial<Credentials>)=>void,state?:string,onRedirect?:(url:string)=>void):OAuthClientProvider {
  const redirect=read().redirect;
  return {
    redirectUrl:redirect,
    clientMetadata:{client_name:'Chives',redirect_uris:[redirect],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'},
    ...(state?{state:()=>state}:{}),
    clientInformation:()=>read().client, saveClientInformation:client=>change({client}),
    tokens:()=>read().tokens, saveTokens:tokens=>{
      const prior=read().tokens;
      change({tokens:!tokens.refresh_token && prior?.refresh_token && prior.issuer===tokens.issuer?{...tokens,refresh_token:prior.refresh_token}:tokens});
    },
    discoveryState:()=>read().discovery, saveDiscoveryState:discovery=>change({discovery}),
    saveCodeVerifier:verifier=>change({verifier}),codeVerifier:()=>read().verifier??'',
    redirectToAuthorization:url=>{
      if(!onRedirect||url.protocol!=='https:')throw new AppError(401,'oauth_again','请在数据市场重新登录该供应商。');
      onRedirect(url.href);
    }
  };
}
const keyFile=(data:string,id:string)=>join(data,'secrets','provider-'+id+'.json');
function save(data:string,id:string,value:Credentials){
  mkdirSync(join(data,'secrets'),{recursive:true,mode:0o700});
  const path=keyFile(data,id),tmp=path+'.'+randomUUID();
  try { writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});renameSync(tmp,path); } finally {rmSync(tmp,{force:true});}
}
export function forgetLogin(data:string,id:string){rmSync(keyFile(data,id),{force:true});}
export function savedLogin(data:string,id:string){
  const read=()=>JSON.parse(readFileSync(keyFile(data,id),'utf8')) as Credentials;
  if(!existsSync(keyFile(data,id)))throw new AppError(401,'oauth_again','请在数据市场重新登录该供应商。');
  return driver(read,patch=>save(data,id,{...read(),...patch}));
}
const oauthFetch:typeof fetch=(input,init)=>fetch(input,{...init,signal:AbortSignal.timeout(12000)});
export async function startLogin(source:unknown,callback:unknown,origin:string|undefined){
  const provider=getProvider(source);
  if(!provider||provider.access!=='oauth')throw new AppError(400,'oauth_provider','该连接不使用网页登录。');
  const url=typeof callback==='string'&&URL.canParse(callback)?new URL(callback):null;
  if(!url||!origin||url.origin!==origin||url.username||url.password||url.search||url.hash||!/^\/([a-z0-9][a-z0-9_-]{0,62}\/)?provider-callback\.html$/.test(url.pathname))
    throw new AppError(400,'oauth_callback','请从当前 Chives 页面开始登录。');
  for(const [key,value] of pending)if(value.expires<=Date.now())pending.delete(key);
  if(pending.size>=64)throw new AppError(429,'oauth_pending','等待登录的请求较多，请稍后再试。');
  const state='chives_market_'+randomUUID(), credentials:Credentials={redirect:url.href};
  let loginUrl='';
  const client=driver(()=>credentials,patch=>Object.assign(credentials,patch),state,target=>{loginUrl=target;});
  try {
    await auth(client,{serverUrl:provider.urls[0]!,fetchFn:oauthFetch});
  } catch {
    throw new AppError(422,'oauth_start','无法启动供应商登录。请核对网络，以及供应商是否允许此 Chives 客户端注册。');
  }
  if(!loginUrl)throw new AppError(422,'oauth_redirect','供应商未返回登录地址。');
  pending.set(state,{source:provider.id,expires:Date.now()+10*60_000,credentials});
  return {state,url:loginUrl};
}
export async function redeemLogin(data:string,state:unknown,code:unknown,origin:string|undefined){
  const session=typeof state==='string'?pending.get(state):undefined;
  if(!session||session.expires<=Date.now()||new URL(session.credentials.redirect).origin!==origin||typeof code!=='string'||!code||code.length>8192)
    throw new AppError(400,'oauth_session','本次登录已失效，请重新点击供应商的接入按钮。');
  pending.delete(String(state));
  const provider=getProvider(session.source)!;
  const credentials=session.credentials,client=driver(()=>credentials,patch=>Object.assign(credentials,patch));
  try{
    await auth(client,{serverUrl:provider.urls[0]!,authorizationCode:code,fetchFn:oauthFetch});
    if(!credentials.tokens?.access_token)throw Error();
  }catch{throw new AppError(422,'oauth_exchange','供应商未完成授权，请检查账户订阅或重新登录。');}
  delete credentials.verifier;
  const oauthId=randomUUID();
  save(data,oauthId,credentials);
  return {provider,oauthId};
}
