import {execFile} from 'node:child_process';
import {appendFileSync,mkdirSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import type {EventBus} from '../events/bus.js';
const run=promisify(execFile);
const localFile=randomUUID()+'.jsonl';
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'?v as Record<string,unknown>:{};
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;
export function providerTokens(raw:unknown):number|null {
  const u=obj(raw);
  const total=count(u.total_tokens);if(total!==null)return total;
  const input=count(u.input_tokens),output=count(u.output_tokens);
  if(input!==null&&output!==null)return input+output+(count(u.cache_creation_input_tokens)??0)+(count(u.cache_read_input_tokens)??0);
  const prompt=count(u.prompt_tokens),completion=count(u.completion_tokens);
  return prompt!==null&&completion!==null?prompt+completion:null;
}
export type ModelCallReceipt={id:string;model:string;tokens:number|null};
export type ModelCallOptions={noTools?:boolean;signal?:AbortSignal;beforeCall?:()=>void;onReceipt?:(receipt:ModelCallReceipt)=>void};
export class CallReceipt{
  private started=Date.now();private id=randomUUID();
  constructor(private data:string,private bot:string,private model:string){this.write('pending',null);}
  finish(raw:unknown,served?:unknown):ModelCallReceipt{
    if(typeof served==='string'&&served)this.model=served;
    const tokens=providerTokens(raw);
    this.write(tokens===null?'unknown':'known',tokens);
    return {id:this.id,model:this.model,tokens};
  }
  private write(state:string,tokens:number|null){
    try{const dir=join(this.data,'billing','receipts');mkdirSync(dir,{recursive:true,mode:0o700});
      appendFileSync(join(dir,localFile),JSON.stringify({id:this.id,started:this.started,at:Date.now(),bot:this.bot,model:this.model,state,tokens})+'\n',{mode:0o600});
    }catch{console.warn('Chives 无法写入本地用量回执。');}
  }
}

export class BillingService{
  private running:Promise<void>|undefined;private timer:ReturnType<typeof setInterval>|undefined;
  private debounce:ReturnType<typeof setTimeout>|undefined;private unsubscribe:(()=>void)|undefined;private checked=0;
  constructor(private root:string,private data:string,private home:string){}
  private failed=0;
  status(){return {enabled:!!this.timer,busy:!!this.running,checked:this.checked,failed:this.failed>this.checked};}
  start(bus:EventBus){
    const sync=()=>{void this.sync().catch(()=>console.warn('Chives 用量账单同步失败，将自动重试。'));};
    sync();this.timer=setInterval(sync,30_000);this.timer.unref();
    this.unsubscribe=bus.subscribe(e=>{
      if(e.type==='task.updated'&&e.task.status!=='running'&&!this.debounce){
        this.debounce=setTimeout(()=>{this.debounce=undefined;sync();},500);this.debounce.unref();}
    });
  }
  private sync(rebuild=false){
    return this.running??=run(process.execPath,[join(this.root,'scripts/sync-usage-bill.mjs'),this.data,this.home,...(rebuild?['--rebuild']:[])],{timeout:120_000})
      .then(()=>{this.checked=Date.now();},error=>{this.failed=Date.now();throw error;}).finally(()=>{this.running=undefined;});
  }
  async read(){
    if(Date.now()-this.checked>2_000||this.running)await this.sync();
    const path=join(this.data,'billing/usage-summary.json');
    const load=async()=>{const d=JSON.parse(await readFile(path,'utf8'));
      if(d?.schemaVersion!==1||!Array.isArray(d.models)||!Array.isArray(d.bots)||!d.periods?.day||!d.periods?.week||!d.periods?.month)throw Error('Invalid billing summary');
      return d as unknown;
    };
    try{return await load();}catch{await this.sync(true);return load();}
  }
  async stop(){if(this.timer)clearInterval(this.timer);if(this.debounce)clearTimeout(this.debounce);this.unsubscribe?.();await this.running?.catch(()=>{});}
}
