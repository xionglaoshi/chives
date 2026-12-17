import {ensureSession} from './bootstrap.mjs'
const [settings,dest]=process.argv.slice(2)
if(!settings||!dest)throw Error('需提供受信登录配置和私有凭证文件路径')
console.log('已登录',await ensureSession(settings,dest))
