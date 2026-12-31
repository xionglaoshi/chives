import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

export const hostSessions='host-creation-sessions';

// Each invocation owns at most one mutation. A killed process releases the
// SQLite lock, so a reader can distinguish a crashed job from an active one.
export class HostJob {
  private lock:DatabaseSync|undefined;
  private timer:ReturnType<typeof setInterval>|undefined;
  private dir:string;
  private current='';
  constructor(data:string,private reply:(value:unknown)=>void){
    this.dir=join(data,hostSessions);
    mkdirSync(this.dir,{recursive:true,mode:0o700});
  }
  private path(id:string){return join(this.dir,z.uuid().parse(id));}
  private acquire(id:string){
    const db=new DatabaseSync(this.path(id)+'.sqlite');
    try{db.exec('BEGIN IMMEDIATE');return db;}
    catch(e){
      db.close();
      if(e instanceof Error&&'errcode' in e&&e.errcode===5)return;
      throw e;
    }
  }
  active(id:string){
    if(this.current===id)return false;
    const check=this.acquire(id);
    check?.close();
    return !check;
  }
  claim(id:string){
    if(this.current===id)return;
    if(this.lock)throw Error('一次只能修改一个宿主会话。');
    const db=this.acquire(id);
    if(!db)throw Error('本轮仍在处理，请用 read 查看进度。');
    this.current=id;
    this.lock=db;
    this.clearMarkers();
  }
  private clearMarkers(){
    for(const suffix of ['.cancel','.progress','.progress.tmp'])rmSync(this.path(this.current)+suffix,{force:true});
  }
  progress(id:string){
    try{return readFileSync(this.path(id)+'.progress','utf8');}
    catch{return undefined;}
  }
  async cancel(id:string,revision:number){
    const path=this.path(id);
    writeFileSync(path+'.cancel',String(revision),{mode:0o600});
    for(let i=0;i<50;i++){
      if(!existsSync(path+'.json'))return {cancelled:true};
      if(!this.active(id))break;
      await sleep(100);
    }
    if(!existsSync(path+'.json'))return {cancelled:true};
    throw Error('取消尚未核实，请用 read 查看原会话。');
  }
  start(id:string,revision:number,preview:unknown,status:()=>string,abort:()=>Promise<unknown>){
    this.claim(id);
    this.reply(preview);
    const file=this.path(id)+'.cancel',progress=this.path(id)+'.progress';
    let last='';
    // Never overwrite the last complete turn with partially generated proposals.
    this.timer=setInterval(()=>{
      try{
        if(existsSync(file)&&readFileSync(file,'utf8')===String(revision)){
          clearInterval(this.timer);
          void abort().catch(()=>{/* A commit may already be in progress. Read the saved result. */});
        }else if(status()!==last){
          writeFileSync(progress+'.tmp',status(),{mode:0o600});
          renameSync(progress+'.tmp',progress);
          last=status();
        }
      }catch(error){console.error('保存宿主进度失败',error instanceof Error?error.message:'');}
    },1000);
  }
  close(){
    clearInterval(this.timer);
    if(!this.lock)return;
    try{this.clearMarkers();}finally{this.lock.close();this.lock=undefined;}
  }
}
