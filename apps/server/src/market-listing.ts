type MarketRow={uid:string;bot:string;cursor:number};
export type Page={mutable?:boolean;bots:MarketRow[];cursor:number;next:number|null};
type Snapshot={bots:MarketRow[];cursor:number;cachedAt:string;offline?:boolean;legacy?:boolean};

// A Bot can move across pages when another user posts an event.
// Only commit a complete generation, never a mixture of page caches.
export async function collectMarket(load:(before?:number)=>Promise<Page>,previous?:Snapshot):Promise<Snapshot>{
  // An upload can only create a Bot or move its latest row to the head.
  // A moving scan retains every unchanged row. Any missing or stale identity
  // must appear above its starting cursor, so repair that prefix in private.
  let base=previous?.legacy?undefined:previous,minimum=previous?.cursor??0;
  for(let attempt=0;attempt<3;attempt++){
    const rows:MarketRow[]=[],seen=new Set<string>();
    let before:number|undefined,revision:number|undefined;
    for(;;){
      const page=await load(before);
      if(!Number.isSafeInteger(page.cursor)||page.cursor<0||!Array.isArray(page.bots))throw Error('市场分页格式异常');
      if(page.cursor<minimum)throw Error('市场版本回退，保留已有记录');
      minimum=page.cursor;
      revision??=page.cursor;
      if(!page.mutable&&!before&&revision>0&&page.bots[0]?.cursor!==revision)throw Error('市场首页不完整');
      for(const row of page.bots){
        const id=row.uid+'/'+row.bot;
        if(!row.uid||!row.bot||seen.has(id)||!Number.isSafeInteger(row.cursor)||row.cursor<1||
           row.cursor>revision||(rows.length&&row.cursor>=rows.at(-1)!.cursor))throw Error('市场顺序异常');
        seen.add(id);
        rows.push(row);
      }
      if(!before&&attempt===0&&previous&&!previous.legacy&&revision===previous.cursor){
        if((page.next===null?rows.length!==previous.bots.length:!rows.length||page.next!==rows.at(-1)?.cursor||rows.length>=previous.bots.length)||
           rows.some((r,i)=>r.cursor!==previous.bots[i]?.cursor||r.uid!==previous.bots[i]?.uid||r.bot!==previous.bots[i]?.bot))
          throw Error('市场首页与已有版本不一致');
        return {bots:previous.bots,cursor:revision,cachedAt:new Date().toISOString()};
      }
      if(!page.mutable&&page.next!==null&&base&&revision>base.cursor&&page.next<=base.cursor+1&&page.next===rows.at(-1)?.cursor){
        // The hub only advances a Bot's cursor. All updates since the cached
        // revision are already in this prefix, including newly created Bots.
        for(const r of base.bots)if(r.cursor<page.next&&!seen.has(r.uid+'/'+r.bot))rows.push(r);
      }else if(page.next!==null){
        if(!page.bots.length||page.next!==rows.at(-1)?.cursor)throw Error('市场分页异常');
        before=page.next;
        continue;
      }
      const scan={bots:rows,cursor:revision,cachedAt:new Date().toISOString()};
      if(minimum===revision)return scan;
      base=scan;
      break;
    }
  }
  throw Error('市场正在更新，稍后重试');
}

export class MarketListing{
  private versions=new Map<number,Snapshot>();
  private pending?:Promise<Snapshot>|undefined;
  private freshUntil=0;
  private epoch=0;
  unavailable=false;
  private current?:Snapshot;
  constructor(private fetchPage:(before?:number)=>Promise<Page>,private save:(value:Snapshot)=>void,initial?:Snapshot,private verified?:(value:Snapshot)=>void){
    if(initial)this.record(initial);
  }
  private record(value:Snapshot){
    this.current=value;
    this.versions.set(value.cursor,value);
    if(this.versions.size>8)this.versions.delete(this.versions.keys().next().value!);
  }
  invalidate(){this.freshUntil=0;this.epoch++;}
  async close(){await this.pending?.catch(()=>{});}
  private async update(){
    const started=Date.now(),epoch=this.epoch;
    try{
      const value=await collectMarket(this.fetchPage,this.current);
      if(this.current?.legacy||this.current?.cursor!==value.cursor)this.save(value);
      else this.verified?.(value);
      this.record(value);
      this.unavailable=false;
      if(epoch===this.epoch)this.freshUntil=started+3000;
      return value;
    }catch(error){
      this.unavailable=true;this.freshUntil=0;
      if(!this.current)throw error;
      const fallback={...this.current,offline:true};
      this.record(fallback);
      return fallback;
    }
  }
  async page(before?:number,snapshot?:number,force=false){
    let data:Snapshot;
    if(snapshot!==undefined){
      const selected=this.versions.get(snapshot);
      if(!selected)throw Error('榜单已更新，请重新读取首页');
      data=selected;
    }else if(!force&&this.current&&Date.now()<this.freshUntil)data=this.current;
    else{
      this.pending??=this.update().finally(()=>{this.pending=undefined;});
      data=await this.pending;
    }
    const offset=before===undefined?0:data.bots.findIndex(r=>r.cursor<before);
    const bots=offset<0?[]:data.bots.slice(offset,offset+100);
    const next=offset>=0&&offset+bots.length<data.bots.length?bots.at(-1)!.cursor:null;
    return {...data,bots,next,total:data.bots.length};
  }
}
