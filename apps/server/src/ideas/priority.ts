import type {ChildProcess} from 'node:child_process';
import {AppError} from '../errors.js';

// One local workbench, one heavy research slot. Account operations never queue.
export class ResearchPriority {
  private operations=0;
  private occupied=false;
  private readonly waiting=new Set<()=>void>();
  private readonly controls=new Set<(pause:boolean)=>void>();

  async operate<T>(work:()=>Promise<T>){
    try{
      if(++this.operations===1)for(const control of this.controls)control(true);
      return await work();
    }finally{
      if(--this.operations===0){
        for(const control of this.controls)control(false);
        this.wake();
      }
    }
  }

  private wake(){
    for(const resume of [...this.waiting])resume();
  }

  private wait(signal:AbortSignal,claim:boolean){
    return new Promise<void>((resolve,reject)=>{
      const resume=()=>{
        if(!signal.aborted&&(this.operations||(claim&&this.occupied)))return;
        this.waiting.delete(resume);
        signal.removeEventListener('abort',resume);
        if(signal.aborted)return reject(new AppError(409,'idea_cancelled','研究已取消。'));
        if(claim)this.occupied=true;
        resolve();
      };
      this.waiting.add(resume);
      signal.addEventListener('abort',resume,{once:true});
      resume();
    });
  }

  checkpoint(signal:AbortSignal){return this.wait(signal,false);}

  async run<T>(signal:AbortSignal,work:()=>Promise<T>){
    await this.wait(signal,true);
    try{
      signal.throwIfAborted();
      const result=await work();
      signal.throwIfAborted();
      return result;
    }finally{
      this.occupied=false;
      this.wake();
    }
  }

  // Only children launched for this request. Count active time, excluding
  // settlement pauses. SIGKILL also releases a stopped process on cancellation.
  supervise(child:ChildProcess,signal:AbortSignal,remaining:number){
    let started=performance.now();
    const stop=()=>{child.kill('SIGKILL');};
    let timer=setTimeout(stop,remaining);
    let paused=false;
    const control=(pause:boolean)=>{
      if(paused===pause||process.platform==='win32'||child.exitCode!==null||child.signalCode!==null)return;
      if(!child.kill(pause?'SIGSTOP':'SIGCONT'))return;
      paused=pause;
      if(pause){
        clearTimeout(timer);
        remaining-=performance.now()-started;
      }else{
        started=performance.now();
        timer=setTimeout(stop,Math.max(1,remaining));
      }
    };
    this.controls.add(control);
    child.once('close',()=>{
      this.controls.delete(control);
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
    });
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
    else if(this.operations)control(true);
  }
}
export const priority=new ResearchPriority();
