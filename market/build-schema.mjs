// Run at the repository root. Build a schema-only artifact for the standalone hub.
import {createRequire} from 'node:module'
const {build}=createRequire(createRequire(new URL('../apps/server/package.json',import.meta.url)).resolve('tsx'))('esbuild')
import {readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
const root=process.argv[2]
if(!root)throw Error('需要隔离输出目录')
const output=await build({
 entryPoints:['apps/server/src/bots/fund-package.ts'],bundle:true,platform:'node',format:'esm',
 target:'node18',packages:'external',write:false,
 plugins:[{name:'schema-only',setup(ctx){
  ctx.onResolve({filter:/^(\.|node:)/},async args=>{
   if(args.pluginData)return
   const r=await ctx.resolve(args.path,{resolveDir:args.resolveDir,kind:args.kind,pluginData:true})
   return {...r,sideEffects:false}
  })
 }}]
})
let code=output.outputFiles[0].text
const config='JSON.parse(readFileSync(new URL("../../../../config/fund-native-parameters.json", import.meta.url), "utf8"))'
if(code.split(config).length!==2)throw Error('原生策略参数资源入口变化')
code=code.replace(config,()=>JSON.stringify(JSON.parse(readFileSync('config/fund-native-parameters.json','utf8'))))
if(/node:sqlite|import\.meta/.test(code))throw Error('发行包校验器依赖本机资源')
writeFileSync(resolve(root,'package-schema.mjs'),code)
