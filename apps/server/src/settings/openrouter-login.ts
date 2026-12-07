import {createHash, randomBytes} from 'node:crypto';
import {AppError} from '../errors.js';

const exchanges = new Map<string,{verifier:string;origin:string;expires:number}>();

export function startOpenRouterLogin(callback:unknown,origin:string|undefined) {
  const url=typeof callback==='string'&&URL.canParse(callback)?new URL(callback):null;
  if(!url||url.origin!==origin||url.username||url.password||url.search||url.hash||
    !/^\/([a-z0-9][a-z0-9_-]{0,62}\/)?provider-callback\.html$/.test(url.pathname))
    throw new AppError(400,'model_callback','请从当前 Chives 页面开始登录。');
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))
    throw new AppError(400,'model_callback','请使用本机地址或 HTTPS 工作台登录。');
  const now=Date.now();
  for(const [state,entry] of exchanges)if(entry.expires<=now)exchanges.delete(state);
  if(exchanges.size>=64)throw new AppError(429,'model_login_pending','等待登录的请求较多，请稍后再试。');

  const state=randomBytes(24).toString('base64url');
  const verifier=randomBytes(32).toString('base64url');
  url.searchParams.set('model_login',state);
  const auth=new URL('https://openrouter.ai/auth');
  auth.search=new URLSearchParams({
    callback_url:url.href,code_challenge:createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method:'S256',key_label:'Chives',
  }).toString();
  exchanges.set(state,{verifier,origin:url.origin,expires:now+10*60_000});
  return {state,url:auth.href};
}

export async function redeemOpenRouterLogin(state:unknown,code:unknown,origin:string|undefined) {
  const exchange=typeof state==='string'?exchanges.get(state):undefined;
  if(!exchange||exchange.origin!==origin||exchange.expires<=Date.now()||
    typeof code!=='string'||!code||code.length>8192)
    throw new AppError(400,'model_login_expired','OpenRouter 登录已失效，请重新发起。');
  exchanges.delete(String(state));
  try {
    const response=await fetch('https://openrouter.ai/api/v1/auth/keys',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({code,code_verifier:exchange.verifier,code_challenge_method:'S256'}),
      redirect:'error',signal:AbortSignal.timeout(20_000),
    });
    if(response.ok){
      const {key}=await response.json() as {key?:unknown};
      if(typeof key==='string'&&/^sk-or-[\w-]+$/.test(key))return key;
    }
  }catch{
    throw new AppError(502,'model_login_network','无法联系 OpenRouter，请检查网络后重新登录。');
  }
  throw new AppError(422,'model_login_exchange','OpenRouter 未完成授权，请重新登录。');
}
