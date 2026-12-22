import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { ChivesConfig } from '../config.js';
import { AppError } from '../errors.js';

type Kind = 'user' | 'assets';
type Receipt = {status:'idle'|'pending'|'restored'|'failed'; kind?:Kind; files?:number; error?:string};

export class WorkbenchBackup {
  constructor(private config:Pick<ChivesConfig,'repoRoot'|'dataDir'>) {}

  private async run<T>(action:string, kind?:Kind, path?:string):Promise<T> {
    const {repoRoot,dataDir}=this.config;
    const local=(process.platform==='win32'?'python':'python3');
    const python=process.env.CALENDAR_PYTHON || (existsSync(local)?local:process.platform==='win32'?'python':'python3');
    try {
      const {stdout}=await promisify(execFile)(python,[join(repoRoot,'scripts/workbench-backup.py'),repoRoot,dataDir,action,
        ...(kind&&path?[kind,path]:[])],{maxBuffer:1024*1024,windowsHide:true});
      return JSON.parse(stdout) as T;
    } catch(error) {
      const message=(error as {stderr?:string}).stderr?.trim().split('\n').at(-1)?.slice(0,240);
      throw new AppError(409,'workbench_backup',message||'未能处理备份 ZIP，请检查文件和可用磁盘空间。');
    }
  }

  async applyPending() {
    const data=this.config.dataDir;
    const pending=join(dirname(data),'.chives-backup-'+basename(data),'pending');
    if(existsSync(pending))return await this.run<Receipt>('apply');
  }

  status(){return this.run<Receipt>('status');}

  async download(kind:Kind,response:ServerResponse,portable=false) {
    const dir=await mkdtemp(join(tmpdir(),'chives-backup-'));
    try {
      const path=join(dir,'backup.zip');
      await this.run(portable?'portable':'export',kind,path);
      const name=`Chives-${portable?'换机用户数据':kind==='user'?'用户数据':'数据资产'}-${new Date().toISOString().slice(0,10)}.zip`;
      response.writeHead(200,{'Content-Type':'application/zip','Cache-Control':'no-store',
        'Content-Length':(await stat(path)).size,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name)});
      await pipeline(createReadStream(path),response);
    } finally { await rm(dir,{recursive:true,force:true}); }
  }

  async stage(kind:Kind,request:IncomingMessage,ensureIdle:()=>void) {
    ensureIdle();
    if((await this.status()).status==='pending')throw new AppError(409,'backup_pending','已有等待重启的导入。');
    const dir=await mkdtemp(join(tmpdir(),'chives-import-'));
    try {
      const path=join(dir,'backup.zip');
      await pipeline(request,createWriteStream(path,{flags:'wx',mode:0o600}));
      ensureIdle();
      return await this.run<Receipt>('prepare',kind,path);
    } finally { await rm(dir,{recursive:true,force:true}); }
  }
}
