import {execFile,spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,readFileSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {promisify} from 'node:util';
import {AppError} from '../errors.js';

const exec=promisify(execFile);
export type UpdateJob={state?:'installing'|'protected'|'current'|'done'|'error';message?:string;revision?:string;pid?:number;started?:number;finished?:number};
export type RepositoryStatus={revision:string;installed:string;count:number;changedRevision:boolean;protected:boolean;localOnly:number;summary:string[];job?:UpdateJob};
export class Updates{
 private cached:{at:number;report:RepositoryStatus}|undefined;private checking:Promise<RepositoryStatus>|undefined;private launching=false;
 private readonly state:string;private readonly worker:string;private readonly python:string;
 constructor(private readonly root:string){
  const home=basename(dirname(root))==='releases'?dirname(dirname(root)):root;
  this.state=join(home,'runtime','repository-update');this.worker=join(root,'scripts','repository_update.py');
  this.python=process.env.CALENDAR_PYTHON||join(root,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
 }
 job():UpdateJob{
  let job:UpdateJob={};
  try{job=JSON.parse(readFileSync(join(this.state,'job.json'),'utf8'));}catch{/* no job yet */}
  if(job.state==='installing'&&job.pid){try{process.kill(job.pid,0);}catch{job={state:'error',message:'上次更新已中断，可以重试。'};}}
  return job;
 }
 async check(fresh=false):Promise<RepositoryStatus>{
  if(!fresh&&this.cached&&Date.now()-this.cached.at<120000)return {...this.cached.report,job:this.job()};
  this.checking??=exec(this.python,[this.worker,this.root,'check'],{timeout:180000,maxBuffer:200000,windowsHide:true})
    .then(({stdout})=>{const report=JSON.parse(stdout) as RepositoryStatus;this.cached={at:Date.now(),report};return report;})
    .catch(()=>{throw new AppError(503,'update_source','暂时无法比对 GitHub main，请检查网络后重试。');})
    .finally(()=>{this.checking=undefined;});
  return this.checking;
 }
 // The installer can replace and restart this server. Its receipt lives outside the release.
 async applyLatest():Promise<RepositoryStatus>{
  if(this.launching||this.job().state==='installing')throw new AppError(409,'update_busy','整库更新正在执行。');
  this.launching=true;
  try{
   const report=await this.check(true);
   if(report.protected||(!report.changedRevision&&!report.count))return {...report,job:{state:report.protected?'protected':'current'}};
   mkdirSync(this.state,{recursive:true});const fd=openSync(join(this.state,'last-install.log'),'w',0o600);
   try{
    let pid:number|undefined;
    if(process.platform==='win32'){
     // The packaged service tree is stopped with taskkill /T during activation.
     // A local WMI process keeps the installer alive across that restart.
     const args=[this.python,this.worker,this.root,'apply'];
     if(args.some(a=>a.includes('"')))throw Error('Windows 安装路径无效');
     const line=args.map(a=>'"'+a.replace(/(\\+)$/,'$1$1')+'"').join(' ');
     const command="$ErrorActionPreference='Stop'; $r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$env:CHIVES_UPDATE_COMMAND;CurrentDirectory=$env:CHIVES_UPDATE_DIRECTORY}; if($r.ReturnValue -ne 0){throw 'Cannot start Chives updater'}; $r.ProcessId";
     const r=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{env:{...process.env,CHIVES_UPDATE_COMMAND:line,CHIVES_UPDATE_DIRECTORY:this.root},windowsHide:true,timeout:20000});
     pid=Number(r.stdout.trim());
    }else{
     const child=spawn(this.python,[this.worker,this.root,'apply'],{cwd:this.root,detached:true,stdio:['ignore',fd,fd]});
     await new Promise<void>((ok,no)=>{child.once('error',no);child.once('spawn',ok);});child.unref();pid=child.pid;
    }
    if(!pid||!Number.isSafeInteger(pid))throw new AppError(503,'update_worker','无法启动更新程序。');
    this.cached=undefined;
    for(let i=0;i<100;i++){const job=this.job();if(job.pid===pid)return {...report,job};await new Promise(r=>setTimeout(r,50));}
    throw new AppError(503,'update_worker','未收到更新程序启动回执，请检查更新日志。');
   }finally{closeSync(fd);}
  }finally{this.launching=false;}
 }
}
