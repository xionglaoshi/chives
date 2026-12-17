import {createHash,randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
const secret=()=>randomBytes(32).toString('base64url')
// Run in the local Chives service. Only the official hub accepts provider tokens.
export async function signIn({issuer,clientId,hub,openBrowser,previousToken,request=fetch,timeout=180000}){
 if(!clientId||!issuer||!hub)throw Error('官方登录尚未配置')
 for(const url of [issuer,hub])if(new URL(url).protocol!=='https:')throw Error('登录地址必须使用 HTTPS')
 const verifier=secret(),state=secret(),nonce=secret()
 const challenge=createHash('sha256').update(verifier).digest('base64url')
 const server=createServer()
 await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
 const redirect='http://127.0.0.1:'+server.address().port+'/callback'
 const url=new URL('/login/oauth/authorize',issuer)
 url.search=new URLSearchParams({client_id:clientId,response_type:'code',redirect_uri:redirect,
  scope:'openid profile',state,nonce,code_challenge:challenge,code_challenge_method:'S256'})
 let timer
 try{
  const response=new Promise((ok,fail)=>{
   timer=setTimeout(()=>fail(Error('登录超时')),timeout)
   server.on('request',(req,res)=>{
    const u=new URL(req.url,redirect)
    res.setHeader('Content-Type','text/plain;charset=utf-8')
    res.setHeader('Cache-Control','no-store')
    if(req.method!=='GET'||req.headers.host!==new URL(redirect).host||u.pathname!=='/callback'||u.searchParams.get('state')!==state){
     res.writeHead(400);res.end('无效请求');return
    }
    const code=u.searchParams.get('code')
    res.end('请返回 Chives 查看验证结果。')
    if(code)ok(code);else fail(Error('授权未完成'))
   })
  })
  const [code]=await Promise.all([response,openBrowser(url.href)])
  const r=await request(new URL('/v1/session',hub),{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{'content-type':'application/json',...(previousToken?{authorization:'Bearer '+previousToken}:{})},body:JSON.stringify({code,verifier,redirect,nonce})})
  if(!r.ok)throw Error('官方账号验证失败')
  const session=await r.json()
  if(!session.token||!session.userId)throw Error('授权结果不完整')
  return session
 }finally{clearTimeout(timer);server.close();server.closeAllConnections()}
}
