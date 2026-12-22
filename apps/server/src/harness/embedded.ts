import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,readFileSync,lstatSync} from 'node:fs';
import {mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {selectedVersion} from './kernel-manager.js';
import {AppError} from '../errors.js';

const root=(data:string)=>join(data,'harness','embedded');
function binary(dir:string,version:string){
  const base=join(dir,'node_modules','@deepseek-ai','dsh');
  const entry=join(base,'lib','bin.js');
  try{
    const meta=JSON.parse(readFileSync(join(base,'package.json'),'utf8'));
    if(meta.name==='@deepseek-ai/dsh'&&meta.version===version&&meta.bin?.dsh==='lib/bin.js'&&existsSync(entry))return entry;
  }catch{/* absent or incomplete */}
  return undefined;
}
export function embeddedBinary(data:string){
  return existsSync(root(data))?binary(root(data),selectedVersion(data)):undefined;
}
async function npm(dir:string,version:string){
  const args=['install','--prefix',dir,'--no-save','--no-audit','--no-fund','--engine-strict','--registry=https://registry.npmjs.org','@deepseek-ai/dsh@'+version];
  const win=process.platform==='win32';
  await promisify(execFile)(win?process.execPath:'npm',win?[join(process.execPath,'..','node_modules/npm/bin/npm-cli.js'),...args]:args,
    {cwd:dir,timeout:300000,windowsHide:true});
}
const pending=new Set<string>();
export async function installEmbedded(data:string,confirmed:unknown,run=npm){
  if(confirmed!==true)throw new AppError(400,'confirmation','请先确认安装 DeepSeek Harness。');
  if(embeddedBinary(data))return;
  if(pending.has(data))throw new AppError(409,'busy','正在安装宿主，请稍候。');
  pending.add(data);
  let stage:string|undefined;
  try{
    const version=selectedVersion(data);
    await mkdir(join(data,'harness'),{recursive:true,mode:0o700});
    stage=await mkdtemp(root(data)+'-');
    await run(stage,version);
    if(!binary(stage,version))throw Error('invalid host');
    await rename(stage,root(data));stage=undefined;
  }catch{throw new AppError(502,'installation','安装失败，原宿主保留。请检查 Node 版本、npm 和网络。');}
  finally{pending.delete(data);if(stage)await rm(stage,{recursive:true,force:true});}
}

export async function manageEmbedded(data:string,action:'test'|'remove',confirmed:unknown,
  probe:()=>Promise<boolean>,beforeRemove:()=>void){
  if(pending.has(data))throw new AppError(409,'busy','正在处理独立宿主，请稍候。');
  if(!embeddedBinary(data)||lstatSync(join(data,'harness')).isSymbolicLink()||lstatSync(root(data)).isSymbolicLink())
    throw new AppError(409,'missing','未找到有效的本机独立宿主。');
  pending.add(data);
  try{
    if(action==='test'){
      const ok=await probe().catch(()=>false);
      if(!ok)throw new AppError(502,'probe','入口正常，模型对话未通过。请检查模型配置、额度和网络。');
      return;
    }
    if(confirmed!==true)throw new AppError(400,'confirmation','请确认卸载独立宿主。');
    beforeRemove();
    await rm(root(data),{recursive:true});
  }finally{pending.delete(data);}
}
