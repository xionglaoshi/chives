import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';

export type TaskAssets={names:string[];call:(tool:string,args:Record<string,unknown>)=>Promise<unknown>};
export type HostUsage={model?:string|undefined;total_tokens?:number|undefined};
type Task={startReplyClock?:()=>void;http?:boolean;beforeClaim?:()=>void;receipt?:(usage:HostUsage)=>void;assets?:TaskAssets;busy?:boolean;prompt:string;bot:string;agent:string;lease:string;expires:number;resolve:(text:string)=>void;reject:(reason:Error)=>void};
export class AgentBridge{
  private key=randomBytes(32).toString('hex');
  private pending=new Map<string,Task>();
  private waiting=new Map<()=>void,{agent:string;at:number}>();
  private httpWaiting=new Set<()=>void>();
  private httpSeen=new Map<string,number>();
  wait(agent:string,seconds:number,signal:AbortSignal,http=false){
    if(signal.aborted||this.waiting.size>=16)throw Error('等待已取消或本机等待队列已满');
    const at=Date.now(),history=http?this.httpSeen:this.seen;
    const available=()=>Array.from(this.pending.values()).some(row=>
      row.agent===agent&&!row.lease&&row.expires>Date.now());
    if(available()){history.set(agent,at);return Promise.resolve(true);}
    return new Promise<boolean>(resolve=>{
      const finish=()=>{
        clearTimeout(timer);
        this.waiting.delete(finish);
        this.httpWaiting.delete(finish);
        signal.removeEventListener('abort',finish);
        if(!signal.aborted)history.set(agent,Math.max(at,history.get(agent)??0));
        resolve(!signal.aborted&&available());
      };
      const timer=setTimeout(finish,seconds*1000);
      this.waiting.set(finish,{agent,at});
      if(http)this.httpWaiting.add(finish);
      signal.addEventListener('abort',finish,{once:true});
    });
  }
  private seen=new Map<string,number>();
  constructor(data:string|undefined){
    // Only the service accepting task leases may rotate its on-disk credential.
    if(!data)return;
    const dir=join(data,'host-runs');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const f=join(dir,'assistant-key');
    const tmp=f+'.'+randomUUID();
    writeFileSync(tmp,this.key,{mode:0o600,flag:'wx'});renameSync(tmp,f);
  }
  valid(header?:string){
    const text=header?.replace(/^Bearer /,'')??'';
    return /^[0-9a-f]{64}$/.test(text)&&timingSafeEqual(Buffer.from(this.key),Buffer.from(text));
  }
  activity(agent:string){
    const active=[...this.pending.values()].filter(t=>t.agent===agent&&t.expires>Date.now());
    return {waiting:[...this.waiting.values()].some(row=>row.agent===agent),
      queued:active.filter(t=>!t.lease).length,claimed:active.filter(t=>t.lease).length};
  }
  lastCheck(agent:string){
    const polls=[...this.waiting.values()].filter(row=>row.agent===agent);
    return Math.max(this.seen.get(agent)??0,this.httpSeen.get(agent)??0,...polls.map(row=>row.at))||null;
  }
  ready(agent:string){return Date.now()-(this.lastCheck(agent)??0)<120_000;}
  submit(agent:string,bot:string,prompt:string,signal?:AbortSignal,assets?:TaskAssets,receipt?:(usage:HostUsage)=>void,beforeClaim?:()=>void){
    if(signal?.aborted||this.pending.size>=16)throw Error('任务已取消或本机排队已满。');
    const id=randomUUID();
    let close:()=>void=()=>{};
    const promise=new Promise<string>((resolve,reject)=>{
      const abort=()=>{close();reject(Error('任务已取消'));};
      const timer=setTimeout(()=>{
        const claimed=Boolean(this.pending.get(id)?.lease);
        close();
        reject(Error(claimed?'宿主已领取，但领取后两分钟内未答复。任务已过期，请先核对已执行的操作再决定是否重试。':
          '两分钟内没有宿主领取，任务已过期。请先在原 Agent 启动 chives_next_task 轮询，再重新提交。'));
      },120_000);
      signal?.addEventListener('abort',abort,{once:true});
      close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);this.pending.delete(id);};
      this.pending.set(id,{startReplyClock:()=>timer.refresh(),...(beforeClaim?{beforeClaim}:{}),...(receipt?{receipt}:{}),...(assets?{assets}:{}),prompt,bot,agent,lease:'',expires:Date.now()+120_000,resolve,reject});
    });
    for(const [notify,who] of this.waiting)if(who.agent===agent)notify();
    return promise.finally(()=>close());
  }
  receive(agent:string,http=false){
    (http?this.httpSeen:this.seen).set(agent,Date.now());
    for(const [id,row] of this.pending){
      if(row.agent!==agent||row.lease||row.expires<=Date.now())continue;
      // Enforce the current budget before releasing any task data to the host.
      try{row.beforeClaim?.();}catch(error){
        this.pending.delete(id);
        row.reject(error instanceof Error?error:Error('任务领取失败'));
        continue;
      }
      row.startReplyClock?.();
      row.expires=Date.now()+120_000;
      row.http=http;
      row.lease=randomUUID();
      return {id,lease:row.lease,tools:row.assets?.names??[],prompt:row.prompt,bot:row.bot,expires:row.expires};
    }
    return {empty:true};
  }
  native(assets:TaskAssets,signal:AbortSignal){
    const id=randomUUID();
    const release=()=>{this.pending.delete(id);signal.removeEventListener('abort',release);};
    if(!signal.aborted){
      this.pending.set(id,{agent:'hermes',bot:'',prompt:'',lease:id,expires:Date.now()+150000,
        assets,resolve:release,reject:release});
      signal.addEventListener('abort',release,{once:true});
    }
    return {id,release};
  }
  async tool(agent:string,id:string,lease:string,name:string,args:Record<string,unknown>){
    const row=this.pending.get(id);
    if(!row?.assets||row.busy||!row.lease||row.lease!==lease||row.agent!==agent||row.expires<=Date.now()||
      (name!=='list'&&!row.assets.names.includes(name)))return;
    row.busy=true;
    try{
      const result=await row.assets.call(name,args);
      if(this.pending.get(id)===row&&row.expires>Date.now())return result;
    }finally{row.busy=false;}
  }
  answer(agent:string,id:string,lease:string,text:string,usage?:HostUsage){
    const row=this.pending.get(id);
    if(!row||row.busy||row.lease===id||!row.lease||row.agent!==agent||row.lease!==lease||row.expires<=Date.now())return false;
    this.pending.delete(id);if(usage)row.receipt?.(usage);row.resolve(text);return true;
  }
  cancelHttp(){
    for(const notify of this.httpWaiting)notify();
    this.httpSeen.clear();
    for(const [id,row] of this.pending)if(row.http){
      this.pending.delete(id);
      row.reject(Error('HTTP 授权已撤销或更换。请核对已执行的操作后再决定是否重试。'));
    }
  }
  cancelAll(){
    for(const row of this.pending.values())row.reject(Error('服务已停止或宿主已切换'));
    this.pending.clear();
    for(const notify of this.waiting.keys())notify();
    this.httpSeen.clear();this.seen.clear();
  }
}
