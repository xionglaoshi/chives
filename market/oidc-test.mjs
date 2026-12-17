// Run under the stage Unix user with a disposable loopback-only certificate.
import {createServer} from 'node:https'
import {randomUUID,createHash,generateKeyPairSync} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {userInfo} from 'node:os'
import {SignJWT} from 'jose'
import pg from 'pg'
import assert from 'node:assert/strict'
import {oidc} from './oidc.mjs'
import {signIn} from './login.mjs'
const user=userInfo().username
assert.equal(user,'chives-hub-stage')
const host='/var/lib/'+user,database='oidc_'+randomUUID().replaceAll('-','')
const admin=new pg.Client({user,host,database:'postgres'})
const pool=new pg.Pool({host,user,database,max:2})
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const kid=randomUUID(),clientId='desktop',codes=new Map()
const sha=x=>createHash('sha256').update(x)
let issuer,session,extend,mode='ok',last
const server=createServer({key:readFileSync(process.argv[2]),cert:readFileSync(process.env.NODE_EXTRA_CA_CERTS)},async(req,res)=>{
 const json=x=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(x))}
 try{
  const u=new URL(req.url,issuer)
  if(u.pathname==='/jwks')return json({keys:[{...publicKey.export({format:'jwk'}),kid,alg:'RS256'}]})
  if(u.pathname==='/login/oauth/authorize'){
   const q=u.searchParams
   assert.equal(q.get('client_id'),clientId)
   assert.equal(q.get('code_challenge_method'),'S256')
   const next=new URL(q.get('redirect_uri')),code=randomUUID()
   codes.set(code,q)
   next.search=new URLSearchParams({code,state:q.get('state')})
   res.writeHead(302,{location:next.href});return res.end()
  }
  let data=''
  for await(const chunk of req)data+=chunk
  if(u.pathname==='/v1/session'){last=JSON.parse(data);return json(await session(last,req.headers.authorization?.slice(7)))}
  assert.equal(u.pathname,'/token')
  const body=new URLSearchParams(data),code=body.get('code'),q=codes.get(code)
  codes.delete(code)
  assert(q)
  assert.equal(body.get('redirect_uri'),q.get('redirect_uri'))
  assert.equal(body.get('client_id'),clientId)
  assert.equal(sha(body.get('code_verifier')).digest('base64url'),q.get('code_challenge'))
  const jwt=new SignJWT({nonce:mode==='nonce'?'wrong':q.get('nonce'),azp:mode==='azp'?'wrong':clientId})
   .setProtectedHeader({alg:'RS256',kid}).setIssuedAt().setIssuer(issuer)
   .setSubject(mode==='empty'?'':mode==='other'?'other-user':'fixture-user').setAudience(mode==='aud'?'wrong':clientId)
   .setExpirationTime(mode==='expired'?1:'60s')
  json({id_token:await jwt.sign(privateKey)})
 }catch{res.statusCode=400;json({})}
})
await admin.connect()
await admin.query('create database '+database)
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 issuer='https://127.0.0.1:'+server.address().port
 ;({session,extend}=oidc(pool,{OIDC_CLIENT_ID:clientId,OIDC_ISSUER:issuer,OIDC_TOKEN:issuer+'/token',OIDC_JWKS:issuer+'/jwks'}))
 const login=previousToken=>signIn({issuer,hub:issuer,previousToken,clientId,openBrowser:async url=>assert.equal((await fetch(url)).status,200)})
 const first=await login()
 await assert.rejects(session(last))
 const second=await login()
 assert.equal(first.userId,second.userId)
 assert.notEqual(first.token,second.token)
 assert.equal((await pool.query('select * from devices where token_hash=$1',[sha(first.token).digest('hex')])).rowCount,1)
 console.log('PASS loopback HTTPS, PKCE, JWKS, one-use code, stable identity and separate devices')
 for(mode of ['empty','nonce','azp','aud','expired'])await assert.rejects(login(),/官方账号验证失败/)
 mode='ok'
 const tokenHash=t=>sha(t).digest('hex')
 const device=async token=>(await pool.query('select id from devices where token_hash=$1',[tokenHash(token)])).rows[0]?.id
 const old=await device(first.token)
 const renew=x=>extend(x.token,{renewal:x.renewal})
 assert.notEqual(first.renewal,first.token)
 await assert.rejects(renew({...first,renewal:second.renewal}))
 await pool.query("update devices set expires_at=now()+interval '15 minutes',registered_at=date_trunc('milliseconds',now())-interval '12 days' where id=$1",[old])
 const before=(await pool.query('select registered_at from devices where id=$1',[old])).rows[0]
 await renew(first)
 assert.equal((await pool.query("select 1 from devices where id=$1 and registered_at=$2 and expires_at>now()+interval '23 hours'",[old,before.registered_at])).rowCount,1)
 await pool.query("update devices set registered_at=now()-interval '29 days 23 hours',expires_at=now()+interval '1 minute' where id=$1",[old])
 await renew(first)
 assert.equal((await pool.query("select 1 from devices where id=$1 and expires_at=registered_at+interval '30 days'",[old])).rowCount,1)
 console.log('PASS active renewal, independent secret, registration time preserved, 30-day hard stop')
 await pool.query("insert into bots(owner_id,slug,ledger_device) select owner_id,'demo',$1 from devices where id=$1",[old])
 await pool.query("update devices set expires_at=now()-interval '1 hour',closure_hash='old' where id=$1",[old])
 await assert.rejects(renew(first))
 mode='nonce'
 await assert.rejects(login(first.token),/官方账号验证失败/)
 assert.equal(await device(first.token),old)
 mode='ok'
 mode='other'
 const foreign=await login(first.token)
 assert.notEqual(foreign.userId,first.userId)
 assert.notEqual(await device(foreign.token),old)
 assert.equal(await device(first.token),old)
 mode='ok'
 const renewed=await login(first.token)
 assert.equal(await device(renewed.token),old)
 assert.equal(await device(first.token),undefined)
 assert.equal((await pool.query('select 1 from bots b join devices d on b.ledger_device=d.id where d.token_hash=$1 and d.expires_at>now() and d.closure_hash is null',[tokenHash(renewed.token)])).rowCount,1)
 await pool.query("update devices set revoked_at=now(),expires_at=now()-interval '1 day' where id=$1",[old])
 await assert.rejects(renew(renewed))
 const fresh=await login(renewed.token)
 assert.notEqual(await device(fresh.token),old)
 const other=await device(second.token)
 await pool.query("update devices set expires_at=now()-interval '8 days' where id=$1",[other])
 assert.notEqual(await device((await login(second.token)).token),other)
 console.log('PASS verified re-login retains grant, rotates token, clears closure, excludes revoked and stale devices')
 await pool.query('update users set disabled=true')
 await assert.rejects(renew(fresh))
 await assert.rejects(login(),/官方账号验证失败/)
 assert.equal((await pool.query('select * from users')).rowCount,2)
 assert.equal((await pool.query('select * from devices')).rowCount,5)
 console.log('PASS invalid claims and suspended user rejected without extra account or device')
}finally{
 server.close();server.closeAllConnections()
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
