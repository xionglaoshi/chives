import {archiveRequestId,readFundArchive} from './fund-archive.js';
import {join} from 'node:path';
import {createHash,createPublicKey} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {z} from 'zod';
import {fundPackageDigest,fundPackageSchema} from './fund-package.js';
import {FundMarket} from './fund-market.js';

const settings=z.strictObject({
  privateSync:z.boolean().default(true),ledgerBots:z.array(z.string()).default([]),
  renewal:z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),origin:z.url(),token:z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  ownerId:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),publicKey:z.string(),
});

export function hubClient(file?:string){
  const config=file?settings.parse(JSON.parse(readFileSync(file,'utf8'))):{
    origin:'https://masoncapital.cn',ownerId:'local_guest',privateSync:false,token:undefined,renewal:undefined,
    publicKey:`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAMjV1xeET5RwHZ0IzpWNJatvgeQgrfTY0OHS42v/YG28=
-----END PUBLIC KEY-----`
  };
  const snapshots=new Map<string,{at:string;data:unknown}>();
  async function anonymous(path:string,input?:unknown):Promise<any>{
    let route=path;
    const download=['clone','entitlement','zip'].includes(path);
    const cmd=download?z.object({offerId:z.uuid(),requestId:z.uuid(),pricingVersion:z.literal('free-v1')}).parse(input):undefined;
    if(cmd)route=(path==='zip'?'zip':'release')+'?id='+cmd.offerId;
    else if(!/^(browse|detail|resolve)\?/.test(path))throw Error('请先登录市场');
    const response=await fetch(new URL('/api/v1/market/'+route,origin),{redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('市场读取失败 '+response.status);
    if(path==='zip'){
      const bytes=Buffer.from(await response.arrayBuffer());
      const pkg=readFundArchive(bytes,createPublicKey(config.publicKey));
      if(pkg.releaseId!==cmd?.offerId)throw Error('发行版本不匹配');
      return {data:bytes.toString('base64')};
    }
    const result=await response.json();
    if(!cmd)return result;    const release=z.looseObject({workId:z.uuid(),source:z.unknown()}).parse(result);
    // Anonymous downloads never create a remote order or send the local account ID.
    const {requestId,offerId,pricingVersion}=cmd;
    const approval={requestId,offerId,pricingVersion,orderId:requestId,entitlementId:requestId,ownerId:config.ownerId,
      workId:release.workId,releaseId:offerId,source:release.source,rights:{use:true,modify:true,republish:false},
      amount:0,creatorAmount:0,platformAmount:0};
    return path==='clone'?{approval,release}:approval;
  }
  const origin=new URL(config.origin);
  if(origin.protocol!=='https:'&&!(origin.protocol==='http:'&&origin.hostname==='127.0.0.1'))
    throw Error('官方服务需要 HTTPS');
  async function call(path:string,input?:unknown,method=input?'POST':'GET'){
    if(!file)return anonymous(path,input);
    const response=await fetch(new URL('/v1/'+path,origin),{
      method,headers:{authorization:'Bearer '+config.token,'content-type':'application/json'},
      ...(input?{body:JSON.stringify(input)}:{}),signal:AbortSignal.timeout(20000),redirect:'error',
    });
    if(!response.ok)throw Error('服务请求未完成 '+response.status);
    if(path==='zip')return {data:Buffer.from(await response.arrayBuffer()).toString('base64')};
    return response.json();
  }
  let nextRenewal=0;
  const releases=new Map<string,unknown>();
  const service=new FundMarket({
    catalog:{list:()=>call('catalog')},
    trustedKey:createPublicKey(config.publicKey),
    entitlements:{purchase:async request=>{
      const reply=z.object({approval:z.unknown(),release:z.unknown()}).parse(await call('clone',request));
      if(releases.size>32)releases.clear();
      releases.set(request.requestId,reply.release);
      return reply.approval;
    }},
    packages:{download:async approval=>{
      const release=releases.get(approval.requestId);
      releases.delete(approval.requestId);
      return release;
    }},
  });
  return {ownerId:config.ownerId,service,privateSync:config.privateSync,
    async closure(data:unknown){
      const owner=z.literal(config.ownerId);
      if(z.strictObject({action:z.literal('logout'),owner}).safeParse(data).success){
        await call('session',undefined,'DELETE');
        return {loggedOut:true};
      }
      const challenge=z.string().length(43);
      const cmd=z.discriminatedUnion('action',[
        z.strictObject({action:z.literal('preview'),owner}),
        z.strictObject({action:z.literal('close'),owner,challenge,confirmation:z.string()})
      ]).parse(data);
      const n=z.int().nonnegative();
      const result=await call('closure',cmd);
      return cmd.action==='preview'?z.strictObject({challenge,bots:n,versions:n,releases:n,days:n}).parse(result)
       :z.strictObject({closed:z.literal(true)}).parse(result);
    },
    async profile(data?:unknown){
      const owner=z.literal(config.ownerId);
      const schema=z.strictObject({owner,nickname:z.string().max(24),revision:z.int().nonnegative()});
      const payload=data===undefined?undefined:schema.parse(data);
      return schema.extend({official:z.boolean()}).parse(await call('profile',payload));
    },
    async devices(){
      const devices=z.array(z.object({id:z.uuid(),registered_at:z.string(),expires_at:z.string(),current:z.boolean()})).parse(await call('devices'));
      return {owner:config.ownerId,devices};
    },
    async revoke(data:unknown){
      const command=z.strictObject({device:z.uuid()}).parse(data);
      const {devices}=await this.devices();
      if(!devices.some(row=>row.id===command.device&&!row.current))throw Error('不可撤销当前或未知设备');
      return z.object({revoked:z.literal(true)}).parse(await call('revoke',command));
    },
    async privatePackage(input:unknown){
      const cmd=z.strictObject({action:z.literal('restore-private'),botId:z.uuid(),slug:z.string(),digest:z.hash('sha256')}).parse(input);
      const pkg=fundPackageSchema.parse(await call('private-package',{botId:cmd.botId,slug:cmd.slug,digest:cmd.digest}));
      if(pkg.format!==2||pkg.id!==cmd.slug||fundPackageDigest(pkg)!==cmd.digest)throw Error('私仓版本校验失败');
      return pkg;
    },
    async publications(after='',target?:string){
      if(after)z.string().regex(/^\d{1,18}_[0-9a-f-]{36}$/).parse(after);
      const params=new URLSearchParams({after});
      if(target)params.set('botId',z.uuid().parse(target));
      const mine=z.array(z.looseObject({slug:z.string(),ledger_here:z.boolean(),ledger_public:z.boolean()})).parse(await call('mine'));
      const reviews=z.array(z.object({bot_id:z.uuid(),digest:z.string(),slug:z.string(),handle:z.string(),
        version:z.string(),package:z.unknown(),cursor:z.string().optional()})).parse(await call('reviews?'+params));
      const paged=reviews[0]?.cursor!==undefined;
      const samples=z.array(z.object({request_id:z.uuid(),version:z.string(),slug:z.string(),handle:z.string(),
        enabled:z.boolean(),local:z.boolean()})).parse(await call('samples'));
      return {mine,samples,owner:config.ownerId,nextReview:paged&&reviews.length>10?reviews[9]?.cursor:undefined,
        reviews:(paged?reviews.slice(0,10):reviews).map(row=>{
        const pkg=fundPackageSchema.safeParse(row.package);
        return {...row,valid:pkg.success&&fundPackageDigest(pkg.data)===row.digest};
      })};
    },
    async manage(data:unknown){
      const hash=z.string().regex(/^[a-f0-9]{64}$/),botId=z.uuid();
      const command=z.discriminatedUnion('action',[
        z.strictObject({action:z.literal('sample-consent'),requestId:z.uuid(),enabled:z.boolean()}),
        z.strictObject({action:z.literal('usage-consent'),botId,enabled:z.boolean()}),
        z.strictObject({action:z.literal('ledger-consent'),botId,slug:z.string(),enabled:z.boolean(),binding:hash.optional()}),
        z.strictObject({action:z.literal('submit'),botId,digest:hash,auto:z.boolean()}),
        z.strictObject({action:z.literal('unlist'),botId,releaseId:z.uuid()}),
        z.strictObject({action:z.literal('cancel-review'),botId}),
        z.strictObject({action:z.literal('approve'),botId,digest:hash}),
      ]).parse(data);
      const {action,...body}=command;
      if(action==='approve'){
        const {reviews}=await this.publications('',command.botId);
        if(!reviews.some(r=>r.bot_id===command.botId&&r.digest===command.digest&&r.valid))throw Error('未通过包校验');
      }
      return call(action,body);
    },
    async publishSelected(command:unknown){
      const hash=z.hash('sha256');
      return z.union([z.object({hash,pending:z.literal(true),botId:z.uuid()}),
        z.object({hash,id:z.uuid()})]).parse(await call('publish',command));
    },
    async verifiedOwner(){
      const {userId}=z.object({userId:z.string()}).parse(await call('me'));
      if(userId!==config.ownerId||userId==='chives')throw Error('请使用本人账号创建用户作品');
      return userId;
    },
    async fromButton(data:unknown,now:Date){
      const input=z.strictObject({requestId:z.uuid(),offerId:z.string(),pricingVersion:z.literal('free-v1'),name:z.string().optional()}).parse(data);
      return service.fetch({...input,requestId:archiveRequestId(config.ownerId,input.offerId)},config.ownerId,now);
    },
    async fromAdvisor(data:unknown,now:Date){
      const {prompt,name}=z.strictObject({prompt:z.string().max(256),name:z.string().optional()}).parse(data);
      const match=/^请从 Chives 官方市场安装 ([a-z0-9_-]{1,64})@([a-z0-9_-]{1,64}) 版本 ([0-9]+\.[0-9]+\.[0-9]+)，核验签名并创建独立模拟账户。$/.exec(prompt);
      if(!match)throw Error('安装指令不完整');
      const [,slug,owner,version]=match;
      const {id}=z.object({id:z.string()}).parse(await call('resolve?'+new URLSearchParams({slug:slug!,owner:owner!,version:version!})));
      const delivery=await service.fetch({...(name!==undefined?{name}:{}),requestId:archiveRequestId(config.ownerId,id),offerId:id,pricingVersion:'free-v1'},config.ownerId,now);
      const source=delivery.approval.source;
      if(source.id!==slug||source.publisherId!==owner||source.release!==version)throw Error('签名版本不匹配');
      return delivery;
    },
    async fromZip(data:unknown,now:Date){
      const {archive,name}=z.strictObject({archive:z.base64().max(18*1024*1024),name:z.string().optional()}).parse(data);
      const trustedKey=createPublicKey(config.publicKey);
      const release=readFundArchive(Buffer.from(archive,'base64'),trustedKey);
      const importer=new FundMarket({trustedKey,catalog:{list:async()=>[]},
        entitlements:{purchase:async req=>call('entitlement',req)},packages:{download:async()=>release}});
      return importer.fetch({requestId:archiveRequestId(config.ownerId,release.releaseId),offerId:release.releaseId,
        pricingVersion:'free-v1',name},config.ownerId,now);
    },
    async syncOptions(authorized:(id:string)=>boolean,sampleAllowed?:(id:string,account:string)=>boolean){
      if(config.renewal&&origin.protocol==='https:'&&Date.now()>=nextRenewal){
        nextRenewal=Date.now()+300000;
        void call('extend',{renewal:config.renewal}).then(reply=>{
          z.object({expiresAt:z.iso.datetime()}).parse(reply);
          nextRenewal=Date.now()+6*3600000;
        }).catch(()=>console.warn('[hub] 续期未确认，将重试'));
      }
      const grants=z.array(z.string()).parse(await call('ledger-grants'));
      const ledgerBots=grants.filter(authorized);
      const usage=ledgerBots.length?z.array(z.object({slug:z.string(),usage_grant:z.uuid()})).parse(await call('usage-grants')):[];
      const usageBots=usage.map(r=>r.slug);
      const grantsByBot=Object.fromEntries(usage.map(r=>[r.slug,r.usage_grant]));
      const samples=sampleAllowed?await call('sample-grants').then(data=>
        z.array(z.object({request_id:z.uuid(),grant_id:z.uuid()})).parse(data)).catch(()=>[]):[];
      const sampleGrants=Object.fromEntries(samples.map(row=>[row.request_id,row.grant_id]));
      return {ownerId:config.ownerId,privateSync:config.privateSync,ledgerBots,usageBots,grantsByBot,sampleGrants,sampleAllowed};
    },
    send:(item:unknown)=>call('sync',item),
    browse:async(query:string,offset:string,params=new URLSearchParams())=>{
      params.set('q',query);params.set('offset',offset);
      const schema=z.object({generation:z.string().nullish(),asOf:z.iso.date().nullish(),total:z.int().nonnegative(),eligible:z.int().nonnegative(),
        rows:z.array(z.unknown()),titles:z.record(z.string(),z.string())});
      const key='browse?'+params;
      try{
        const data=schema.parse(await call(key));
        if(!file){
          if(snapshots.size>=12)snapshots.delete(snapshots.keys().next().value!);
          snapshots.set(key,{at:new Date().toISOString(),data});
        }
        return {...data,viewer:config.ownerId};
      }catch(error){
        const last=snapshots.get(key);
        if(!last)throw error;
        return {...schema.parse(last.data),viewer:config.ownerId,cachedAt:last.at};
      }
    },
    detail:(id:string)=>call('detail?id='+encodeURIComponent(id)),
    zip:(request:unknown)=>call('zip',request),
    installed:(requestId:string)=>call('installed',{requestId})};
}

// Recover after a crash between local activation and delivery of the server receipt.
export function installationReceipts(
  installed:(id:string)=>Promise<unknown>,
  confirmed:(id:string)=>boolean,
  save:(id:string)=>void,
){
  const pending=new Map<string,Promise<void>>();
  return (id:string)=>{
    if(confirmed(id))return Promise.resolve();
    const active=pending.get(id);
    if(active)return active;
    const task=installed(id).then(response=>{
      z.object({accepted:z.literal(true)}).parse(response);
      save(id);
    }).finally(()=>pending.delete(id));
    pending.set(id,task);
    return task;
  };
}


// Separate official ledger device. The browsing identity never receives publishing authority.
export function stageLedger(dir:string){
  const file=join(dir,'profile.json');
  const config=settings.parse(JSON.parse(readFileSync(file,'utf8')));
  if(config.ownerId!=='chives'||config.privateSync||config.origin!=='http://127.0.0.1:18647')
    throw Error('预发布账本设备配置无效');
  const bindings=z.record(z.string(),z.hash('sha256')).parse(JSON.parse(readFileSync(join(dir,'bindings.json'),'utf8')));
  const client=hubClient(file);
  return {client,dir:join(dir,'ledger'),
    allowed(id:string,identity?:{ownerId:string|null;accountId?:string;legacy?:unknown;parent?:unknown;market?:unknown}){
      return !!identity?.legacy&&identity.ownerId==='chives'&&!identity.parent&&!identity.market&&!!identity.accountId&&
        bindings[id]===createHash('sha256').update(JSON.stringify(['chives',id,identity.accountId])).digest('hex');
    },
    async status(){
      const {mine}=await client.publications();
      const active=mine.filter(w=>w.ledger_here&&Object.hasOwn(bindings,w.slug));
      const rows=active.map(w=>z.object({day:z.string().nullable(),received:z.boolean(),verified:z.boolean()})
        .nullable().parse(w.activity));
      return {active:rows.length,day:rows[0]?.day,received:rows.filter(x=>x?.received).length,
        verified:rows.filter(x=>x?.verified).length};
    }};
}
