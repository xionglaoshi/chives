import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {dirname,join} from 'node:path';
import type {ModelAccount} from '../api/protocol.js';

export interface AliyunBillingCredential {
  accessKeyId:string;
  accessKeySecret:string;
  securityToken?:string;
}

import {AppError} from '../errors.js';

const billingHost='business.aliyuncs.com';
const sha256=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');

function credentialField(value:unknown):value is string {
  return typeof value==='string'&&/^[\x21-\x7e]{1,8192}$/.test(value);
}

export function isAliyunBillingEndpoint(baseURL:string):boolean {
  const origin=URL.parse(baseURL)?.origin;
  return origin!==undefined&&/^https:\/\/(?:coding(?:-intl)?\.dashscope|dashscope(?:-intl)?)\.aliyuncs\.com$/.test(origin);
}

function parseCredential(record:unknown):AliyunBillingCredential|undefined {
  if(!record||typeof record!=='object'||Array.isArray(record))return;
  const {accessKeyId,accessKeySecret,securityToken}=record as Record<string,unknown>;
  if(!credentialField(accessKeyId)||!/^[-\w]+$/.test(accessKeyId)||!credentialField(accessKeySecret)||
     (securityToken!==undefined&&!credentialField(securityToken)))return;
  return {accessKeyId,accessKeySecret,...(securityToken?{securityToken}:{})};
}

export function requireAliyunBillingCredential(record:unknown,baseURL:string):AliyunBillingCredential {
  const credential=parseCredential(record);
  if(!isAliyunBillingEndpoint(baseURL)||!credential)
    throw new AppError(400,'aliyun_billing_credentials','请为阿里云百炼填写有效的 AccessKey ID 和 AccessKey Secret。');
  return credential;
}

function credentialMap(file:string):Record<string,unknown> {
  try{
    const map:unknown=JSON.parse(readFileSync(file,'utf8'));
    if(map&&typeof map==='object'&&!Array.isArray(map))return map as Record<string,unknown>;
    throw new Error('Invalid RAM credential file');
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return {};
    throw error;
  }
}

export function readAliyunBillingCredential(dataDir:string,connectionId:string):AliyunBillingCredential|undefined {
  try{
    const map=credentialMap(join(dataDir,'secrets','aliyun-billing.json'));
    if(Object.hasOwn(map,connectionId))return parseCredential(map[connectionId]);
  }catch{return;}
}

export function writeAliyunBillingCredential(dataDir:string,id:string,credential?:AliyunBillingCredential):void {
  const file=join(dataDir,'secrets','aliyun-billing.json');
  const map=credentialMap(file);
  if(!credential&&!Object.hasOwn(map,id))return;
  if(credential)Object.defineProperty(map,id,{value:credential,enumerable:true,configurable:true,writable:true});
  else delete map[id];
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID();
  try{
    writeFileSync(tmp,JSON.stringify(map),{mode:0o600,flag:'wx'});
    renameSync(tmp,file);
  }finally{rmSync(tmp,{force:true});}
}

/** ACS3-HMAC-SHA256 for the single BssOpenApi RPC action. No inference key is used here. */
export function aliyunBalanceRequest(credential:AliyunBillingCredential,at=new Date(),nonce=randomUUID()) {
  const headers:Record<string,string>={
    host:billingHost,
    'x-acs-action':'QueryAccountBalance',
    'x-acs-content-sha256':sha256(''),
    'x-acs-date':at.toISOString().replace(/\.\d{3}Z$/,'Z'),
    'x-acs-signature-nonce':nonce,
    'x-acs-version':'2017-12-14',
  };
  if(credential.securityToken)headers['x-acs-security-token']=credential.securityToken;
  const names=Object.keys(headers).sort();
  const signed=names.join(';');
  const canonical=['POST','/','',names.map(name=>name+':'+headers[name]+'\n').join(''),signed,headers['x-acs-content-sha256']].join('\n');
  const algorithm='ACS3-HMAC-SHA256';
  const signature=createHmac('sha256',credential.accessKeySecret).update(algorithm+'\n'+sha256(canonical)).digest('hex');
  headers.Authorization=algorithm+' Credential='+credential.accessKeyId+',SignedHeaders='+signed+',Signature='+signature;
  return {url:'https://'+billingHost+'/',headers};
}

export async function queryAliyunBalance(credential:AliyunBillingCredential):Promise<ModelAccount>{
  const {url,headers}=aliyunBalanceRequest(credential);
  const response=await fetch(url,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(12000)});
  const payload=await response.json() as {Success?:boolean;Code?:unknown;Data?:{AvailableCashAmount?:unknown;Currency?:unknown}}|null;
  const code=typeof payload?.Code==='string'?payload.Code:'';
  if(response.status===401||response.status===403||/forbidden|denied|unauthoriz|accesskey|securitytoken|signature/i.test(code))
    return {kind:'unavailable',reason:'ram'};
  const value=payload?.Data?.AvailableCashAmount;
  const currency=payload?.Data?.Currency;
  if(!response.ok||payload?.Success!==true||typeof value!=='string'||!/^-?\d{1,15}(?:\.\d{1,12})?$/.test(value)||
    typeof currency!=='string'||!/^[A-Z]{3}$/.test(currency))return {kind:'unavailable',reason:'request'};
  return {kind:'balance',amounts:[{value,currency}]};
}
