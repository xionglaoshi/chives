import {AsyncLocalStorage} from 'node:async_hooks';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import type {WaveDay} from '../api/protocol.js';
import type {FundStrategy} from './catalog.js';
import {fingerprint,strategyKey} from './creation-audit.js';

// Never cache allocations, fills, accounts, or a performative "pass" bit.
// Scoped to a single simulate call. A selection rerun starts outside the scope.
export const searchInputs=new AsyncLocalStorage<CreationInputs>();
export function scanIdentity(s:FundStrategy){
  const {id,executor,nativeParameters,mechanical,composite,turnaround,cadence,reviewFocus}=s;
  return strategyKey({id,executor,nativeParameters,mechanical,composite,turnaround,cadence,reviewFocus});
}
export class CreationInputs {
  private directory=mkdtempSync(join(tmpdir(),'chives-market-inputs-'));
  private stored=new Map<string,string>();
  private pending=new Map<string,Promise<Buffer>>();
  private rotation=new Map<string,Promise<string>>();
  rotationSource(identity:string,build:(dir:string)=>Promise<void>){
    let task=this.rotation.get(identity);
    if(!task){
      const path=join(this.directory,'rotation-'+fingerprint(identity));
      task=build(path).then(()=>path);
      this.rotation.set(identity,task);
    }
    return task;
  }
  private bytes=0;
  started?:Date;
  hits=0;
  scans=0;
  constructor(private limit=1024*1024*1024){}
  async board(identity:string,day:string,cutoff:Date,risk:string|undefined,read:()=>Promise<WaveDay>){
    const key=fingerprint(JSON.stringify([identity,day,+cutoff,risk]));
    const file=join(this.directory,key);
    const digest=this.stored.get(key);
    if(digest){
      const raw=readFileSync(file);
      if(fingerprint(raw)!==digest)throw Error('研究截面缓存损坏，请重新试算');
      this.hits++;
      return JSON.parse(gunzipSync(raw).toString()) as WaveDay;
    }
    let work=this.pending.get(key);
    if(!work){
      this.scans++;
      work=read().then(board=>{
        const data=gzipSync(JSON.stringify(board),{level:1});
        if(board.date===day&&board.coverage.status==='complete'&&!board.coverage.componentIssues?.length&&
          this.bytes+data.length<=this.limit){
          writeFileSync(file,data,{flag:'wx',mode:0o600});
          this.stored.set(key,fingerprint(data));this.bytes+=data.length;
        }
        return data;
      }).finally(()=>this.pending.delete(key));
      this.pending.set(key,work);
    }else this.hits++;
    // Each consumer may filter its snapshot according to its own holdings.
    return JSON.parse(gunzipSync(await work).toString()) as WaveDay;
  }
  close(){rmSync(this.directory,{recursive:true,force:true});}
}
