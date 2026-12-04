import { execFile,execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import semver from 'semver';
import { AcpClient } from '@chives/acp-client';
import { AppError } from '../errors.js';

const run = promisify(execFile);
const registry = 'https://registry.npmjs.org';
const runtime = fileURLToPath(new URL('../../../../runtime/',import.meta.url));
const recommendedFile=fileURLToPath(new URL('../../../../config/dsh-version',import.meta.url));
const recommended=()=>readFileSync(recommendedFile,'utf8').trim();
const versionFile = (data:string) => join(data,'harness','dsh','version');

// Installations predating the per-device pin may still have an exact bundled DSH binary.
function initialVersion(data:string){
 const repo=dirname(dirname(recommendedFile)),meta=join(repo,'runtime-paths.json');
 if(existsSync(meta)){
  const v=JSON.parse(readFileSync(meta,'utf8')) as {dsh_version?:string;dsh_js?:string};
  if(v.dsh_version&&semver.valid(v.dsh_version))return v.dsh_version;
  if(v.dsh_js){let folder=dirname(v.dsh_js);while(dirname(folder)!==folder){
    const f=join(folder,'package.json');if(existsSync(f)){const pkg=JSON.parse(readFileSync(f,'utf8'));if(pkg.name==='@deepseek-ai/dsh'&&semver.valid(pkg.version))return String(pkg.version);}
    folder=dirname(folder);
  }}
 }
 if([join(repo,'user-data'),join(repo,'data')].includes(data)&&existsSync(join(data,'chives.sqlite'))&&existsSync(join(repo,'.git'))){
  try{const previous=execFileSync('git',['show','HEAD@{1}:config/dsh-version'],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();if(semver.valid(previous))return previous;}catch{/* fresh clone */}
 }
 return recommended();
}
export function selectedVersion(data:string):string {
  try {
    const value=readFileSync(versionFile(data),'utf8').trim();
    if (!semver.valid(value)) throw new Error('dsh 版本记录无效');
    return value;
  } catch(error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return initialVersion(data);
    throw error;
  }
}
function downloadEnv(){
  return { ...process.env, npm_config_registry:registry,
    npm_config_cache:process.env.npm_config_cache ?? join(runtime,'npm-cache'),
    ...(process.env.CHIVES_GIT_PROXY?{HTTPS_PROXY:process.env.CHIVES_GIT_PROXY,HTTP_PROXY:process.env.CHIVES_GIT_PROXY}:{}) };
}
async function latestRelease(){
  const npx=process.env.CHIVES_NPX_JS;
  const {stdout}=await run(npx?process.execPath:'npm',[...(npx?[join(dirname(npx),'npm-cli.js')]:[]),'view','@deepseek-ai/dsh','dist-tags.latest','--json','--prefer-online','--fetch-retries=0'],{
    env:downloadEnv(),timeout:20_000
  });
  const version:unknown=JSON.parse(stdout);
  if(typeof version!=='string'||!semver.valid(version))throw new Error('无效的发布版本');
  return version;
}
async function verifyRelease(version:string){
  const temporary=join(runtime,'tmp');
  mkdirSync(temporary,{recursive:true});
  const home=await mkdtemp(join(temporary,'chives-dsh-upgrade-'));
  const pkg='@deepseek-ai/dsh@'+version;
  const env={...downloadEnv(),DSH_HOME:home};
  try {
    const command=process.env.CHIVES_NPX_JS?process.execPath:'npx',args=process.env.CHIVES_NPX_JS?[process.env.CHIVES_NPX_JS]:[];
    const result=await run(command,[...args,'-y',pkg,'--version'],{env,timeout:180_000});
    if(result.stdout.trim()!==version)throw new Error('dsh 版本校验失败');
    const client=new AcpClient({command,args:[...args,'-y',pkg,'--profile','acp'],cwd:home,env},
      {initializeTimeoutMs:45_000});
    try {await client.initialize();} finally {await client.close();}
  } finally {await rm(home,{recursive:true,force:true});}
}
export class KernelManager {
  private latest:string|null=null;
  private busy=false;private lastCheck=0;private checking:Promise<void>|undefined;
  constructor(private readonly data:string,private reload:()=>Promise<void>,
    private discover=latestRelease,private verify=verifyRelease){
    const file=versionFile(data);
    if(!existsSync(file)){mkdirSync(dirname(file),{recursive:true});try{writeFileSync(file,initialVersion(data)+'\n',{flag:'wx',mode:0o600});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}}
    const repo=dirname(dirname(recommendedFile));
    if([join(repo,'user-data'),join(repo,'data')].includes(data)&&existsSync(join(repo,'.git'))){
      try{this.development=execFileSync('git',['config','--bool','chives.development'],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()==='true';}catch{/* ordinary checkout */}
    }
    if(this.development&&recommended()!==selectedVersion(data))this.write(recommendedFile,selectedVersion(data));
  }
  private development=false;
  private write(file:string,value:string){const tmp=file+'.'+randomUUID();writeFileSync(tmp,value+'\n',{mode:file===recommendedFile?0o644:0o600});renameSync(tmp,file);}

  snapshot(){
    const current=selectedVersion(this.data);
    return {current,recommended:recommended(),latest:this.latest,available:this.latest!==null && semver.gt(this.latest,current),busy:this.busy};
  }
  async check(){
    if(this.latest&&Date.now()-this.lastCheck<600000)return;
    this.checking??=this.discover().then(v=>{this.latest=v;this.lastCheck=Date.now();}).catch(()=>{throw new AppError(503,'registry_unavailable','无法查询 npm 官方版本，稍后重试。');}).finally(()=>{this.checking=undefined;});
    await this.checking;
  }
  async upgrade(target:unknown){
    if(this.busy) throw new AppError(409,'busy','内核正在升级');
    if(!this.snapshot().available || target!==this.latest || typeof target!=='string')
      throw new AppError(409,'stale_version','请先检查更新并确认目标版本');
    const previous=selectedVersion(this.data);this.busy=true;
    try {
      await this.verify(target);
      const file=versionFile(this.data),oldRecommendation=recommended();
      this.write(file,target);
      try{if(this.development)this.write(recommendedFile,target);await this.reload();}
      catch(e){this.write(file,previous);if(this.development)this.write(recommendedFile,oldRecommendation);await this.reload().catch(()=>{});throw e;}
    } catch {throw new AppError(503,'upgrade_failed','安装或 ACP 验证失败，仍使用原版本');}
    finally {this.busy=false;}
  }
}
