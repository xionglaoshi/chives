// Publisher-side preview binds consent to the exact contents; no script accepts local account folders.
import {readFileSync} from 'node:fs'
import {fundPackageSchema,fundPackageDigest} from '../apps/server/dist/bots/fund-package.js'
const [file,profile,expected,base]=process.argv.slice(2).filter(x=>x!=='--auto')
const pkg=fundPackageSchema.parse(JSON.parse(readFileSync(file,'utf8')))
if(pkg.format!==2)throw Error('仅支持独立策略包')
const digest=fundPackageDigest(pkg)
if(!expected){
 console.log(JSON.stringify({id:pkg.id,version:pkg.release,fields:Object.keys(pkg),digest},null,2))
}else{
 const {origin,token}=JSON.parse(readFileSync(profile,'utf8'))
 if(new URL(origin).protocol!=='https:'||digest!==expected)throw Error('请重新预览并确认 HTTPS 服务')
 const response=await fetch(new URL('/v1/publish',origin),{method:'POST',redirect:'error',
  headers:{authorization:'Bearer '+token,'content-type':'application/json'},
  body:JSON.stringify({pkg,base:base||null,digest,auto:process.argv.includes('--auto')})})
 if(!response.ok)throw Error('发行被拒绝，核对权限与版本')
 console.log(await response.json())
}
