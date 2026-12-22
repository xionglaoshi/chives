import {existsSync,readFileSync,mkdirSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {McpServer} from '@chives/acp-client';
import {AppError} from '../errors.js';

import { getProvider, providerSpecs } from './data-providers.js';
import { savedLogin, forgetLogin } from './provider-oauth.js';

const arg=z.string().max(8192).refine(s=>!s.includes('\0'));
const pairs=z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,100}$/),arg);
const remoteUrl=z.url().max(8192).refine(s=>{
  if(!URL.canParse(s))return false;
  const u=new URL(s);return !u.username&&!u.password&&!u.hash&&
    (u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)));
});
const descriptor=z.union([
  z.object({type:z.literal('stdio').optional(),command:arg.min(1),args:z.array(arg).max(100).default([]),env:pairs.default({})}).strict(),
  z.object({type:z.enum(['http','streamable-http','sse']).default('http'),url:remoteUrl,headers:pairs.refine(h=>
    Object.entries(h).every(([k,v])=>!/[\r\n]/.test(v)&&!['host','connection','content-length','transfer-encoding'].includes(k.toLowerCase()))).default({})}).strict()
]);
export type McpDescriptor=z.infer<typeof descriptor>;
export const templates=[
  {id:'alphavantage',name:'Alpha Vantage',description:'查询市场行情、财务指标和经济数据，覆盖范围由供应商账户决定。',url:'https://mcp.alphavantage.co/mcp',docs:'https://github.com/alphavantage/alpha_vantage_mcp',hint:'使用供应商保留的 API Key 地址接入方式。'},
  {id:'context7',name:'Context7',description:'查询技术文档，供编写因子和回测工具时核对接口。',url:'https://mcp.context7.com/mcp',docs:'https://github.com/upstash/context7',hint:'使用 Context7 API Key 连接。'}
];
const presetSchema=z.enum(['alphavantage','context7']);
const entrySchema=z.object({id:z.string().regex(/^ext_[a-f0-9]{16}$/),name:z.string().trim().min(1).max(80),
  grantEpoch:z.uuid().optional(),enabled:z.boolean(),source:z.union([presetSchema,z.literal('custom'),z.literal('market')]),spec:descriptor,provider:z.string().optional(),marketAccess:z.boolean().optional(),oauthId:z.uuid().optional(),extra:z.array(descriptor).optional(),tools:z.array(z.string()),revision:z.string()});
export type Entry=z.infer<typeof entrySchema>;
export const approvedOnly=()=>process.env.CHIVES_MCP_POLICY==='approved';
const file=(data:string)=>join(data,'secrets','mcp-connections.json');
const damaged='无法读取第三方连接，已暂停加载并保留原文件。请检查 user-data/secrets/mcp-connections.json 的权限和格式，或从本机备份恢复后重试。请勿公开文件内容。';
function read(data:string):Entry[]{
  let raw:string;
  try{raw=readFileSync(file(data),'utf8');}
  catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return [];
    throw new AppError(409,'connections_unreadable',damaged);
  }
  try{return z.array(entrySchema).parse(JSON.parse(raw));}
  catch{throw new AppError(409,'connections_unreadable',damaged);}
}
export function checkConnections(data:string){read(data);}
function write(data:string,entries:Entry[]){
  mkdirSync(join(data,'secrets'),{recursive:true,mode:0o700});
  const tmp=file(data)+'.'+randomUUID();
  try{writeFileSync(tmp,JSON.stringify(entries),{mode:0o600,flag:'wx'});renameSync(tmp,file(data));}finally{if(existsSync(tmp))unlinkSync(tmp);}
}
function preset(id:string,token:unknown):McpDescriptor{
  const t=templates.find(i=>i.id===id);
  if(!t || typeof token!=='string'||!token.trim()||/[\r\n]/.test(token)||token.length>4096)throw new AppError(400,'invalid_preset','请选择预设并填写供应商密钥。');
  const key=token.trim();
  if(id==='context7') return {type:'http',url:t.url,headers:{CONTEXT7_API_KEY:key}};
  const u=new URL(t.url);u.searchParams.set('apikey',key);return {type:'http',url:u.href,headers:{}};
}
function permitted(e:Entry){
  if(!approvedOnly())return true;
  if(e.source==='market'){
    const p=getProvider(e.provider);
    if(!p)return false;
    return [e.spec,...e.extra??[]].every(spec=>{
      if('command' in spec)return p.id==='llmquant-data' && spec.command==='npx'
        && JSON.stringify(spec.args)===JSON.stringify(['--yes','@llmquant/data-mcp@0.7.1'])
        && Object.keys(spec.env).every(k=>k==='LLMQUANT_API_KEY');
      const endpoint=new URL(spec.url);
      if(spec.type!=='http'||[...endpoint.searchParams.keys()].some(k=>k!==p.query))return false;
      if(!Object.keys(spec.headers).every(k=>k===p.header))return false;
      return p.urls.some(url=>url.includes('{key}')?p.id==='tushare' && endpoint.origin==='https://api.tushare.pro' && /^\/mcp\/token=[^/]+$/.test(endpoint.pathname):
        endpoint.origin+endpoint.pathname===new URL(url).origin+new URL(url).pathname);
    });
  }
  if(e.source==='custom'||!('url' in e.spec))return false;
  const t=templates.find(t=>t.id===e.source),u=new URL(e.spec.url);
  return !!t && u.origin+u.pathname===t.url && e.spec.type==='http';
}
export function connectionState(data:string):{entries:Entry[];problem?:string}{
  try{return {entries:read(data).filter(permitted)};}
  catch(error){
    if(error instanceof AppError&&error.code==='connections_unreadable')return {entries:[],problem:damaged};
    throw error;
  }
}
export const installed=(data:string)=>connectionState(data).entries;
export const findEnabled=(data:string,id:string)=>installed(data).find(e=>e.id===id&&e.enabled);
export function describeEntry(e:Entry){
  return {id:e.id,name:e.name,enabled:e.enabled,source:e.source,provider:e.provider,marketAccess:!!e.marketAccess,tools:e.tools,revision:e.revision,
    transport:'command' in e.spec?'stdio':e.spec.type==='sse'?'SSE':'HTTP'};
}
export function parseDraft(body:Record<string,unknown>,old?:Entry):Entry{
  const source=old?.source??body.source??'custom';
  if(source==='custom'&&approvedOnly())throw new AppError(403,'policy','此部署仅允许从认可目录添加 MCP。');
  let spec:McpDescriptor,name:unknown;
  if(source==='custom'){
    const parsed=descriptor.safeParse(body.spec);
    if(!parsed.success)throw new AppError(400,'invalid_spec','请检查传输类型、地址、请求头、命令及参数。HTTP 明文限本机地址。');
    spec=parsed.data;name=body.name;
  }else{
    if(!presetSchema.safeParse(source).success||body.spec!==undefined)throw new AppError(400,'invalid_preset','预设服务地址由 Chives 管理。');
    spec=preset(String(source),body.key);name=templates.find(t=>t.id===source)!.name;
  }
  const parsed=entrySchema.safeParse({source,name,spec,id:old?.id??'ext_'+randomUUID().replaceAll('-','').slice(0,16),
    revision:randomUUID(),enabled:old?.enabled??true,tools:[]});
  if(!parsed.success)throw new AppError(400,'invalid_name','请填写 1 至 80 字的服务名称。');
  return parsed.data;
}
export function updateEntry(data:string,entry:Entry,previous?:Entry){
  const all=read(data),i=all.findIndex(e=>e.id===entry.id);
  if(previous&&all[i]?.revision!==previous.revision)throw new AppError(409,'stale','连接已变更，请刷新后重试。');
  if(all.some(e=>e.id!==entry.id&&(e.name===entry.name||(entry.source==='market'?e.source==='market'&&e.provider===entry.provider:entry.source!=='custom'&&e.source===entry.source))))throw new AppError(409,'duplicate','此服务已经添加。');
  entry.revision=randomUUID();
  if(i<0)all.push(entry);else all[i]=entry;
  write(data,all);
}
export function removeEntry(data:string,entry:Entry){write(data,read(data).filter(e=>e.id!==entry.id));if(entry.oauthId)forgetLogin(data,entry.oauthId);}
// Invalidate task mounts without changing the revision users need for editing.
export function revokeResearchGrants(data:string,id?:string){
  const entries=read(data);
  let changed=false;
  for(const entry of entries){
    if(!entry.enabled||(id!==undefined&&entry.id!==id))continue;
    entry.grantEpoch=randomUUID();
    changed=true;
  }
  if(changed)write(data,entries);
}
// Task descriptors can be persisted. Never copy credentials or the private bypass list.
function catalogProxy(entry:Entry,spec:McpDescriptor){
  if(process.env.NODE_USE_ENV_PROXY!=='1'||entry.source!=='market'||!('url' in spec))return [];
  const target=new URL(spec.url);
  if(target.protocol!=='https:'||!getProvider(entry.provider))return [];
  const proxy=process.env.https_proxy||process.env.HTTPS_PROXY||'';
  const match=/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})\/?$/i.exec(proxy);
  if(!match||Number(match[2])>65535)return [];
  const bypass=process.env.no_proxy||process.env.NO_PROXY||'';
  for(const rule of bypass.toLowerCase().split(/[,\s]+/)){
    if(!rule)continue;
    if(rule==='*')return [];
    const [domain,port]=rule.split(':');
    if(port&&port!==(target.port||'443'))continue;
    const suffix=domain!.replace(/^\*?\.?/,'');
    if(suffix&&(target.hostname===suffix||target.hostname.endsWith('.'+suffix)))return [];
  }
  return [{name:'NODE_USE_ENV_PROXY',value:'1'},{name:'HTTPS_PROXY',value:proxy}];
}

export function mountConnections(data:string,ids:string[]):McpServer[]{
  if(!ids.some(id=>id.startsWith('ext_')))return [];
  return installed(data).filter(e=>e.enabled&&ids.includes(e.id)).flatMap(e=>[e.spec,...e.extra??[]].map((spec,i)=>({
    name:i?e.id+'_'+i:e.id,command:process.execPath,
    args:[...(import.meta.url.endsWith('.ts')?['--import',import.meta.resolve('tsx'),join(import.meta.dirname,'mcp-bridge.ts')]:[join(import.meta.dirname,'mcp-bridge.js')]),data,e.id,String(i),e.revision,e.grantEpoch??'initial'],env:[...(approvedOnly()?[{name:'CHIVES_MCP_POLICY',value:'approved'}]:[]),...catalogProxy(e,spec)]
  })));
}

export async function addProvider(data:string,id:unknown,key:unknown,oauthId?:string) {
  const p=getProvider(id);
  if(!p || (p.access==='oauth')!==!!oauthId)throw new AppError(400,'provider','请选择供应商对应的接入方式。');
  const old=read(data).filter(permitted).find(e=>e.provider===p.id || (p.id==='alpha-vantage'&&e.source==='alphavantage'));
  const specs=providerSpecs(p,key);
  const {discover}=await import('./mcp-client.js');
  // Subscriptions can cover only some of a vendor's data products.
  const results=await Promise.allSettled(specs.map(spec=>{
    const metadata=p.id==='hithink-finance' && 'url' in spec && spec.url.endsWith('/meta');
    const check=metadata?{name:'get_meta_tickers_search',arguments:{q:'000001.SZ',limit:1}}:
      p.id==='llmquant-data'?{name:'sec_13f_list_top_managers',arguments:{limit:1}}:undefined;
    return discover(spec,oauthId?savedLogin(data,oauthId):undefined,check);
  }));
  // HiThink publishes tools/list without authentication. Its metadata lookup checks the shared key.
  if(p.id==='hithink-finance' && results[p.urls.findIndex(url=>url.endsWith('/meta'))]?.status!=='fulfilled')
    throw new AppError(422,'key_check','同花顺未接受证券检索验证，请核对密钥和数据权限。');
  const usable=results.flatMap((r,i)=>r.status==='fulfilled'&&r.value.length?[{spec:specs[i]!,tools:r.value}]:[]);
  if(!usable.length)throw new AppError(422,'provider_unavailable','未读取到可用工具。请核对凭证、订阅权限和供应商网络连接。');
  const entry:Entry={id:old?.id??'ext_'+randomUUID().replaceAll('-','').slice(0,16),source:'market',provider:p.id,marketAccess:true,
    name:p.publisher,enabled:true,revision:randomUUID(),spec:usable[0]!.spec,extra:usable.slice(1).map(x=>x.spec),
    tools:[...new Set(usable.flatMap(x=>x.tools))],...(oauthId?{oauthId}:{})};
  updateEntry(data,entry,old);
  if(old?.oauthId && old.oauthId!==oauthId)forgetLogin(data,old.oauthId);
  return {...describeEntry(entry),connected:usable.length,total:specs.length};
}

export async function manageConnection(data:string,body:Record<string,unknown>,official:readonly string[]){
  const {discover}=await import('./mcp-client.js');
  checkConnections(data);
  const action=body.action;
  if(action==='add'||action==='probe'){
    if(body.id!==undefined)throw new AppError(400,'invalid_id','新服务的标识由平台生成。');
    const draft=parseDraft(body);
    if(official.includes(draft.name))throw new AppError(409,'reserved','该名称已用于内置服务。');
    draft.tools=await discover(draft.spec);
    if(action==='add'){if(body.marketAccess===true)draft.marketAccess=true;updateEntry(data,draft);}
    return describeEntry(draft);
  }
  const entry=installed(data).find(e=>e.id===body.id);
  if(!entry)throw new AppError(404,'unknown_connection','请选择已添加的第三方服务。');
  if(body.revision!==entry.revision)throw new AppError(409,'stale','连接已变更，请刷新后重试。');
  if(action==='use-in-market' && entry.source==='alphavantage'){
    const changed={...entry,enabled:true,marketAccess:true,tools:await discover(entry.spec)};
    if(!changed.tools.length)throw new AppError(422,'no_tools','供应商没有返回可用工具。');
    updateEntry(data,changed,entry);
    return describeEntry(changed);
  }
  if(action==='test')return {...describeEntry(entry),tools:[...new Set((await Promise.all([entry.spec,...entry.extra??[]].map(spec=>discover(spec,entry.oauthId?savedLogin(data,entry.oauthId):undefined)))).flat())]};
  if(action==='delete'){removeEntry(data,entry);return {id:entry.id};}
  if(action==='toggle'&&typeof body.enabled==='boolean'){
    const changed={...entry,enabled:body.enabled};
    updateEntry(data,changed,entry);return describeEntry(changed);
  }
  if(action==='replace'){
    const draft=parseDraft(body,entry);
    if(entry.marketAccess)draft.marketAccess=true;
    if(official.includes(draft.name))throw new AppError(409,'reserved','该名称已用于内置服务。');
    draft.tools=await discover(draft.spec);
    updateEntry(data,draft,entry);return describeEntry(draft);
  }
  throw new AppError(400,'invalid_action','请选择可用操作。');
}
