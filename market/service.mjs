import {validatePackage} from './validate-package.mjs'
import {samples,consent} from './cohort.mjs'
import {ownerLibrary,privatePackage} from './activity.mjs'
import {closeAccount} from './closure.mjs'
import {profile} from './profile.mjs'
import {receive} from './receive.mjs'
import {browse,detail} from './public.mjs'
import pg from 'pg'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {userInfo} from 'node:os'
import {oidc} from './oidc.mjs'
import {z} from 'zod'
import {repository,archive,digest} from './repository.mjs'
const user=userInfo().username
if(!/^chives-hub-(stage|prod)$/.test(user))throw Error('独立服务账号必需')
const stage=user.endsWith('-stage'),host='/var/lib/'+user
const pool=new pg.Pool({host,user,database:'postgres',max:6})
const market=repository(pool,readFileSync(host+'/signing.pem'),validatePackage)
const {configured,session,extend}=oidc(pool,process.env)
const sha=s=>createHash('sha256').update(s).digest('hex')
const server=createServer(async(req,res)=>{
 const send=(code,out)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(out))}
 try{
  const url=new URL(req.url,'http://localhost'),path=req.method+' '+url.pathname
  if(path==='GET /v1/health'){
   await pool.query('select 1')
   return send(200,{stage,login:configured})
  }
  let size=0,parts=[]
  for await(const chunk of req){size+=chunk.length;if(size>(['POST /v1/sync','POST /v1/publish'].includes(path)?12582912:32768))return send(413,{});parts.push(chunk)}
  const body=size?JSON.parse(Buffer.concat(parts).toString()):{}
  const credential=req.headers.authorization?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/)?.[1]
  if(path==='POST /v1/session')return configured?send(200,await session(body,credential)):send(503,{error:'登录待配置'})
  if(!credential)return send(401,{})
  const {rows:[actor]}=await pool.query(`select u.id,u.handle,d.id device from users u join devices d on d.owner_id=u.id
   where d.token_hash=$1 and not u.disabled and d.revoked_at is null and d.expires_at>now()`,[sha(credential)])
  if(!actor)return send(401,{})
  if(path==='POST /v1/extend')return configured?send(200,await extend(credential,body)):send(503,{})
  if(path==='POST /v1/closure')return send(200,await closeAccount(pool,actor,body))
  if(path==='GET /v1/profile')return send(200,await profile(pool,actor))
  if(path==='POST /v1/profile')return send(200,await profile(pool,actor,body))
  if(path==='GET /v1/reviews'){
   const after=url.searchParams.get('after'),target=url.searchParams.get('botId')
   if(after)z.string().regex(/^\d{1,18}_[0-9a-f-]{36}$/).parse(after)
   if(target!==null)z.uuid().parse(target)
   return send(200,await market.pending(actor.id,after,target))
  }
  if(path==='POST /v1/cancel-review')return send(200,await market.cancel(actor.id,body.botId))
  if(path==='POST /v1/submit')return send(200,await market.submit(actor.id,body.botId,body.digest,body.auto===true))
  if(path==='POST /v1/unlist')return send(200,await market.cancel(actor.id,body.botId,true,body.releaseId))
  if(path==='POST /v1/usage-consent'){
   const cmd=z.strictObject({botId:z.uuid(),enabled:z.boolean()}).parse(body)
   const result=await pool.query(`update bots set share_usage=$1,usage_grant=case when $1 then gen_random_uuid() else null end where id=$2 and owner_id=$3
    and (not $1 or ledger_device=$4) returning share_usage`,[cmd.enabled,cmd.botId,actor.id,actor.device])
   if(!result.rowCount)throw Error()
   return send(200,result.rows[0])
  }
  if(path==='GET /v1/usage-grants'){
   const result=await pool.query('select slug,usage_grant from bots where owner_id=$1 and ledger_device=$2 and share_usage',[actor.id,actor.device])
   return send(200,result.rows)
  }
  if(path==='POST /v1/ledger-consent'){
   const command=z.strictObject({botId:z.uuid(),enabled:z.boolean(),slug:z.string(),binding:z.hash('sha256').optional()}).parse(body)
   const updated=await pool.query(`update bots set ledger_device=$1,share_usage=false,usage_grant=null,
    ledger_binding=case when $1::uuid is null then ledger_binding else $5 end
    where id=$2 and owner_id=$3 and slug=$4 and ($1::uuid is null or (
     $5::text is not null and (ledger_device is null or ledger_device=$1)
     and exists(select 1 from devices d where d.id=$1 and d.owner_id=$3
       and d.revoked_at is null and d.expires_at>now() for share)
     and (ledger_binding=$5 or (ledger_binding is null and not exists(select 1 from accounts a where a.bot_id=bots.id)))
    )) returning slug`,
    [command.enabled?actor.device:null,command.botId,actor.id,command.slug,command.binding??null])
   if(!updated.rowCount)throw Error()
   return send(200,{slug:command.slug,enabled:command.enabled})
  }
  if(path==='GET /v1/ledger-grants'){
   const grants=await pool.query('select slug from bots where owner_id=$1 and ledger_device=$2',[actor.id,actor.device])
   return send(200,grants.rows.map(x=>x.slug))
  }
  if(path==='GET /v1/sample-grants'){
   const grants=await pool.query(`select c.request_id,g.grant_id from clone_consents g join clones c using(request_id)
    join releases r on r.id=c.release_id where g.device_id=$1 and c.owner_id=$2 and r.withdrawn_at is null`,[actor.device,actor.id])
   return send(200,grants.rows)
  }
  if(path==='GET /v1/samples')return send(200,await samples(pool,actor))
  if(path==='POST /v1/sample-consent')return send(200,await consent(pool,actor,body))
  if(path==='POST /v1/private-package')return send(200,await privatePackage(pool,actor,body))
  if(path==='GET /v1/mine'){
   return send(200,await ownerLibrary(pool,actor))
  }
  if(path==='POST /v1/approve')return send(200,await market.approve(actor.id,body.botId,body.digest))
  if(path==='POST /v1/withdraw'){
   const result=await pool.query('update releases set withdrawn_at=now() where id=$1 and bot_id in(select id from bots where owner_id=$2)',[body.id,actor.id])
   return send(200,{withdrawn:result.rowCount===1})
  }
  if(path==='POST /v1/publish'){
   if(digest(body.pkg)!==body.digest)throw Error()
   return send(200,await market.put(actor.id,body.pkg,body.base,true,body.auto===true))
  }
  if(path==='GET /v1/devices'){
   const devices=await pool.query(`select id,registered_at,expires_at,id=$2 as current from devices where owner_id=$1 and revoked_at is null and expires_at>now()-interval '7 days' order by registered_at desc`,[actor.id,actor.device])
   return send(200,devices.rows)
  }
  if(path==='POST /v1/revoke'){
   const updated=await pool.query(`update devices set revoked_at=now() where id=$1 and owner_id=$2 and revoked_at is null and expires_at>now()-interval '7 days'`,[body.device,actor.id])
   return send(200,{revoked:updated.rowCount===1})
  }
  if(path==='POST /v1/sync')return send(200,await receive(pool,market,actor,body))
  if(path==='GET /v1/me')return send(200,{userId:actor.handle})
  if(path==='DELETE /v1/session'){
   await pool.query('update devices set revoked_at=now() where id=$1',[actor.device]);return send(200,{})
  }
  if(path==='GET /v1/browse')return send(200,await browse(pool,url))
  if(path==='GET /v1/detail')return send(200,await detail(pool,url.searchParams.get('id')))
  if(path==='GET /v1/resolve'){
   const {rows}=await pool.query(`select r.id from releases r join bots b on b.id=r.bot_id
    join users u on u.id=b.owner_id where b.slug=$1 and u.handle=$2 and r.version=$3
    and r.withdrawn_at is null and not u.disabled`,['slug','owner','version'].map(k=>url.searchParams.get(k)))
   return rows.length===1?send(200,rows[0]):send(404,{error:'release_unavailable'})
  }
  if(path==='GET /v1/catalog')return send(200,await market.list((url.searchParams.get('q')||'').slice(0,80),z.coerce.number().int().nonnegative().parse(url.searchParams.get('offset')||0)))
  if(path==='POST /v1/entitlement')return send(200,(await market.acquire(actor.id,body)).approval)
  if(path==='POST /v1/clone'||path==='POST /v1/zip'){
   const clone=await market.acquire(actor.id,body)
   if(path.endsWith('zip')){
    res.writeHead(200,{'content-type':'application/zip','cache-control':'no-store','content-disposition':'attachment; filename="chives.zip"'})
    return res.end(archive(clone))
   }
   return send(200,clone)
  }
  if(path==='POST /v1/installed')return send(200,await market.installed(actor.id,body.requestId))
  send(404,{})
 }catch{send(400,{error:'请求未通过校验'})}
})
server.listen(stage?18647:18648,'127.0.0.1')
