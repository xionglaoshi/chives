import {createHash,createPublicKey,randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,renameSync,mkdirSync,lstatSync,rmSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {homedir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {signIn} from './login.mjs'

export const browser=url=>process.platform==='win32'?promisify(execFile)('rundll32',['url.dll,FileProtocolHandler',url]):
 promisify(execFile)(process.platform==='darwin'?'open':'xdg-open',[url])

function settings(file){
 const {hub,issuer,clientId,publicKey,stage}=JSON.parse(readFileSync(file,'utf8'))
 for(const value of [issuer,hub]){
  const url=new URL(value)
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('官方服务须使用独立 HTTPS 域名')
 }
 if(typeof stage!=='boolean'||typeof clientId!=='string'||!clientId.trim()||createPublicKey(publicKey).asymmetricKeyType!=='ed25519')
  throw Error('官方登录配置不完整')
 return {issuer,hub,clientId,publicKey,stage}
}
function store(dest,profile){
 const temp=dest+'.'+randomUUID()
 mkdirSync(dirname(dest),{recursive:true,mode:0o700})
 try{
  writeFileSync(temp,JSON.stringify(profile),{flag:'wx',mode:0o600,flush:true})
  renameSync(temp,dest)
 }finally{rmSync(temp,{force:true})}
}

export async function ensureSession(file,dest,{openBrowser=browser,request=fetch}={}){
 const config=settings(file)
 const check=async(path,token)=>{
  const response=await request(new URL('/v1/'+path,config.hub),{redirect:'error',signal:AbortSignal.timeout(12000),
   headers:token?{authorization:'Bearer '+token}:{}})
  if(token&&response.status===401)return null
  if(!response.ok)throw Error('官方服务暂时不可用')
  return response.json()
 }
 const health=await check('health')
 if(health.stage!==config.stage)throw Error('登录环境不匹配')
 if(health.login!==true)throw Error('微信和短信登录尚未开通')
 const stat=lstatSync(dest,{throwIfNoEntry:false})
 if(stat&&(!stat.isFile()||(process.platform!=='win32'&&(stat.mode&0o077))))throw Error('请检查登录凭证文件权限')
 const previous=stat?JSON.parse(readFileSync(dest,'utf8')):null
 if(previous){
  if(previous.origin!==config.hub||previous.publicKey!==config.publicKey||!previous.ownerId||!/^[-_A-Za-z0-9]{43}$/.test(previous.token))throw Error('本机已有其他环境的凭证')
  const me=await check('me',previous.token)
  if(me){
   if(me.userId!==previous.ownerId)throw Error('本机账号归属不符')
   return previous.ownerId
  }
 }
 const {userId,token,renewal}=await signIn({...config,openBrowser,request,previousToken:previous?.token})
 if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(userId)||!/^[-_A-Za-z0-9]{43}$/.test(token))throw Error('登录响应无效')
 if((await check('me',token))?.userId!==userId)throw Error('设备验证未通过')
 if(previous&&previous.ownerId!==userId){
  await request(new URL('/v1/session',config.hub),{method:'DELETE',redirect:'error',signal:AbortSignal.timeout(10000),
   headers:{authorization:'Bearer '+token}})
  throw Error('请使用此工作台原绑定账号登录')
 }
 if(renewal!==undefined&&!/^[-_A-Za-z0-9]{43}$/.test(renewal))throw Error('续期凭证无效')
 store(dest,{origin:config.hub,ownerId:userId,token,renewal,publicKey:config.publicKey,privateSync:previous?.privateSync??true,ledgerBots:[]})
 return userId
}

export async function bootstrap(root,env=process.env,home=homedir(),options){
 const file=env.CHIVES_HUB_CONFIG||join(root,'config','official-hub.json')
 if(!env.CHIVES_HUB_CONFIG&&!lstatSync(file,{throwIfNoEntry:false}))return
 const base=basename(dirname(root))==='releases'?dirname(dirname(root)):root
 const scope=createHash('sha256').update(resolve(env.CHIVES_DATA_DIR||base)).digest('hex')
 const dest=join(home,'.config','chives','sessions',scope+'.json')
 await ensureSession(file,dest,options)
 env.CHIVES_HUB_PROFILE=dest
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await bootstrap(resolve(process.argv[2]))}
 catch(e){console.error('Chives 登录未完成',e.message);process.exitCode=1}
}
