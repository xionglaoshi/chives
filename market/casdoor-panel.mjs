import {mountLogin} from './login-panel.mjs'

// Same origin as Casdoor. Never forward the authorization query to a third party.
export async function resolveApplication(search,expected,request=fetch){
 const q=new URLSearchParams(search)
 const take=k=>{
  if(q.getAll(k).length!==1||!q.get(k))throw Error('授权参数不完整')
  return q.get(k)
 }
 const p={clientId:take('client_id'),responseType:take('response_type'),redirectUri:take('redirect_uri'),
  type:'code',scope:take('scope'),state:take('state'),nonce:take('nonce'),
  code_challenge_method:take('code_challenge_method'),code_challenge:take('code_challenge')}
 if(p.clientId!==expected.clientId||p.responseType!=='code'||p.scope!=='openid profile'||
    p.code_challenge_method!=='S256'||![p.code_challenge,p.state,p.nonce].every(v=>/^[\w-]{43}$/.test(v))||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/callback$/.test(p.redirectUri)||
    Number(new URL(p.redirectUri).port)<1024)throw Error('授权请求不匹配')
 const result=await request('/api/get-app-login?'+new URLSearchParams(p),{
  credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)})
 if(!result.ok)throw Error('未取得登录应用')
 const {status,data}=await result.json()
 if(status!=='ok'||data?.clientId!==p.clientId||data.organization!==expected.organization||
    data.name!==expected.name||data.enableGuestSignin!==false||data.signinMethods?.length!==1||
    data.signinMethods[0].name!=='Verification code'||data.signinMethods[0].rule!=='Phone only')
  throw Error('登录应用配置不符')
 return {params:p,enabled:data.disableSignin===false&&data.enableSignUp===true}
}
export async function mountCasdoor(root,expected,channels,search=location.search){
 root.textContent='正在核对 Chives 登录请求…'
 try{
  const {params,enabled}=await resolveApplication(search,expected)
  return mountLogin(root,enabled&&channels?channels(params):{})
 }catch{root.textContent='登录请求无效或暂不可用，请从 Chives 重新打开。'}
}
