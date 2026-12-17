import assert from 'node:assert/strict'
import {resolveApplication} from './casdoor-panel.mjs'
import {signIn} from './login.mjs'
const expected={name:'chives-desktop-stage',organization:'chives-stage',clientId:'chives-desktop-stage'}
const ports=[]
for(let i=0;i<2;i++){
 let checked=false
 await assert.rejects(signIn({issuer:'https://identity.example',hub:'https://market.example',clientId:expected.clientId,
  request:()=>assert.fail('disabled login must not request a session'),
  openBrowser:async href=>{
   const u=new URL(href)
   assert.equal(u.pathname,'/login/oauth/authorize')
   const request=(path,opts)=>fetch(new URL(path,'http://127.0.0.1:18648'),opts)
   const {params,enabled}=await resolveApplication(u.search,expected,request)
   assert.equal(enabled,false)
   const back=new URL(params.redirectUri)
   ports.push(back.port)
   for(const [k,v] of [['state','duplicate'],['redirect_uri','https://invalid.example/callback'],['code_challenge_method','plain']]){
    const q=new URLSearchParams(u.search)
    if(k==='state')q.append(k,v);else q.set(k,v)
    await assert.rejects(resolveApplication(q,expected,()=>assert.fail()),/授权/)
   }
   back.search=new URLSearchParams({state:params.state,error:'access_denied'})
   checked=true
   assert.equal((await fetch(back)).status,200)
  }}),/授权未完成/)
 assert(checked)
}
console.log('PASS real Casdoor app lookup, desktop PKCE and loopback cancellation, ports',ports.join(','))
