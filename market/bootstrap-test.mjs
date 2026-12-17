import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes,createHash} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync,readFileSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {bootstrap} from './bootstrap.mjs'

test('隔离登录：真实本地回调、首次绑定、重启复用、吊销、账号隔离和环境拒绝',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hub-start-'))
 try{
  const env={}
  await bootstrap(root,env,root)
  assert.equal(env.CHIVES_HUB_PROFILE,undefined)
  const file=join(root,'trusted.json')
  env.CHIVES_HUB_CONFIG=file
  const config={stage:true,hub:'https://market.example.org',issuer:'https://login.example.org',clientId:'desktop',
   publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}
  writeFileSync(file,JSON.stringify(config))
  let tokens=new Map(),userId='trialuser',opens=0,query,stage=true,login=true
  const options={
   openBrowser:async url=>{
    opens++
    assert.equal(new URL(url).origin,config.issuer)
    query=new URL(url).searchParams
    const next=new URL(query.get('redirect_uri'))
    assert.equal(next.hostname,'127.0.0.1')
    next.search=new URLSearchParams({state:query.get('state'),code:'fixture'})
    assert.equal((await fetch(next)).status,200)
   },
   request:async(url,opts)=>{
    assert.equal(url.origin,config.hub)
    assert.equal(opts.redirect,'error')
    if(url.pathname==='/v1/health')return Response.json({stage,login})
    if(url.pathname==='/v1/session'&&opts.method==='POST'){
     const body=JSON.parse(opts.body)
     if(opens===1)assert.equal(opts.headers.authorization,undefined)
     else assert.match(opts.headers.authorization,/^Bearer [-_A-Za-z0-9]{43}$/)
     assert.equal(body.nonce,query.get('nonce'))
     assert.equal(body.redirect,query.get('redirect_uri'))
     assert.equal(createHash('sha256').update(body.verifier).digest('base64url'),query.get('code_challenge'))
     const token=randomBytes(32).toString('base64url')
     tokens.set(token,userId)
     return Response.json({userId,token,renewal:randomBytes(32).toString('base64url')})
    }
    const token=opts.headers.authorization.slice(7)
    if(opts.method==='DELETE'){tokens.delete(token);return Response.json({})}
    return tokens.has(token)?Response.json({userId:tokens.get(token)}):Response.json({},{status:401})
   }
  }
  const start=()=>bootstrap(root,env,root,options)
  await start()
  const profile=env.CHIVES_HUB_PROFILE
  assert.equal(statSync(profile).mode&0o777,0o600)
  const previous=readFileSync(profile,'utf8')
  assert.equal(JSON.parse(previous).renewal.length,43)
  await start()
  assert.equal(opens,1)
  tokens.clear();userId='otheruser'
  await assert.rejects(start(),/原绑定/)
  assert.equal(tokens.size,0)
  assert.equal(readFileSync(profile,'utf8'),previous)
  userId='trialuser'
  await start()
  assert.equal(opens,3)
  assert.notEqual(readFileSync(profile,'utf8'),previous)
  stage=false
  await assert.rejects(start(),/环境/)
  stage=true;login=false
  await assert.rejects(start(),/尚未开通/)
  await assert.rejects(bootstrap(root,env,root,{...options,request:async()=>Response.json({},{status:503})}),/暂时不可用/)
  assert.equal(opens,3)
 }finally{rmSync(root,{recursive:true,force:true})}
})
