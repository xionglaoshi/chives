import {createHash} from 'node:crypto';
import {isAliyunBillingEndpoint,queryAliyunBalance,type AliyunBillingCredential} from './aliyun-billing.js';
import type {ModelProviderConfig} from './model-provider.js';

import type {ModelAccount} from '../api/protocol.js';

const hour=60*60_000;
const retryDelay=30_000;
const unavailable=(reason:'ram'|'unsupported'|'request'):ModelAccount=>({kind:'unavailable',reason});
type Row=Record<string,unknown>;
function row(input:unknown):Row {
  return input&&typeof input==='object'&&!Array.isArray(input)?input as Row:{};
}
function amount(value:unknown):string|undefined {
  const text=typeof value==='number'?String(value):value;
  return typeof text==='string'&&/^-?\d{1,15}(?:\.\d{1,12})?$/.test(text)?text:undefined;
}
function readBalances(items:unknown,mimo=false):ModelAccount {
  const amounts=(Array.isArray(items)?items:[]).flatMap((item:unknown)=>{
    const {currency,total_balance,cash_balance,gift_balance,frozen_balance}=row(item);
    if(typeof currency!=='string'||!/^[A-Z]{3}$/.test(currency))return [];
    const cash=amount(cash_balance),gift=amount(gift_balance),frozen=amount(frozen_balance);
    const value=mimo&&cash!==undefined&&gift!==undefined?(Number(cash)+Number(gift)-Number(frozen??0)).toFixed(2):amount(total_balance);
    return value===undefined?[]:[{value,currency}];
  });
  return amounts.length?{kind:'balance',amounts}:unavailable('request');
}

export class ModelAccountReader {
  private cache=new Map<string,{expires:number;result:Promise<ModelAccount>}>();
  constructor(private readCodex:()=>Promise<ModelAccount>){}

  read(config:ModelProviderConfig,key:string,billing?:AliyunBillingCredential):Promise<ModelAccount>{
    const identity=createHash('sha256').update(JSON.stringify([config.api==='openai-codex-subscription'?'codex':URL.parse(config.baseURL)?.origin,key,billing])).digest('hex');
    const old=this.cache.get(identity);
    if(old&&old.expires>Date.now())return old.result;
    for(const [id,entry] of this.cache)if(entry.expires<=Date.now())this.cache.delete(id);
    const result=this.query(config,key,billing).catch(()=>unavailable('request'));
    const entry={expires:Date.now()+hour,result};
    this.cache.set(identity,entry);
    void result.then(account=>{
      if(account.kind==='unavailable'&&account.reason==='request')entry.expires=Date.now()+retryDelay;
    });
    return result;
  }

  private async query(config:ModelProviderConfig,key:string,billing?:AliyunBillingCredential):Promise<ModelAccount>{
    if(config.api==='openai-codex-subscription')return this.readCodex();
    const host=URL.parse(config.baseURL);
    // Only built-in HTTPS destinations may receive model credentials.
    if(isAliyunBillingEndpoint(config.baseURL))
      return billing?queryAliyunBalance(billing):unavailable('ram');
    if(!key)return unavailable('request');
    const deepseek=host?.origin==='https://api.deepseek.com';
    const mimo=host?.origin==='https://api.xiaomimimo.com';
    if(!deepseek&&!mimo)return unavailable('unsupported');
    const res=await fetch(deepseek?'https://api.deepseek.com/user/balance':'https://api.xiaomimimo.com/v1/platform/balance',{
      headers:mimo?{'api-key':key}:{Authorization:'Bearer '+key},
      redirect:'error',signal:AbortSignal.timeout(12000),
    });
    if(!res.ok)return unavailable('request');
    return readBalances(row(await res.json()).balance_infos,mimo);
  }
}
