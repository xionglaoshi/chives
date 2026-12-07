import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {AppError} from '../errors.js';

const deviceGrant='urn:ietf:params:oauth:grant-type:device_code';
const miniClient='659cf4c1-615c-45f6-a5f6-4bf15eb476e5';

function minimax(region:'global'|'cn'){
  const account=region==='global'?'https://account.minimax.io':'https://account.minimaxi.com';
  const host=region==='global'?'https://api.minimax.io':'https://api.minimax.cn';
  return {start:account+'/oauth2/device/code',token:account+'/oauth2/token',base:host+'/anthropic/v1',
    client:miniClient,scope:'openid profile coding_plan',api:'anthropic-messages',
    model:'MiniMax-M3.1-Flash',name:region==='global'?'MiniMax 国际':'MiniMax 中国',mini:true} as const;
}

// Public device clients and endpoints used by the upstream OAuth implementations.
const providers={
  'minimax-cn':minimax('cn'),
  'minimax-global':minimax('global'),
  nous:{start:'https://portal.nousresearch.com/api/oauth/device/code',token:'https://portal.nousresearch.com/api/oauth/token',
    base:'https://inference-api.nousresearch.com/v1',client:'hermes-cli',scope:'inference:invoke',
    api:'openai-completions',model:'',name:'Nous Portal',mini:false},
  xai:{start:'https://auth.x.ai/oauth2/device/code',token:'https://auth.x.ai/oauth2/token',
    base:'https://api.x.ai/v1',client:'b1a00492-073a-47ea-816f-4c329264a828',
    scope:'openid profile email offline_access grok-cli:access api:access',api:'openai-responses',
    model:'grok-4.6',name:'xAI Grok',mini:false},
} as const;
type Provider=keyof typeof providers;
type Pending={provider:Provider;origin:string;device:string;verifier:string;expires:number;interval:number;next:number;polling:boolean};
type Tokens={provider:Provider;access:string;refresh:string;expires:number};

function secret(value:unknown):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=16384&&!/[\u0000-\u0020\u007f]/.test(value);
}

function expiry(value:unknown,limit:number){
  const raw=Number(value);
  if(!Number.isFinite(raw)||raw<=0)return 0;
  return Math.min(Date.now()+limit,raw>1e12?raw:Date.now()+raw*1000);
}

async function post(url:string,params:Record<string,string>){
  try{
    const response=await fetch(url,{method:'POST',headers:{Accept:'application/json','x-request-id':randomUUID()},
      body:new URLSearchParams(params),redirect:'error',signal:AbortSignal.timeout(12000)});
    const payload=await response.json() as unknown;
    if(payload&&typeof payload==='object'&&!Array.isArray(payload))return {ok:response.ok,data:payload as Record<string,unknown>};
  }catch{}
  throw new AppError(502,'model_oauth_network','无法联系模型供应商，请稍后重试。');
}

function tokenData(id:Provider,data:Record<string,unknown>,previous?:Tokens):Tokens{
  const access=data.access_token,refresh=data.refresh_token??previous?.refresh;
  const expires=expiry(data.expires_in??data.expired_in,24*3600_000);
  if(!secret(access)||!secret(refresh)||expires<=Date.now())
    throw new AppError(422,'model_oauth_token','供应商未返回可自动续期的凭据，请重新登录。');
  return {provider:id,access,refresh,expires};
}

export class ModelDeviceLogin {
  private pending=new Map<string,Pending>();
  private refreshing=new Map<string,Promise<Tokens>>();
  constructor(private dataDir:string){}

  async start(provider:unknown,origin:string|undefined){
    if(typeof provider!=='string'||!Object.hasOwn(providers,provider)||!origin)
      throw new AppError(400,'model_oauth_provider','请选择支持的供应商。');
    for(const [id,entry] of this.pending)if(entry.expires<=Date.now()&&!entry.polling)this.pending.delete(id);
    if(this.pending.size>=32)throw new AppError(429,'model_oauth_pending','登录请求较多，请稍后再试。');
    const id=provider as Provider,p=providers[id];
    const state=randomBytes(24).toString('base64url'),verifier=randomBytes(32).toString('base64url');
    const {ok,data}=await post(p.start,{client_id:p.client,scope:p.scope,...(p.mini?{
      state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',
    }:{})});
    const code=data.user_code,device=p.mini?code:data.device_code;
    const url=typeof data.verification_uri==='string'&&URL.canParse(data.verification_uri)?new URL(data.verification_uri):null;
    const expires=expiry(data.expires_in??data.expired_in,20*60_000);
    const interval=Math.min(30000,Math.max(2000,(Number(data.interval)||5)*(p.mini?1:1000)));
    const hosts=p.mini?['minimax.io','minimaxi.com','minimax.cn']:id==='nous'?['nousresearch.com']:['x.ai','grok.com','x.com'];
    if(!ok||!secret(code)||!secret(device)||!url||url.protocol!=='https:'||url.username||url.password||
      !hosts.some(host=>url.hostname===host||url.hostname.endsWith('.'+host))||
      (p.mini&&data.state!==state)||expires<=Date.now())
      throw new AppError(422,'model_oauth_start','供应商未返回有效的登录信息。');
    this.pending.set(state,{provider:id,origin,device,verifier,expires,interval,next:Date.now()+interval,polling:false});
    return {state,url:url.href,code,interval};
  }

  cancel(state:unknown,origin:string|undefined){
    if(typeof state==='string'&&this.pending.get(state)?.origin===origin)this.pending.delete(state);
  }

  async poll(state:unknown,origin:string|undefined){
    const entry=typeof state==='string'?this.pending.get(state):undefined;
    if(!entry||entry.origin!==origin||entry.expires<=Date.now())
      throw new AppError(400,'model_oauth_expired','登录已过期，请重新发起。');
    if(entry.polling||entry.next>Date.now())return null;
    entry.polling=true;
    try{
      const id=entry.provider,p=providers[id];
      const {ok,data}=await post(p.token,{client_id:p.client,...(p.mini?{
        grant_type:deviceGrant,user_code:entry.device,code_verifier:entry.verifier,
      }:{grant_type:deviceGrant,device_code:entry.device})});
      if(this.pending.get(String(state))!==entry)return null;
      if(data.error==='slow_down'){entry.interval+=5000;return null;}
      if(data.error==='authorization_pending'||(ok&&p.mini&&data.status==='pending'))return null;
      this.pending.delete(String(state));
      if(!ok||(p.mini&&data.status!=='success'))
        throw new AppError(422,'model_oauth_denied','供应商未完成授权，请重新登录。');
      const key=randomBytes(32).toString('hex');
      this.write(key,tokenData(id,data));
      return {key,provider:id,api:p.api,model:p.model,displayName:p.name+' · 账号授权'};
    }finally{entry.polling=false;entry.next=Date.now()+entry.interval;}
  }

  private file(key:string){
    return join(this.dataDir,'secrets','model-oauth',createHash('sha256').update(key).digest('hex')+'.json');
  }

  private write(key:string,tokens:Tokens){
    mkdirSync(join(this.dataDir,'secrets','model-oauth'),{recursive:true,mode:0o700});
    const destination=this.file(key),temporary=destination+'.'+randomUUID();
    writeFileSync(temporary,JSON.stringify(tokens),{mode:0o600});
    renameSync(temporary,destination);
  }

  remove(key:string){if(/^[a-f0-9]{64}$/.test(key))rmSync(this.file(key),{force:true});}

  private async token(key:string,id:string){
    if(!/^[a-f0-9]{64}$/.test(key))throw new AppError(401,'model_oauth_key','模型授权无效。');
    let saved:Tokens;
    try{saved=JSON.parse(readFileSync(this.file(key),'utf8')) as Tokens;}
    catch{throw new AppError(401,'model_oauth_key','模型授权无效。');}
    if(saved.provider!==id||!Object.hasOwn(providers,id))throw new AppError(401,'model_oauth_key','模型授权无效。');
    if(saved.expires>Date.now()+60000)return saved;
    let pending=this.refreshing.get(key);
    if(!pending){
      pending=(async()=>{
        const {ok,data}=await post(providers[saved.provider].token,{
          grant_type:'refresh_token',client_id:providers[saved.provider].client,refresh_token:saved.refresh,
        });
        if(!ok||(providers[saved.provider].mini&&data.status!=='success'))throw new AppError(401,'model_oauth_refresh','登录已失效，请重新授权。');
        const next=tokenData(saved.provider,data,saved);
        try{readFileSync(this.file(key));}catch{throw new AppError(401,'model_oauth_key','模型授权已移除。');}
        this.write(key,next);
        return next;
      })().finally(()=>this.refreshing.delete(key));
      this.refreshing.set(key,pending);
    }
    return pending;
  }

  async forward(key:string,id:string,path:string,body:Record<string,unknown>|undefined,signal:AbortSignal){
    const saved=await this.token(key,id),p=providers[saved.provider];
    const completion=p.mini?'messages':id==='nous'?'chat/completions':'responses';
    if(path==='models'?!!body:path!==completion||!body)
      throw new AppError(405,'model_oauth_method','模型接口不支持此请求。');
    return fetch(p.base+'/'+path,{method:body?'POST':'GET',headers:{
      'Content-Type':'application/json',...(p.mini?{'x-api-key':saved.access,'anthropic-version':'2023-06-01'}:{Authorization:'Bearer '+saved.access}),
    },...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal});
  }
}
