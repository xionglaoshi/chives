import {createHash,randomBytes} from 'node:crypto'
import {createRemoteJWKSet,jwtVerify} from 'jose'
import {z} from 'zod'
export function oidc(pool,env){
const {OIDC_ISSUER:issuer,OIDC_CLIENT_ID:clientId,OIDC_JWKS:jwksUrl,OIDC_TOKEN:tokenUrl}=env
const configured=!!clientId&&[issuer,jwksUrl,tokenUrl].every(url=>url&&new URL(url).protocol==='https:')
const keys=configured&&createRemoteJWKSet(new URL(jwksUrl))
const sha=s=>createHash('sha256').update(s).digest('hex')
const auth=z.strictObject({code:z.string().min(1),verifier:z.string().regex(/^[A-Za-z0-9_-]{43}$/),
 redirect:z.string().regex(/^http:\/\/127\.0\.0\.1:\d{1,5}\/callback$/),nonce:z.string().min(32)})
async function session(body,previousToken){
 if(!configured)throw Error('登录待配置')
 const {code,verifier,redirect,nonce}=auth.parse(body)
 const token=await fetch(tokenUrl,{method:'POST',signal:AbortSignal.timeout(12000),redirect:'error',
  body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,code,code_verifier:verifier,redirect_uri:redirect})})
 if(!token.ok)throw Error()
 const {payload}=await jwtVerify((await token.json()).id_token,keys,{issuer,audience:clientId,algorithms:['RS256'],requiredClaims:['sub','exp','iat']})
 if(payload.nonce!==nonce||typeof payload.sub!=='string'||!payload.sub.trim()||
    (payload.azp!==undefined&&payload.azp!==clientId)||
    (Array.isArray(payload.aud)&&payload.aud.length>1&&payload.azp!==clientId))throw Error('身份声明不符')
 const value=randomBytes(32).toString('base64url'),renewal=randomBytes(32).toString('base64url')
 const {rows:[owner]}=await pool.query(`with account as (
  insert into users(subject,handle) values($1,$2) on conflict(subject) do update set subject=excluded.subject
  where not users.disabled returning id,handle
 ), renewed as (
  update devices d set token_hash=$3,renewal_hash=$5,registered_at=now(),expires_at=now()+interval '1 day',
    closure_hash=null,closure_until=null
  from account a where d.owner_id=a.id and d.token_hash=$4 and d.revoked_at is null
   and d.expires_at<=now() and d.expires_at>now()-interval '7 days' returning d.owner_id
 ), issued as (
  insert into devices(owner_id,token_hash,renewal_hash,expires_at) select id,$3,$5,now()+interval '1 day' from account
  where not exists(select 1 from renewed) returning owner_id
 ) select handle from account join (select owner_id from issued union all select owner_id from renewed) as granted
 on granted.owner_id=account.id`,
 [JSON.stringify([issuer,payload.sub]),'u'+randomBytes(9).toString('hex'),sha(value),previousToken?sha(previousToken):null,sha(renewal)])
 if(!owner)throw Error('账号不可用')
 return {userId:owner.handle,token:value,renewal}
}
async function extend(token,body){
 const {renewal}=z.strictObject({renewal:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).parse(body)
 const {rows:[device]}=await pool.query(`update devices d set expires_at=greatest(d.expires_at,
  least(now()+interval '1 day',d.registered_at+interval '30 days'))
  from users u where d.owner_id=u.id and not u.disabled and d.revoked_at is null
   and d.token_hash=$1 and d.renewal_hash=$2 and d.expires_at>now()
   and d.registered_at+interval '30 days'>now()
  returning d.expires_at`,[sha(token),sha(renewal)])
 if(!device)throw Error('设备需重新验证')
 return {expiresAt:device.expires_at.toISOString()}
}
return {configured,session,extend}
}
