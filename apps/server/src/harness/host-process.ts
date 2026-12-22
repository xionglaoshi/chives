import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {join} from 'node:path';

// Each POSIX call owns a new process group. Never target the workbench group.
export const hostOptions={detached:process.platform!=='win32',windowsHide:true,shell:false} as const;

export function cancellation(child:ChildProcessWithoutNullStreams){
  let requested=false,closed=false;
  let deadline:NodeJS.Timeout|undefined;
  child.once('close',()=>{closed=true;clearTimeout(deadline);});
  return ()=>{
    const pid=child.pid;
    if(requested||closed||!pid||pid<=1)return;
    requested=true;
    const fallback=()=>{
      if(!closed&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    };
    // Do not wait forever on inherited pipes held by a detached descendant.
    deadline=setTimeout(()=>{
      fallback();
      child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();
    },3000);
    deadline.unref();
    if(process.platform==='win32'){
      if(child.exitCode!==null||child.signalCode!==null)return;
      const taskkill=join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe');
      const killer=spawn(taskkill,['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:2500});
      killer.once('error',fallback);
      killer.once('exit',code=>{if(code!==0)fallback();});
    }else{
      // A wrapper may exit on TERM and close its pipes before its workers stop.
      try{process.kill(-pid,'SIGKILL');}catch{fallback();}
    }
  };
}
